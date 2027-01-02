import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import https from "node:https";
import { Readable, Writable } from "node:stream";

// Import the bot first because the auth and cache modules have circular imports.
import { client, withWords } from "../discord/bot.js";
import config from "../misc/config.js";
import { s } from "../misc/languages.js";
import { addCachedShopsToHistory, getShopHistory } from "../misc/shopHistory.js";
import { isRateLimited } from "../misc/rateLimit.js";
import { fetchRiotVersionData } from "../misc/util.js";
import { renderAccessoryOffers, skinChosenEmbed } from "../discord/embed.js";
import { addUser, deleteUser, findTargetAccountIndex, readUserJson, saveUserJson } from "../valorant/accountSwitcher.js";
import { getUser, redeemCookies, refreshToken, User } from "../valorant/auth.js";
import { clearCache, fetchBattlepassInfo, fetchData, getPrice, getSkin, isNeverSold, loadSkinsJSON } from "../valorant/cache.js";
import { getLoadout } from "../valorant/inventory.js";
import { getBattlepassProgress } from "../valorant/battlepass.js";
import { getBalance, getOffers, getShop, isThereANM } from "../valorant/shop.js";

const root = process.cwd();
const payload = Buffer.from(JSON.stringify({ sub: "player", exp: 4102444800 })).toString("base64url");
const token = `test.${payload}.test`;
const fragment = `#access_token=${token}&id_token=test&expires_in=3600`;
const login = "https://authenticate.riotgames.com/login?client_id=play-valorant-web-prod";
const authorization = "/api/v1/authorization";
const storefront = "/store/v3/storefront/player";
const offers = "/store/v1/offers/";
let directory, responses, requests;

beforeEach(t => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), "skinpeek-test-"));
    process.chdir(directory);
    clearCache();
    config.fetchSkinPrices = true;
    requests = [];
    responses = {
        "/authorize": { statusCode: 303, headers: { location: login } },
        [authorization]: { body: { type: "auth" } },
        "/userinfo": { body: { acct: { game_name: "Player", tag_line: "123" } } },
        "/api/token/v1": { body: { entitlements_token: "test" } },
        "/pas/v1/product/valorant": { body: { affinities: { live: "na" } } },
        "/v1/version": { body: { status: 200, data: { manifestId: "current", riotClientVersion: "test" } } }
    };

    t.mock.method(https, "request", (url, options, callback) => {
        const { pathname } = new URL(url);
        const response = responses[url] || responses[pathname];
        assert.ok(response, "Unexpected request to " + pathname);
        const request = { url, ...options, body: "" };
        requests.push(request);
        return new Writable({
            write(chunk, encoding, done) {
                request.body += chunk;
                done();
            },
            final(done) {
                const { statusCode = 200, headers = {}, body = "" } = response;
                const data = typeof body === "string" ? body : JSON.stringify(body);
                callback(Object.assign(Readable.from([Buffer.from(data)]), { statusCode, headers }));
                done();
            }
        });
    });
});

afterEach(() => {
    process.chdir(root);
    fs.rmSync(directory, { recursive: true });
});

for (const [reason, location, body, result] of [
    ["absolute login redirect", login, { type: "auth" }, { rejected: true }],
    ["relative login redirect", "/login", { type: "response", response: { parameters: { uri: "/login" } } }, { rejected: true }],
    ["missing location", undefined, "<html>Unavailable</html>", { temporary: true }]
]) {
    test(`rejects cookies after one fallback for ${reason}`, async () => {
        responses["/authorize"].headers.location = location;
        responses[authorization].body = body;
        assert.deepEqual(await redeemCookies("1", "ssid=invalid"), { success: false, ...result });
        assert.deepEqual(requests.map(r => r.method), ["GET", "POST"]);
        assert.equal(getUser("1"), null);
    });
}

test("GET login merges rotated cookies and sends a clean header on refresh", async () => {
    responses["/authorize"].headers = {
        location: "https://playvalorant.com/opt_in" + fragment,
        "set-cookie": ["ssid=new==; Path=/; HttpOnly", "extra=value"]
    };
    assert.deepEqual(await redeemCookies("1", "a=b==; ssid=old; c=d"), { success: true });
    assert.equal(requests.length, 4);
    assert.deepEqual(getUser("1").auth.cookies, { a: "b==", ssid: "new==", c: "d", extra: "value" });
    assert.deepEqual(await refreshToken("1"), { success: true });
    assert.equal(requests[4].headers.cookie, "a=b==; ssid=new==; c=d; extra=value");
});

test("POST fallback accepts ssid alone and saves cookies from both responses", async () => {
    responses["/authorize"].headers["set-cookie"] = ["extra=value; Secure", "keep=both; HttpOnly"];
    responses[authorization] = {
        headers: { "set-cookie": ["extra=updated; Path=/"] },
        body: { type: "response", response: { parameters: { uri: "http://localhost/redirect" + fragment } } }
    };
    assert.deepEqual(await redeemCookies("1", "ssid=only=="), { success: true });
    const [get, post] = requests;
    assert.equal(post.url, "https://auth.riotgames.com" + authorization);
    assert.equal(post.method, "POST");
    assert.equal(post.headers.cookie, "ssid=only==");
    assert.equal(post.headers["user-agent"], get.headers["user-agent"]);
    assert.equal(post.headers["Content-Type"], "application/json");
    const { nonce, ...params } = JSON.parse(post.body);
    assert.ok(nonce);
    assert.deepEqual(params, {
        client_id: "riot-client", redirect_uri: "http://localhost/redirect",
        response_type: "token id_token", scope: "account openid"
    });
    assert.deepEqual(getUser("1").auth.cookies, { ssid: "only==", extra: "updated", keep: "both" });
});

const registerUser = (id = "1", region = "na") => addUser(new User({
    id, region, puuid: "player", username: "Player", auth: { rso: token, ent: "test" }
}));

test("/cookies can't add more accounts than allowed, but refreshes the ones there are", async t => {
    const previous = config.maxAccountsPerUser;
    t.after(() => { config.maxAccountsPerUser = previous; });
    config.maxAccountsPerUser = 1;
    responses["/authorize"].headers.location = "https://playvalorant.com/opt_in" + fragment;
    addUser(new User({ id: "1", region: "na", puuid: "someone else", username: "Other", auth: null }));
    assert.deepEqual(await redeemCookies("1", "ssid=good"), { success: false, tooManyAccounts: true });
    registerUser("2");
    assert.deepEqual(await redeemCookies("2", "ssid=good"), { success: true });
});

test("a failed request doesn't delete the saved session", async t => {
    const previous = config.useLoginQueue;
    t.after(() => { config.useLoginQueue = previous; });
    addUser(new User({ id: "1", region: "na", puuid: "player", username: "Player", auth: { rso: token, cookies: { ssid: "good" } } }));
    delete responses["/authorize"];
    for (config.useLoginQueue of [false, true]) {
        await assert.rejects(refreshToken("1"), /Unexpected request/);
        assert.equal(getUser("1").auth.cookies.ssid, "good");
    }
});

test("/cookies reports rejection for an already registered user", async () => {
    registerUser();
    responses["/authorize"].headers.location = "/login";
    let reply;
    const [handleInteraction] = client.listeners("interactionCreate");
    await handleInteraction({
        commandName: "cookies", isCommand: () => true, user: { id: "1", tag: "Player" },
        options: { get: () => ({ value: "ssid=" + "invalid".repeat(10) }) },
        deferReply() {}, editReply(message) { reply = message; }
    });
    assert.equal(reply.embeds[0].description, s().error.INVALID_COOKIES);
});

for (const endpoint of ["/authorize", authorization]) {
    const expectedRequests = endpoint === "/authorize" ? 1 : 2;
    test(`stops on a Cloudflare block at ${endpoint}`, async () => {
        responses[endpoint] = { statusCode: 403, headers: { "x-frame-options": "SAMEORIGIN" } };
        assert.deepEqual(await redeemCookies("1", "ssid=invalid"), { success: false, rateLimit: "cloudflare" });
        assert.equal(requests.length, expectedRequests);
    });

    test(`honors the rate limit at ${endpoint} until it expires`, async t => {
        let now = Date.now();
        t.mock.method(Date, "now", () => now);
        responses[endpoint] = { statusCode: 429, headers: { "retry-after": "10" } };
        const result = await redeemCookies("1", "ssid=invalid");
        assert.equal(result.success, false);
        assert.ok(result.rateLimit > now);
        assert.deepEqual(await redeemCookies("1", "ssid=invalid"), result);
        assert.equal(requests.length, expectedRequests);
        now = result.rateLimit + 1;
        assert.equal(isRateLimited("auth.riotgames.com"), false);
    });
}

const weaponList = (...uuids) => ({ body: { status: 200, data: [{ uuid: "weapon", skins: uuids.map(uuid => ({ levels: [{ uuid }] })) }] } });

test("a broken answer from valorant-api.com keeps the skins we had, and is tried again later", async t => {
    responses["/v1/weapons"] = weaponList("skin");
    assert.ok(await getSkin("skin"));

    // a new version of the game, while the site is broken
    responses["/v1/version"].body.data.manifestId = "next";
    let now = Date.now();
    t.mock.method(Date, "now", () => now);
    for (const broken of [{ statusCode: 502, body: "<html>" }, { body: { status: 200, data: [] } }]) {
        responses["/v1/weapons"] = broken;
        await fetchData(["skins"], true);
        assert.ok(await getSkin("skin"));
        now += 6 * 60 * 1000;
    }

    responses["/v1/weapons"] = weaponList("skin", "new");
    assert.ok(await getSkin("new"));
});

test("the skins on disk work while valorant-api.com is down", async () => {
    responses["/v1/weapons"] = weaponList("skin");
    assert.ok(await getSkin("skin"));
    clearCache();
    responses["/v1/version"] = responses["/v1/weapons"] = { statusCode: 503, body: "" };
    assert.ok(await getSkin("skin"));
    assert.equal(await getSkin("unknown"), null);
});

test("everyone who needs a list waits for the same download", async () => {
    responses["/v1/weapons"] = weaponList("skin");
    const skins = await Promise.all([1, 2, 3].map(() => getSkin("skin")));
    assert.ok(skins.every(Boolean));
    assert.equal(requests.filter(r => r.url.includes("/v1/weapons")).length, 1);
});

for (const [name, response] of [["an error page", { statusCode: 502, body: "<html>" }], ["an incomplete answer", { body: {} }]]) {
    test(`${name} from Riot is a temporary error, not a crash or a closed session`, async () => {
        await fetchRiotVersionData();
        registerUser();
        for (const path of [storefront, "/store/v1/wallet/player", "/contracts/v1/contracts/player"]) responses[path] = response;
        assert.deepEqual(await getShop("1"), { success: false, temporary: true });
        assert.deepEqual(await getBalance("1"), { success: false, temporary: true });
        assert.deepEqual(await getBattlepassProgress({ user: { id: "1" } }, 50), { success: false, temporary: true });
    });
}

test("the Night Market is remembered after a restart, until it ends", async t => {
    fs.mkdirSync("data/shopCache", { recursive: true });
    fs.writeFileSync("data/shopCache/broken.json", "{");
    fs.writeFileSync("data/shopCache/player.json", JSON.stringify({ night_market: { expires: Date.now() / 1000 + 100 } }));
    assert.equal(isThereANM(), true);
    const later = Date.now() + 200_000;
    t.mock.method(Date, "now", () => later);
    assert.equal(isThereANM(), false);
});

test("a shop is added to the history", async () => {
    registerUser();
    await fetchRiotVersionData();
    config.shopHistoryDays = 365;
    responses[storefront] = { body: { SkinsPanelLayout: { SingleItemOffers: ["skin"], SingleItemOffersRemainingDurationInSeconds: 100 } } };
    assert.ok((await getShop("1")).success);
    config.shopHistoryDays = 0;
    assert.deepEqual(Object.values(getShopHistory("player").days), [["skin"]]);
});

test("a shop seen while saving is off isn't added to the history, also if it's turned on later", async () => {
    registerUser();
    saveUserJson("1", { ...readUserJson("1"), settings: { saveShopHistory: false } });
    await fetchRiotVersionData();
    Object.assign(config, { shopHistoryDays: 365, useShopCache: true });
    responses[storefront] = { body: { SkinsPanelLayout: { SingleItemOffers: ["skin"], SingleItemOffersRemainingDurationInSeconds: 100 } } };
    assert.ok((await getShop("1")).success);
    saveUserJson("1", { ...readUserJson("1"), settings: { saveShopHistory: true } });
    addCachedShopsToHistory();
    assert.deepEqual(getShopHistory("player").days, {});
    Object.assign(config, { shopHistoryDays: 0, useShopCache: false }); // as the other tests expect
});

test("daily prices survive missing storefront prices, a failed refresh and a cache reload", async t => {
    registerUser();
    await fetchRiotVersionData();
    const panel = {
        SingleItemOffers: ["skin", "other"],
        SingleItemStoreOffers: [{ OfferID: "skin", Cost: { vp: 1775 } }, { OfferID: "other", Cost: { vp: 875 } }]
    };
    responses[storefront] = { body: { SkinsPanelLayout: panel, FeaturedBundle: { Bundles: [] } } };
    responses[offers] = { body: { error: "unavailable" } };
    assert.ok((await getShop("1")).success);
    assert.equal(JSON.parse(fs.readFileSync("data/skins.json")).prices.skin, 1775);
    const writes = t.mock.method(fs, "writeFileSync");
    assert.ok((await getShop("1")).success);
    delete panel.SingleItemStoreOffers;
    assert.ok((await getShop("1")).success);
    assert.equal(writes.mock.callCount(), 0);
    await fetchData(["prices"]);
    assert.ok(requests.some(r => r.url.endsWith(offers)));
    assert.equal(await getPrice("skin"), 1775);
    clearCache();
    await loadSkinsJSON();
    assert.equal(await getPrice("other"), 875);
});

test("a failed price refresh is not repeated for every skin", async t => {
    await fetchRiotVersionData();
    registerUser();
    responses[offers] = { body: {} };
    const count = () => requests.filter(r => r.url.endsWith(offers)).length;
    await fetchData(["prices"]);
    await fetchData(["prices"]);
    assert.equal(count(), 1);
    const later = Date.now() + 25 * 60 * 60 * 1000;
    t.mock.method(Date, "now", () => later);
    await fetchData(["prices"]);
    assert.equal(count(), 2);
});

for (const body of [{}, "<html>Unavailable</html>"]) {
    test(`getPrices skips ${typeof body === "string" ? "non-JSON" : "missing Offers"} and finishes loading skins`, async () => {
        await fetchRiotVersionData();
        registerUser();
        registerUser("2", "eu");
        const second = "https://pd.eu.a.pvp.net" + offers;
        responses[offers] = { body };
        responses[second] = { body: { Offers: [{ OfferID: "skin", Cost: { vp: 875 } }] } };
        responses["/v1/weapons"] = weaponList("skin");
        await fetchData(["skins", "prices"]);
        const skin = await getSkin("skin");
        assert.deepEqual(requests.filter(r => r.url.endsWith(offers)).map(r => r.url), [
            "https://pd.na.a.pvp.net" + offers, second
        ]);
        assert.equal(skin.price, 875);
    });
}

const loadoutUrl = "/personalization/v3/players/collector/playerloadout";
const favoritesUrl = "/favorites/v1/players/collector/favorites";
const registerCollector = puuid => {
    addUser(new User({ id: "1", region: "na", puuid, username: "Player", auth: { rso: token, ent: "test" } }));
    return getUser("1");
};

test("a failed loadout request is not cached and the next one works", async () => {
    await fetchRiotVersionData();
    const user = registerCollector("collector");
    responses[loadoutUrl] = { statusCode: 404, body: { httpStatus: 404, errorCode: "RESOURCE_NOT_FOUND" } };
    assert.deepEqual(await getLoadout(user), { success: false });
    responses[loadoutUrl] = { statusCode: 502, body: "<html>Bad gateway</html>" };
    assert.deepEqual(await getLoadout(user), { success: false });
    responses[loadoutUrl] = { body: {} };
    assert.deepEqual(await getLoadout(user), { success: false });

    const loadout = { Guns: [{ ID: "weapon", SkinID: "skin" }] };
    const favorites = { FavoritedContent: { skin: {} } };
    responses[loadoutUrl] = { body: loadout };
    responses[favoritesUrl] = { body: favorites };
    assert.deepEqual(await getLoadout(user), { success: true, loadout, favorites });
    const count = requests.length;
    assert.deepEqual(await getLoadout(user), { success: true, loadout, favorites });
    assert.equal(requests.length, count);
});

test("an old session isn't used for the account that was selected meanwhile", async () => {
    await fetchRiotVersionData();
    const user = registerCollector("collector-a");
    registerCollector("collector-b"); // this one is selected now
    responses[loadoutUrl.replace("collector", "collector-a")] = { body: { Guns: [{ ID: "a" }] } };
    responses[favoritesUrl.replace("collector", "collector-a")] = { body: {} };
    assert.deepEqual((await getLoadout(user)).loadout.Guns, [{ ID: "a" }]);
});

test("a balance that is asked for twice stays with its account when the others move", async () => {
    await fetchRiotVersionData();
    for(const puuid of ["wallet-a", "wallet-b", "wallet-c"]) addUser(new User({ id: "1", puuid, username: puuid, region: "na", alerts: [], auth: { rso: token, idt: "test", ent: "test", cookies: { ssid: "test" } } }));
    responses["/authorize"] = { statusCode: 303, headers: { location: "https://playvalorant.com/opt_in" + fragment } };
    const wallet = puuid => "/store/v1/wallet/" + puuid;
    responses[wallet("wallet-c")] = { body: { Balances: { "85ad13f7-3d1b-5128-9eb2-7cd8ee0b5741": 3 } } };
    let asked = false;
    responses[wallet("wallet-b")] = {
        get body() {
            if (asked) return { Balances: { "85ad13f7-3d1b-5128-9eb2-7cd8ee0b5741": 2 } };
            asked = true;
            const index = findTargetAccountIndex("1", "wallet-a");
            deleteUser("1", index);
            return { httpStatus: 400, errorCode: "BAD_CLAIMS" };
        }
    };
    assert.equal((await getBalance("1", findTargetAccountIndex("1", "wallet-b"))).vp, 2);
});

test("a shop without the accessories isn't shown as having them all", async () => {
    await fetchRiotVersionData();
    registerUser();
    const shop = { SingleItemOffers: [], SingleItemStoreOffers: [], SingleItemOffersRemainingDurationInSeconds: 100 };
    responses[storefront] = { body: { SkinsPanelLayout: shop } };
    const result = await getOffers("1");
    assert.equal(result.success, true);
    assert.equal(result.accessory, null);
    const interaction = { user: { id: "1" }, locale: "en-GB" };
    const { embeds } = await renderAccessoryOffers(result, interaction, getUser("1"), "KC", "1");
    assert.equal(embeds[0].description, s(interaction).error.RIOT_UNAVAILABLE);
});

test("the collection still loads when favorites fail", async () => {
    await fetchRiotVersionData();
    const user = registerCollector("no-favorites");
    const loadout = { Guns: [] };
    responses[loadoutUrl.replace("collector", "no-favorites")] = { body: loadout };
    responses[favoritesUrl.replace("collector", "no-favorites")] = { statusCode: 404, body: "" };
    assert.deepEqual(await getLoadout(user), { success: true, loadout, favorites: { FavoritedContent: {} } });
});

for (const [name, body, expected] of [
    ["expired session", { httpStatus: 400, errorCode: "BAD_CLAIMS" }, { success: false, badClaims: true, temporary: true }],
    ["maintenance", { httpStatus: 403, errorCode: "SCHEDULED_DOWNTIME" }, { success: false, maintenance: true }]
]) {
    test(`the loadout reports ${name}`, async () => {
        await fetchRiotVersionData();
        const user = registerCollector("collector-" + name.replace(" ", "-"));
        responses[loadoutUrl.replace("collector", user.puuid)] = { statusCode: body.httpStatus, body };
        assert.deepEqual(await getLoadout(user), expected);
    });
}

test("only contract rewards and default skins are reported as never sold", async () => {
    const reward = uuid => ({ type: "EquippableSkinLevel", uuid });
    responses["/v1/seasons"] = { body: { status: 200, data: [
        { uuid: "act", type: "EAresSeasonType::Act", startTime: "2026-01-01T00:00:00Z", endTime: "2099-01-01T00:00:00Z" }
    ] } };
    responses["/v1/contracts"] = { body: { status: 200, data: [
        { uuid: "pass", content: { relationType: "Season", relationUuid: "act", chapters: [
            { levels: [{ reward: reward("pass-skin") }], freeRewards: [reward("free-skin")] }
        ] } },
        { uuid: "agent", content: { relationType: "Agent", chapters: [
            { levels: [{ reward: reward("agent-skin") }, { reward: { type: "Spray", uuid: "spray" } }], freeRewards: null }
        ] } }
    ] } };
    await fetchRiotVersionData();
    await fetchBattlepassInfo("current");

    const skin = (uuid, extra) => ({ uuid, rarity: "premium", names: { "en-US": uuid }, price: null, ...extra });
    for (const uuid of ["pass-skin", "free-skin", "agent-skin"]) assert.equal(await isNeverSold(skin(uuid)), true, uuid);
    assert.equal(await isNeverSold(skin("shop-skin")), false);
    assert.equal(await isNeverSold(skin("pass-skin", { price: 1775 })), false);
    assert.equal(await isNeverSold(skin("default", { rarity: null })), true);

    const note = s().info.ALERT_BP_SKIN;
    const interaction = { user: { id: "1" }, channel: { permissionsFor: () => null } };
    config.fetchSkinRarities = false;
    assert.ok(!(await skinChosenEmbed(interaction, skin("shop-skin"))).description.includes(note));
    assert.ok((await skinChosenEmbed(interaction, skin("pass-skin"))).description.includes(note));
});

test("a search finds the localized name even if the bot only shows the English ones", t => {
    const { localiseSkinNames } = config;
    config.localiseText = true;
    config.localiseSkinNames = false;
    t.after(() => { delete config.localiseText; config.localiseSkinNames = localiseSkinNames; });
    const results = [["Ruin Guardian", "Guardian Ruina"], ["Ruination Guardian", "Guardian Ruinación"]].map(([en, es]) => ({ obj: { names: { "en-US": en, "es-MX": es } } }));
    assert.deepEqual(withWords(results, "Guardian Ruina", "es-419").map(({ obj }) => obj.names["en-US"]), ["Ruin Guardian", "Ruination Guardian"]);
    assert.deepEqual(withWords(results, "ruinacion", "es-419").map(({ obj }) => obj.names["en-US"]), ["Ruination Guardian"]);
});
