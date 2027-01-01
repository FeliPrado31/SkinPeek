// What happens to the alerts when Riot, Discord or the bot itself fail
import {afterEach, beforeEach, test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import https from "node:https";
import {Readable, Writable} from "node:stream";
import {DiscordAPIError} from "discord.js";
import {client} from "../discord/bot.js";
import config from "../misc/config.js";
import {s} from "../misc/languages.js";
import {getOverallStats} from "../misc/stats.js";
import {fetchRiotVersionData, WeaponTypeUuid} from "../misc/util.js";
import {alertsPageEmbed, renderBattlepass, renderNightMarket, renderOffers} from "../discord/embed.js";
import {worthLines} from "../discord/worth.js";
import {addAlert, alertExists, checkAlerts, fetchAlerts, rememberAnswer, tellUndelivered} from "../discord/alerts.js";
import {addUser, deleteUser, logoutUser, readUserJson, saveUserJson, updateAccount} from "../valorant/accountSwitcher.js";
import {authUser, getUser, redeemCookies, refreshToken, User} from "../valorant/auth.js";
import {addPrices, clearCache, fetchData, getSkin} from "../valorant/cache.js";
import {getSkinGroup} from "../valorant/skinGroups.js";
import {getBalance, getOffers} from "../valorant/shop.js";

const HOUR = 60 * 60 * 1000, DAY = 24 * HOUR;
const SKIN = "00000000-0000-4000-8000-000000000001", SKIN_2 = "00000000-0000-4000-8000-000000000002";
const root = process.cwd(), initialConfig = {...config};
let folder, now, riot, sent, dms, requests;

const jwt = (sub, seconds) => `h.${Buffer.from(JSON.stringify({sub, exp: seconds})).toString("base64url")}.s`;
const accepted = puuid => ({statusCode: 303, headers: {
    location: `https://playvalorant.com/opt_in#access_token=${jwt(puuid, now / 1000 + 3600)}&id_token=id`,
    "set-cookie": [`ssid=${puuid}-renewed; Path=/`]
}});
const rejected = {body: {type: "auth"}};
const shop = (...skins) => ({body: {
    SkinsPanelLayout: {SingleItemOffers: skins.length ? skins : [SKIN], SingleItemOffersRemainingDurationInSeconds: Math.ceil((DAY - now % DAY) / 1000), SingleItemStoreOffers: []},
    AccessoryStore: {AccessoryStoreOffers: [], AccessoryStoreRemainingDurationInSeconds: 1000},
    FeaturedBundle: {Bundles: []}
}});
const riotAccepts = () => riot["/authorize"] = ({headers}) => accepted(headers.cookie.match(/ssid=(\w+)/)[1]);

const account = (puuid = "p1", extra = {}) => new User({
    id: "1", puuid, region: "na", username: puuid, alerts: [{uuid: SKIN, channel_id: "c1"}],
    auth: {rso: jwt(puuid, 1), idt: "id", ent: "old", cookies: {ssid: puuid}}, ...extra
});
const saved = (index = 0) => readUserJson("1").accounts[index];
const texts = () => sent.map(({message}) => message.embeds?.[0].description);
const refusal = () => new DiscordAPIError({code: 50007, message: "Cannot send messages to this user"}, 50007, 403, "POST", "", {});

beforeEach(async t => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), "skinpeek-"));
    process.chdir(folder);
    fs.mkdirSync("data", {recursive: true});
    clearCache();
    Object.assign(config, {
        authFailureStrikes: 2, maxAccountsPerUser: 5, delayBetweenAlerts: 0, useShopCache: false, trackStoreStats: false,
        fetchSkinPrices: false, fetchSkinRarities: false, linkItemImage: false, requestTimeout: 1000, rateLimitBackoff: 60, rateLimitCap: 600
    });

    now = Date.UTC(2027, 0, 10, 0, 0, 10);
    t.mock.method(Date, "now", () => now);
    for(const method of ["log", "error", "assert"]) t.mock.method(console, method, () => {});

    sent = []; dms = []; requests = [];
    t.mock.method(client.channels, "fetch", async id => ({id, send: async message => sent.push({id, message})}));
    t.mock.method(client.users, "fetch", async id => ({id, send: async message => dms.push(message)}));

    const names = {"en-US": "Test skin"};
    riot = {
        "/authorize": () => ({statusCode: 303, headers: {location: "/login"}}),
        "/api/v1/authorization": () => rejected,
        "/userinfo": () => ({body: {acct: {game_name: "Player", tag_line: "1"}}}),
        "/api/token/v1": () => ({body: {entitlements_token: "new"}}),
        "/store/v3/storefront/": () => shop(),
        "/v1/version": () => ({body: {status: 200, data: {manifestId: "M", riotClientVersion: "1", riotClientBuild: "1"}}}),
        "/v1/weapons": () => ({body: {status: 200, data: [{
            uuid: "weapon", displayName: names, defaultSkinUuid: "none",
            skins: [{uuid: "skin", displayName: names, contentTierUuid: null, themeUuid: "theme", chromas: [],
                levels: [{uuid: SKIN, displayName: names, displayIcon: "https://example.com/a.png"}]}, {uuid: "skin2", displayName: names, contentTierUuid: null, themeUuid: "theme", chromas: [],
                levels: [{uuid: SKIN_2, displayName: names, displayIcon: "https://example.com/b.png"}]}]
        }]}}),
        "/v1/": () => ({body: {status: 200, data: []}})
    };
    t.mock.method(https, "request", (url, options, callback) => {
        const {pathname} = new URL(url);
        requests.push(pathname);
        const answer = riot[Object.keys(riot).find(prefix => pathname.startsWith(prefix))]?.(options);
        const request = new Writable({
            write: (chunk, encoding, done) => done(),
            final(done) {
                done();
                if(answer === "never") return;
                if(!answer) return request.destroy(new Error("ECONNRESET"));
                const {statusCode = 200, headers = {}, body = ""} = answer;
                callback(Object.assign(Readable.from([Buffer.from(typeof body === "string" ? body : JSON.stringify(body))]), {statusCode, headers}));
            }
        });
        return request;
    });
    await fetchRiotVersionData();
});

afterEach(() => {
    for(const key of Object.keys(config)) delete config[key];
    Object.assign(config, initialConfig);
    process.chdir(root);
    fs.rmSync(folder, {recursive: true, force: true});
});

for(const [what, answer] of [
    ["a network error", null],
    ["an error page", {statusCode: 503, body: "<html>Unavailable</html>"}],
    ["an unknown answer", {statusCode: 500, body: {error: "server_error"}}],
    ["a Cloudflare block", {statusCode: 403, headers: {"x-frame-options": "SAMEORIGIN"}}],
    ["a rate limit", {statusCode: 429, headers: {"retry-after": "10"}}],
    ["one rejection", rejected]
]) test(`${what} keeps the session, and the alert arrives on the next check`, async () => {
    addUser(account());
    riot["/authorize"] = riot["/api/v1/authorization"] = () => answer;
    await checkAlerts();
    assert.equal(saved().auth.cookies.ssid, "p1");
    assert.equal(sent.length, 0);

    now += 15 * 60 * 1000;
    riotAccepts();
    await checkAlerts();
    assert.match(texts()[0], /Test skin/);
    assert.equal(saved().checks.rejections, 0);

    await checkAlerts(); // it was already sent
    assert.equal(sent.length, 1);
});

test("the session is closed after three separate rejections, and the user is told on two different days", async () => {
    addUser(account());
    for(let i = 0; i < 5; i++) await refreshToken("1"); // someone trying again and again only counts once
    assert.equal(saved().checks.rejections, 1);

    for(let i = 0; i < 2; i++) {
        now += 15 * 60 * 1000;
        await checkAlerts();
    }
    assert.equal(saved().auth, null);
    assert.equal(saved().alerts.length, 1);
    assert.equal(texts()[0], s("1").info.ALERTS_PAUSED_ONE);
    assert.equal(sent[0].message.components[0].components[0].data.custom_id, "signin/1");

    for(let i = 0; i < 4 * 96; i++) {
        now += 15 * 60 * 1000;
        await checkAlerts();
    }
    assert.equal(sent.length, 2);
});

test("signing in again sends the alert that was missed that day", async () => {
    addUser(account("p1", {auth: null}));
    await checkAlerts();
    riotAccepts();
    assert.deepEqual(await redeemCookies("1", "ssid=p1"), {success: true});
    await checkAlerts({onlyId: "1"});
    assert.match(texts()[1], /Test skin/);
    assert.equal(saved().checks.signedInAt, now);

    // but not if it had already arrived
    await redeemCookies("1", "ssid=p1");
    await checkAlerts({onlyId: "1"});
    assert.equal(sent.length, 2);
});

test("every signed out account gets its own notice, with its name", async () => {
    addUser(account("p1", {auth: null}));
    addUser(account("p2", {auth: null, alerts: [{uuid: SKIN, channel_id: "c2"}, {uuid: "other", channel_id: "c2"}]}));
    await checkAlerts();
    assert.deepEqual(sent.map(({id}) => id), ["c1", "c2"]);
    assert.match(texts()[0], /p1/);
    assert.match(texts()[1], /p2/);
    assert.match(texts()[1], /2 alerts/);
});

test("people with only the daily shop are told too, and logging out is not a surprise", async () => {
    addUser(account("p1", {auth: null, alerts: []}));
    const json = readUserJson("1");
    saveUserJson("1", {...json, settings: {...json.settings, dailyShop: "c9"}});
    await checkAlerts();
    assert.deepEqual(sent.map(({id}) => id), ["c9"]);
    assert.equal(texts()[0], s("1").info.SIGNED_OUT);

    now += 2 * DAY;
    logoutUser("1");
    await checkAlerts();
    assert.equal(sent.length, 1);
});

for(const [what, channel] of [
    ["was deleted", null],
    ["belongs to a server the user left", {
        guild: {members: {me: {}, fetch: async () => { throw Object.assign(new Error("Unknown Member"), {code: 10007}); }}},
        permissionsFor: () => ({has: () => true}), send: () => assert.fail("nobody would see it")
    }],
    ["refuses the message", {send: async () => { throw refusal(); }}]
]) test(`alerts and notices arrive in a DM when the channel ${what}`, async () => {
    client.channels.fetch = async () => channel;
    addUser(account());
    riotAccepts();
    await checkAlerts();
    assert.match(dms[0].embeds[0].description, /Test skin/);

    updateAccount("1", "p1", account => account.auth = null);
    now += DAY;
    await checkAlerts();
    assert.equal(dms[1].embeds[0].description, s("1").info.ALERTS_PAUSED_ONE);
});

test("an alert is sent again if Discord was down, but not if it refuses it", async () => {
    addUser(account());
    riotAccepts();
    client.channels.fetch = async () => null;
    client.users.fetch = async () => { throw new Error("ENOTFOUND discord.com"); };
    await checkAlerts();
    assert.equal(saved().checks.shopExpires, undefined);

    client.users.fetch = async () => ({send: async () => { throw refusal(); }});
    await checkAlerts();
    assert.ok(saved().checks.shopExpires > now / 1000);
});

test("an alert that nobody could get is remembered for their next command", async () => {
    addUser(account());
    riotAccepts();
    client.channels.fetch = async () => ({send: async () => { throw refusal(); }});
    client.users.fetch = async () => ({send: async () => { throw refusal(); }});
    await checkAlerts();
    assert.deepEqual(saved().checks.undelivered, [{at: now, skins: [SKIN]}]);

    // two commands at once show it once, and it's kept if that fails
    const told = [], interaction = {replied: true, user: {id: "1"}, followUp: async message => told.push(message)};
    await tellUndelivered({...interaction, followUp: async () => { throw refusal(); }});
    assert.equal(saved().checks.undelivered.length, 1);
    await Promise.all([tellUndelivered(interaction), tellUndelivered(interaction)]);
    assert.equal(told.length, 1);
    assert.match(told[0].embeds[0].description, /Test skin/);
    assert.equal(saved().checks.undelivered, undefined);
});

test("an alert of an account that is deleted while sending it isn't remembered", async () => {
    addUser(account());
    addUser(account("p2", {alerts: []}));
    riotAccepts();
    client.channels.fetch = async () => null;
    client.users.fetch = async () => ({send: async () => { deleteUser("1", 1); throw refusal(); }});
    await checkAlerts();
    assert.deepEqual(readUserJson("1").accounts.map(({puuid, checks}) => [puuid, checks.undelivered]), [["p2", undefined]]);
});

test("an alert is sent again if the channel failed for a moment and DMs are closed", async () => {
    addUser(account());
    riotAccepts();
    client.channels.fetch = async () => ({send: async () => { throw new Error("socket hang up"); }});
    client.users.fetch = async () => ({send: async () => { throw refusal(); }});
    await checkAlerts();
    assert.equal(saved().checks.shopExpires, undefined);
});

test("a channel that fails doesn't repeat the alert in the others", async () => {
    addUser(account("p1", {alerts: [{uuid: SKIN, channel_id: "c1"}, {uuid: SKIN_2, channel_id: "c2"}]}));
    riotAccepts();
    riot["/store/v3/storefront/"] = () => shop(SKIN, SKIN_2);
    const channel = client.channels.fetch;
    client.channels.fetch = async id => id === "c2" ? {id, send: async () => { throw new Error("socket hang up"); }} : channel(id);
    client.users.fetch = async () => { throw new Error("ENOTFOUND discord.com"); };
    for(let i = 0; i < 3; i++) await checkAlerts();
    assert.deepEqual(sent.map(({id}) => id), ["c1"]);

    client.channels.fetch = channel;
    await checkAlerts();
    assert.deepEqual(sent.map(({id}) => id), ["c1", "c2"]);
});

test("an account keeps its alert if another one is deleted during the check", async () => {
    addUser(account("p1", {alerts: []}));
    addUser(account("p2"));
    addUser(account("p3", {alerts: []}));
    riotAccepts();
    riot["/userinfo"] = () => {
        const json = readUserJson("1");
        if(json.accounts.length === 3) saveUserJson("1", {...json, accounts: json.accounts.slice(1)});
        return {body: {acct: {game_name: "Player", tag_line: "1"}}};
    };
    let calls = 0;
    riot["/store/v3/storefront/"] = () => shop(calls++ ? SKIN : SKIN_2);
    await checkAlerts();
    await checkAlerts();
    assert.match(texts()[0], /Test skin/);
});

for(const [what, change, expected] of [
    ["an alert that is removed", json => json.accounts[0].alerts = [], []],
    ["a daily shop that is turned off", json => json.settings.dailyShop = false, ["c1"]],
    ["a daily shop that is moved", json => json.settings.dailyShop = "c3", ["c1", "c3"]],
    ["everything, if it's removed", json => { json.accounts[0].alerts = []; json.settings.dailyShop = false; }, []]
]) test(`${what} during the check isn't sent to the old place`, async () => {
    addUser(account());
    const json = readUserJson("1");
    saveUserJson("1", {...json, settings: {...json.settings, dailyShop: what.startsWith("an alert") ? false : "c2"}});
    riotAccepts();
    riot["/store/v3/storefront/"] = () => {
        const json = readUserJson("1");
        change(json);
        saveUserJson("1", json);
        return shop();
    };
    await checkAlerts();
    assert.deepEqual(sent.map(({id}) => id), expected);
});

// the member is looked up right before sending
const duringDelivery = (t, change) => {
    let done = false;
    t.mock.method(client.channels, "fetch", async id => ({id, permissionsFor: () => ({has: () => true}), guild: {members: {fetch: async () => {
        if(done) return;
        done = true;
        const json = readUserJson("1");
        change(json);
        saveUserJson("1", json);
    }}}, send: async message => sent.push({id, message})}));
}

test("an alert that is removed right before sending isn't sent, and the others are", async t => {
    addUser(account("p1", {alerts: [{uuid: SKIN, channel_id: "c1"}, {uuid: SKIN_2, channel_id: "c1"}]}));
    riotAccepts();
    riot["/store/v3/storefront/"] = () => shop(SKIN, SKIN_2);
    duringDelivery(t, json => json.accounts[0].alerts.shift());
    await checkAlerts();
    assert.equal(sent.length, 1);
    assert.match(JSON.stringify(sent[0].message), new RegExp(SKIN_2));
    assert.doesNotMatch(JSON.stringify(sent[0].message), new RegExp(SKIN));
});

test("a daily shop that is moved right before sending goes to the new channel", async t => {
    addUser(account("p1", {alerts: []}));
    const json = readUserJson("1");
    saveUserJson("1", {...json, settings: {...json.settings, dailyShop: "c2"}});
    riotAccepts();
    duringDelivery(t, json => json.settings.dailyShop = "c3");
    await checkAlerts();
    assert.deepEqual(sent.map(({id}) => id), ["c3"]);
});

test("a daily shop isn't sent if another account is selected right before, and the next check sends that one", async t => {
    addUser(account("p2", {alerts: []}));
    addUser(account("p1", {alerts: []}));
    const json = readUserJson("1");
    saveUserJson("1", {...json, settings: {...json.settings, dailyShop: "c2"}});
    riotAccepts();
    duringDelivery(t, json => json.currentAccount = 1);
    await checkAlerts();
    assert.equal(sent.length, 0);
    await checkAlerts();
    assert.equal(sent.length, 1);
    assert.ok(requests.includes("/store/v3/storefront/p2"));
});

test("an alert that is added during the check isn't missed", async () => {
    addUser(account("p1", {alerts: [{uuid: "other", channel_id: "c1"}]}));
    riotAccepts();
    riot["/store/v3/storefront/"] = () => {
        addAlert("1", {uuid: SKIN, channel_id: "c1"});
        return shop();
    };
    await checkAlerts();
    assert.match(texts()[0], /Test skin/);
});

test("the first alert, added while the daily shop is loading, is sent in the next check", async () => {
    addUser(account("p1", {alerts: []}));
    const json = readUserJson("1");
    saveUserJson("1", {...json, settings: {...json.settings, dailyShop: "c9"}});
    riotAccepts();
    riot["/store/v3/storefront/"] = () => {
        if(!saved().alerts.length) addAlert("1", {uuid: SKIN, channel_id: "c1"});
        return shop();
    };
    await checkAlerts();
    await checkAlerts();
    await checkAlerts();
    assert.deepEqual(sent.map(({id}) => id), ["c9", "c1"]);
});

test("a skin in several undelivered messages is named once, with the last date", async () => {
    addUser(account("p1", {checks: {undelivered: [{at: now - 2 * DAY, skins: [SKIN]}, {at: now, skins: [SKIN]}]}}));
    const told = [];
    await tellUndelivered({replied: true, user: {id: "1"}, followUp: async message => told.push(message)});
    const {description} = told[0].embeds[0];
    assert.equal(description.match(/Test skin/g).length, 1);
    assert.ok(description.includes(`<t:${Math.floor(now / 1000)}:d>`));
});

test("a problem with the daily shop doesn't stop or repeat the alerts", async () => {
    addUser(account());
    const json = readUserJson("1");
    saveUserJson("1", {...json, settings: {...json.settings, dailyShop: "c9"}});
    riotAccepts();
    const channel = client.channels.fetch;
    client.channels.fetch = async id => id === "c9" ? {id, send: async () => { throw new Error("socket hang up"); }} : channel(id);
    client.users.fetch = async () => { throw new Error("ENOTFOUND discord.com"); };
    await checkAlerts();
    await checkAlerts();
    assert.equal(sent.length, 1);
    assert.equal(readUserJson("1").dailyShopExpires, undefined);
});

test("the user is told once a day when Riot doesn't answer for hours", async () => {
    addUser(account());
    riot["/authorize"] = () => null;
    for(let i = 0; i < 40 * 4; i++) { // 40 hours
        await checkAlerts();
        now += 15 * 60 * 1000;
    }
    assert.equal(sent.length, 2);
    assert.match(texts()[0], /couldn't check your shop yet/);
});

test("the user is told which shops were missed while the bot was off", async () => {
    addUser(account());
    riotAccepts();
    await checkAlerts();
    now += DAY; // the next day is on time
    await checkAlerts();
    assert.equal(sent.length, 2);

    now += 3 * DAY;
    await checkAlerts();
    assert.equal(sent.length, 4);
    assert.match(texts()[3], new RegExp(`<t:${Date.UTC(2027, 0, 12) / 1000}:f>.*<t:${Date.UTC(2027, 0, 14) / 1000}:f>`));
});

test("the first alert after a while without alerts isn't reported as a missed shop", async () => {
    addUser(account("p1", {alerts: [], checks: {shopExpires: 1000}}));
    addAlert("1", {uuid: SKIN, channel_id: "c1"});
    riotAccepts();
    await checkAlerts();
    assert.equal(sent.length, 1);
    assert.match(texts()[0], /Test skin/);
});

test("checking doesn't change the selected account, and one failure doesn't stop the others", async () => {
    addUser(account("p1"));
    addUser(account("p2"));
    saveUserJson("1", {...readUserJson("1"), currentAccount: 1});
    riotAccepts();
    let calls = 0;
    riot["/store/v3/storefront/"] = () => calls++ ? shop() : {statusCode: 500, body: {httpStatus: 500, errorCode: "INTERNAL"}};
    await checkAlerts();
    assert.equal(sent.length, 1);
    assert.equal(readUserJson("1").currentAccount, 1);
    assert.equal(saved(0).auth.cookies.ssid, "p1-renewed");
    assert.equal(saved(1).auth.cookies.ssid, "p2-renewed");
});

test("rejected tokens are replaced without closing the session or deleting the account", async () => {
    addUser(account("p1", {auth: {...account().auth, rso: jwt("p1", now / 1000 + 3600)}}));
    riotAccepts();
    let calls = 0;
    const badClaims = {statusCode: 400, body: {httpStatus: 400, errorCode: "BAD_CLAIMS"}};
    riot["/store/v3/storefront/"] = () => calls++ ? shop() : badClaims;
    await checkAlerts();
    assert.equal(sent.length, 1);
    assert.equal(saved().auth.ent, "new");

    riot["/store/v1/wallet/"] = () => badClaims;
    assert.deepEqual(await getBalance("1"), {success: false, temporary: true});
    assert.equal(saved().alerts.length, 1);
    assert.deepEqual(await authUser("1"), {success: true});
});

test("a renewed cookie is kept even if the rest of the sign-in fails", async () => {
    addUser(account("p1", {auth: {...account().auth, ent: null}, checks: {rejections: 2, lastRejection: 1}}));
    riotAccepts();
    riot["/userinfo"] = riot["/api/token/v1"] = () => null;
    await assert.rejects(refreshToken("1"));
    assert.equal(saved().auth.cookies.ssid, "p1-renewed");
    assert.equal(saved().checks.rejections, 0); // Riot accepted the session
});

test("a refresh doesn't undo what the user did in the meantime", async () => {
    addUser(account());
    const during = (change) => riot["/api/v1/authorization"] = () => { change(); return rejected; };

    during(() => updateAccount("1", "p1", account => account.auth = {rso: "r", cookies: {ssid: "newer"}}));
    assert.deepEqual(await refreshToken("1"), {success: true});
    assert.equal(saved().auth.cookies.ssid, "newer");

    during(() => fs.rmSync("data/users/1.json"));
    await refreshToken("1");
    assert.equal(getUser("1"), null);
});

test("/alerts explains that they are paused instead of showing a list", async () => {
    addUser(account("p1", {auth: null}));
    const message = await fetchAlerts({user: {id: "1"}});
    assert.equal(message.embeds[0].description, s("1").info.ALERTS_PAUSED_ONE);
    assert.equal(message.components[0].components[0].data.custom_id, "signin/1");
});

test("/alerts explains why a price is unknown", async () => {
    config.fetchSkinPrices = true, config.alertsPerPage = 10;
    addUser(account());
    const interaction = {user: {id: "1"}, channelId: "c1"}, {SKIN_PRICE_UNKNOWN, PRICE_UNKNOWN_WHY} = s("1").info;
    const unknown = [1, 2].map(n => ({uuid: `00000000-0000-4000-8000-0000000000f${n}`, channel_id: "c1"}));
    for(const alerts of [unknown, unknown.slice(1)]) {
        const {embeds: [{description}]} = await alertsPageEmbed(interaction, alerts, 0, "VP");
        assert.ok(description.endsWith(`*${SKIN_PRICE_UNKNOWN}: ${PRICE_UNKNOWN_WHY}*`), description);
    }
    const {embeds: [{description}]} = await alertsPageEmbed(interaction, unknown.map(alert => ({...alert, channel_id: "c2"})), 0, "VP");
    assert.equal(description, undefined); // it shows the channel instead of the price
});

test("/battlepass separates what you earned from what is left", async () => {
    addUser(account());
    const {embeds} = await renderBattlepass({
        success: true, bpdata: {progressionLevelReached: 29, progressionTowardsNextLevel: 17250}, nextReward: {XP: 22250, rewardName: "Card", rewardType: "PlayerCard"},
        totalxp: "300,000", xpneeded: "5,000", totalxpneeded: "680,000", weeklyxp: "0", season_days_left: 9
    }, 50, {user: {id: "1"}});
    assert.match(embeds[0].description, /XP earned: \*\*300,000\*\*/);
    assert.equal(embeds[0].fields[0].value.split("\n").length, embeds[0].fields[1].value.split("\n").length);
    assert.match(embeds.at(-1).fields[0].value, /17,250 \/ 22,250/);
});

test("/alerts still answers if the account was just deleted", async () => {
    const message = await fetchAlerts({user: {id: "1"}});
    assert.equal(message.embeds[0].description, s("1").error.NOT_REGISTERED);
});

test("an alert for a skin that valorant-api.com doesn't know is still sent", async () => {
    const unknown = "00000000-0000-4000-8000-00000000000f";
    addUser(account("p1", {alerts: [{uuid: unknown, channel_id: "c1"}]}));
    riotAccepts();
    riot["/store/v3/storefront/"] = () => shop(unknown);
    await checkAlerts();
    assert.equal(sent.length, 1);
    assert.ok(texts()[0].includes(s("1").info.UNKNOWN_ITEM));
    assert.equal(sent[0].message.embeds[0].thumbnail, undefined);
});

test("alerts in several channels mention /alerts even if the link to it isn't known", async () => {
    addUser(account("p1", {alerts: [{uuid: SKIN, channel_id: "c1"}, {uuid: SKIN_2, channel_id: "c2"}]}));
    riotAccepts();
    riot["/store/v3/storefront/"] = () => shop(SKIN, SKIN_2);
    await checkAlerts();
    assert.equal(sent.length, 2);
    for(const text of texts()) assert.match(text, /`\/alerts`/);
});

test("an alert goes to the account it was made for, or nowhere if that account was deleted", () => {
    addUser(account("p1", {alerts: []}));
    addUser(account("p2", {alerts: []}));
    const alert = {uuid: SKIN, channel_id: "c1"};
    assert.equal(addAlert("1", alert, "p1"), true);
    assert.equal(addAlert("1", alert, "deleted"), false);
    assert.equal(addAlert("2", alert), false);
    assert.deepEqual(readUserJson("1").accounts.map(a => a.alerts), [[alert], []]);
    assert.ok(alertExists("1", SKIN, "p1"));
    assert.equal(alertExists("1", SKIN), false);
});

test("a session is only called closed once the bot gives up on it", async () => {
    addUser(account());
    const interaction = {user: {id: "1", tag: "tester"}};
    for(let i = 0; i < 2; i++) {
        const message = await fetchAlerts(interaction);
        assert.equal(message.embeds[0].description, s("1").error.RIOT_UNAVAILABLE);
        assert.ok(saved().auth);
        now += HOUR;
    }
    const message = await fetchAlerts(interaction);
    assert.equal(message.embeds[0].description, s("1").info.ALERTS_PAUSED_ONE);
    assert.equal(saved().auth, null);
});

test("a first alert isn't sent if /alert already said that the skin is in the shop", async () => {
    config.useShopCache = true;
    addUser(account("p1", {alerts: []}));
    const expires = now / 1000 + 3600;
    fs.mkdirSync("data/shopCache", {recursive: true});
    fs.writeFileSync("data/shopCache/p1.json", JSON.stringify({offers: {offers: [SKIN], expires, accessory: {}}, bundles: [], timestamp: now}));
    const alert = {uuid: SKIN, channel_id: "c1"};
    addAlert("1", alert);
    assert.equal(saved().checks.shopExpires, undefined); // until the answer arrives
    rememberAnswer("1", alert, "p1", [], expires);
    riotAccepts();
    await checkAlerts();
    assert.equal(sent.length, 0);

    now += 2 * HOUR; // the next shop also has it
    await checkAlerts();
    assert.equal(sent.length, 1);
    assert.match(texts()[0], /Test skin/);
});

const WEAPON = "weapon:weapon", VP = "85ad13f7-3d1b-5128-9eb2-7cd8ee0b5741", SKIN_TYPE = "e7c63390-eda7-46e0-bb7a-a6abdacd2433";
const themes = (...uuids) => () => ({body: {status: 200, data: uuids.map(uuid => ({uuid, displayName: {"en-US": uuid === "theme" ? "Prime " : "prime"}}))}});
const withThemes = () => {
    riot["/v1/themes"] = themes("theme", "theme2");
    const weapons = riot["/v1/weapons"]();
    for(const skin of weapons.body.data[0].skins) skin.contentTierUuid = "tier"; // skins without one are never sold
    riot["/v1/weapons"] = () => weapons;
    // the longest address that matches has to go first
    riot = Object.fromEntries(Object.entries(riot).sort(([a], [b]) => b.length - a.length));
};
const withOthers = (nightMarket, bundles) => () => {
    const answer = shop("unwanted");
    if(nightMarket) answer.body.BonusStore = {BonusStoreRemainingDurationInSeconds: nightMarket, BonusStoreOffers: [
        {Offer: {OfferID: SKIN, Cost: {[VP]: 1775}}, DiscountPercent: 40, DiscountCosts: {[VP]: 1065}}]};
    answer.body.FeaturedBundle.Bundles = bundles.map(([uuid, seconds]) => ({DataAssetID: uuid, DurationRemainingInSeconds: seconds,
        Items: [{Item: {ItemTypeID: SKIN_TYPE, ItemID: SKIN_2, Amount: 1}, BasePrice: 1775, DiscountedPrice: 1000}]}));
    return answer;
};

test("an alert for a weapon tells about each of its skins, and has one button", async () => {
    withThemes();
    addUser(account("p1", {alerts: [{uuid: WEAPON, channel_id: "c1"}]}));
    riotAccepts();
    riot["/store/v3/storefront/"] = () => shop(SKIN, SKIN_2);
    await checkAlerts();
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0].message.embeds.slice(1).map(({title}) => title), ["Test skin", "Test skin"]);
    const buttons = sent[0].message.components[0].toJSON().components;
    assert.deepEqual(buttons.map(({custom_id, label}) => [custom_id, label]), [[`removealert/${WEAPON}/1/p1`, "Remove alert: Test skin"]]);
});

test("a collection split in parts is one, and an alert for a skin goes before the one for its group", async () => {
    withThemes();
    const weapons = riot["/v1/weapons"]().body;
    weapons.data[0].skins[1].themeUuid = "theme2";
    riot["/v1/weapons"] = () => ({body: weapons});
    addUser(account("p1", {alerts: [{uuid: "theme:theme", channel_id: "c1"}, {uuid: SKIN, channel_id: "c2"}]}));
    riotAccepts();
    riot["/store/v3/storefront/"] = () => shop(SKIN, SKIN_2);
    await checkAlerts();
    assert.deepEqual(sent.map(({id, message}) => [id, message.components[0].toJSON().components[0].custom_id]).sort(),
        [["c1", "removealert/theme:theme/1/p1"], ["c2", `removealert/${SKIN}/1/p1`]]);
});

test("the Night Market and each bundle are only told once", async () => {
    addUser(account("p1", {alerts: [{uuid: SKIN, channel_id: "c1"}, {uuid: SKIN_2, channel_id: "c1"}]}));
    riotAccepts();
    riot["/store/v3/storefront/"] = withOthers(20 * DAY / 1000, [["b1", 3 * DAY / 1000]]);
    await checkAlerts();
    assert.equal(sent.length, 1);
    assert.match(sent[0].message.embeds[1].description, /1065 ~~1775~~ \(-40%\)\nIn your Night Market/);
    assert.match(sent[0].message.embeds[2].description, /1775\nIn the \*\*/); // only the whole bundle has the discount

    now += DAY;
    riot["/store/v3/storefront/"] = withOthers(19 * DAY / 1000, [["b1", 2 * DAY / 1000]]);
    await checkAlerts();
    assert.equal(sent.length, 1);

    now += DAY;
    riot["/store/v3/storefront/"] = withOthers(18 * DAY / 1000, [["b1", DAY / 1000], ["b2", 9 * DAY / 1000]]);
    await checkAlerts();
    assert.equal(sent.length, 2);
    assert.equal(sent[1].message.embeds.length, 2);

    now += 30 * DAY;
    riot["/store/v3/storefront/"] = () => shop("unwanted");
    await checkAlerts();
    assert.deepEqual(saved().checks.told, {}); // it doesn't grow forever
});

test("a Night Market that couldn't be told is told in the next check", async t => {
    addUser(account());
    riotAccepts();
    riot["/store/v3/storefront/"] = withOthers(DAY / 1000, []);
    t.mock.method(client.channels, "fetch", async id => ({id, send: async () => { throw new Error("down"); }}));
    t.mock.method(client.users, "fetch", async () => { throw new Error("down"); });
    await checkAlerts();
    assert.equal(saved().checks.told, undefined);
    t.mock.method(client.channels, "fetch", async id => ({id, send: async message => sent.push({id, message})}));
    now += 15 * 60 * 1000;
    await checkAlerts();
    assert.equal(sent.length, 1);
});

test("if an account is deleted while its alert is sent, the next one doesn't get its Night Market", async t => {
    for(const puuid of ["p1", "p2"]) addUser(account(puuid, {alerts: [{uuid: SKIN, channel_id: "c1"}, {uuid: SKIN_2, channel_id: "c1"}]}));
    riotAccepts();
    let shops = 0;
    riot["/store/v3/storefront/"] = () => {
        const answer = withOthers(shops++ ? 0 : 20 * DAY / 1000, [])();
        answer.body.SkinsPanelLayout.SingleItemOffers = [SKIN_2];
        return answer;
    };
    t.mock.method(client.channels, "fetch", async id => ({id, send: async message => {
        sent.push({id, message});
        const json = readUserJson("1");
        if(json.accounts.length === 2) saveUserJson("1", {...json, accounts: json.accounts.slice(1)});
    }}));
    await checkAlerts();
    assert.equal(shops, 2);
    assert.deepEqual(sent.map(({message}) => message.components[0].toJSON().components[0].custom_id.split("/").at(-1)), ["p1", "p2"]);
    assert.match(texts()[1], /daily shop/);
});

test("a skin that is free with its bundle says so, next to what it costs on its own", async () => {
    addUser(account("p1", {alerts: [{uuid: SKIN_2, channel_id: "c1"}]}));
    riotAccepts();
    riot["/store/v3/storefront/"] = () => {
        const answer = withOthers(0, [["b1", 3 * DAY / 1000]])();
        answer.body.FeaturedBundle.Bundles[0].Items[0].DiscountedPrice = 0;
        return answer;
    };
    await checkAlerts();
    assert.match(sent[0].message.embeds[1].description, /1775\nThat's the price if you only buy this\. With the whole bundle, it's free\.\nIn the/);
});

test("a skin that comes back in a later Night Market is told again", async () => {
    addUser(account("p1", {checks: {told: {[`nightMarket/${SKIN}`]: now / 1000 - 30 * DAY / 1000}}}));
    riotAccepts();
    riot["/store/v3/storefront/"] = withOthers(10 * DAY / 1000, []);
    await checkAlerts();
    assert.equal(sent.length, 1);
    now += DAY;
    await checkAlerts();
    assert.equal(sent.length, 1);
});

test("a channel that fails until the next day doesn't repeat the Night Market in the others", async t => {
    addUser(account("p1", {alerts: [{uuid: SKIN, channel_id: "c1"}, {uuid: SKIN_2, channel_id: "c2"}]}));
    riotAccepts();
    riot["/store/v3/storefront/"] = withOthers(10 * DAY / 1000, [["b1", 10 * DAY / 1000]]);
    let down = true;
    t.mock.method(client.channels, "fetch", async id => ({id, send: async message => {
        if(id === "c2" && down) throw new Error("socket hang up");
        sent.push({id, message});
    }}));
    t.mock.method(client.users, "fetch", async () => { throw new Error("ENOTFOUND discord.com"); });
    for(let i = 0; i < 3; i++, now += DAY) await checkAlerts();
    assert.deepEqual(sent.map(({id}) => id), ["c1"]);
    down = false;
    await checkAlerts();
    assert.deepEqual(sent.map(({id}) => id), ["c1", "c2"]);
});

test("an alert for a group waits if a skin in the shop is too new for the list", async () => {
    withThemes();
    addUser(account("p1", {alerts: [{uuid: WEAPON, channel_id: "c1"}]}));
    riotAccepts();
    const weapons = riot["/v1/weapons"], old = structuredClone(weapons().body);
    old.data[0].skins.pop();
    riot["/v1/weapons"] = () => ({body: old});
    await getSkin(SKIN);

    // the game is updated, but the new list can't be downloaded
    riot["/v1/version"] = () => ({body: {status: 200, data: {manifestId: "M2", riotClientVersion: "1", riotClientBuild: "1"}}});
    await fetchRiotVersionData();
    riot["/v1/weapons"] = () => null;
    riot["/store/v3/storefront/"] = () => shop(SKIN, SKIN_2);
    await checkAlerts();
    assert.equal(sent.length, 1); // the one that is known
    assert.ok(!saved().checks.shopExpires);

    now += 15 * 60 * 1000;
    riot["/v1/weapons"] = weapons;
    await fetchData(["skins"], true);
    await checkAlerts();
    await checkAlerts();
    assert.equal(sent.length, 2);
    assert.ok(saved().checks.shopExpires);
});

test("without the list of skins, an alert for a group waits, and the others are sent once", async () => {
    withThemes();
    addUser(account("p1", {alerts: [{uuid: SKIN, channel_id: "c1"}, {uuid: WEAPON, channel_id: "c1"}]}));
    riotAccepts();
    riot["/store/v3/storefront/"] = () => shop(SKIN, SKIN_2);
    const weapons = riot["/v1/weapons"];
    riot["/v1/weapons"] = () => null;
    await checkAlerts();
    assert.equal(sent.length, 1);
    assert.ok(!saved().checks.shopExpires);

    now += 15 * 60 * 1000;
    riot["/v1/weapons"] = weapons;
    await checkAlerts();
    assert.equal(sent.length, 2);
    assert.match(JSON.stringify(sent[1].message.components[0].toJSON()), /removealert\/weapon:weapon/);
    assert.ok(saved().checks.shopExpires);

    now += 15 * 60 * 1000;
    await checkAlerts();
    assert.equal(sent.length, 2);
});

test("the list of skins from an old version is downloaded again, and the prices are kept", async () => {
    withThemes();
    await getSkin(SKIN);
    addPrices([{OfferID: SKIN, Cost: {[VP]: 1775}}]);
    const file = JSON.parse(fs.readFileSync("data/skins.json", "utf-8"));
    delete file.themes;
    for(const skin of Object.values(file.skins)) delete skin?.themeUuid;
    fs.writeFileSync("data/skins.json", JSON.stringify(file));
    clearCache();
    assert.equal((await getSkinGroup(WEAPON)).skins.size, 2);
    assert.equal((await getSkinGroup("theme:theme")).skins.size, 2);
    assert.equal((await getSkin(SKIN)).price, 1775);
});

test("the shop says what someone already has, and if the skin comes to the Night Market", async () => {
    withThemes();
    const {data} = riot["/v1/weapons"]().body, knifeSkin = data[0].skins[1];
    data.push({...data[0], uuid: WeaponTypeUuid.Knife, skins: [{...knifeSkin, uuid: "knife", themeUuid: null, levels: [{...knifeSkin.levels[0], uuid: "knife-level"}]}]});
    const text = async (uuid, owned, price = 1775, inNightMarket) => (await worthLines({...await getSkin(uuid), price}, owned && new Set(owned), "1", inNightMarket)).join("\n");
    assert.equal(await text(SKIN, [SKIN_2]), "-# 🧩 With this one you complete the Prime collection\n-# 🔫 Skins you have for this weapon: 1\n-# 🌙 One day it could be cheaper in the Night Market");
    assert.equal(await text(SKIN, [], 2175), "-# 🔫 You don't have any skin for this weapon yet\n-# 🌙 It's one of those that don't come to the Night Market");
    assert.equal(await text(SKIN, [], 1775, true), "-# 🔫 You don't have any skin for this weapon yet"); // it's already there
    assert.equal(await text(SKIN, [SKIN, SKIN_2]), ""); // bought today
    const knife = {...await getSkin(SKIN), weapon: WeaponTypeUuid.Knife, themeUuid: null};
    assert.deepEqual(await worthLines(knife, new Set(), "1"), ["-# 🔪 You don't have any knife yet"]);
    assert.deepEqual(await worthLines(knife, new Set(["knife-level"]), "1"), ["-# 🔪 Knives you have: 1"]);
    assert.equal(await text(SKIN, null), "-# 🌙 One day it could be cheaper in the Night Market");
});

test("the skins that someone has aren't shown if they hide their collection, and the shop works without them", async () => {
    withThemes();
    riot["/store/v1/entitlements/"] = () => ({body: {Entitlements: [{ItemID: SKIN_2}]}});
    addUser(account("p1", {alerts: []}));
    riotAccepts();
    const set = setting => { const json = readUserJson("1"); saveUserJson("1", {...json, settings: {...json.settings, ...setting}}); };
    set({dailyShop: "c1", othersCanViewColl: false});
    await checkAlerts();
    assert.doesNotMatch(JSON.stringify(sent[0].message), /🧩|🔫/);

    now += DAY;
    set({othersCanViewColl: true});
    await checkAlerts();
    assert.match(JSON.stringify(sent[1].message), /complete the Prime collection/);

    config.loadoutCacheExpiration = 1000;
    now += DAY;
    riot["/store/v1/entitlements/"] = () => null;
    await checkAlerts();
    assert.match(JSON.stringify(sent[2].message), /Test skin/);
    assert.doesNotMatch(JSON.stringify(sent[2].message), /🧩|🔫/);
});

const byCommand = {user: {id: "1", tag: "tester"}};
const signedIn = () => account("p1", {alerts: [], auth: {rso: jwt("p1", now / 1000 + 3600), idt: "id", ent: "ent", cookies: {ssid: "p1"}}});
const offers = () => ({success: true, offers: [SKIN], expires: now / 1000 + 1000});
const setSettings = (setting) => { const json = readUserJson("1"); saveUserJson("1", {...json, settings: {...json.settings, ...setting}}); };
const ownsTheOther = () => ({body: {Entitlements: [{ItemID: SKIN_2}]}});

test("if Riot takes too long to say what someone has, the shop is shown without it", async t => {
    addUser(signedIn());
    config.loadoutCacheExpiration = 0;
    config.requestTimeout = 20_000;
    riot["/store/v1/entitlements/"] = () => "never";
    await getSkin(SKIN);
    t.mock.timers.enable({apis: ["setTimeout"]});
    const shown = renderOffers(offers(), byCommand, getUser("1"), "VP");
    while(!requests.some(path => path.includes("entitlements/p1"))) await new Promise(setImmediate);
    t.mock.timers.tick(3000);
    const text = JSON.stringify(await shown);
    assert.match(text, /Test skin/);
    assert.doesNotMatch(text, /🧩|🔫/);
});

test("a collection without a name doesn't break the shop or the other collections", async () => {
    withThemes();
    const themes = riot["/v1/themes"](), weapons = riot["/v1/weapons"]();
    themes.body.data.push({uuid: "unnamed", displayName: {}});
    weapons.body.data[0].skins[1].themeUuid = "unnamed";
    riot["/v1/themes"] = () => themes;
    assert.equal((await getSkinGroup("theme:theme")).skins.size, 1);
    const broken = {...await getSkin(SKIN), get themeUuid() { throw new Error("broken"); }};
    assert.deepEqual(await worthLines(broken, new Set(), "1"), []);
});

test("a session that is closed while showing a saved shop is told, instead of showing the shop", async () => {
    for(const render of [
        () => renderOffers(offers(), byCommand, getUser("1"), "VP"),
        () => renderNightMarket({success: true, offers: [{uuid: SKIN, realPrice: 1775, nmPrice: 1000, percent: 40}], expires: now / 1000 + 1000}, byCommand, "1", "VP")
    ]) {
        addUser(account("p1", {alerts: []}));
        config.loadoutCacheExpiration = 0;
        updateAccount("1", "p1", user => user.checks = {rejections: 2, lastRejection: now - HOUR});
        const message = await render();
        assert.equal(saved().auth, null);
        assert.match(message.embeds[0].description, /session was closed/);
        assert.equal(message.embeds.length, 1);
    }
});

test("the daily shop doesn't close a session only to know what someone has", async () => {
    addUser(account("p1", {alerts: []}));
    config.loadoutCacheExpiration = 0;
    updateAccount("1", "p1", user => user.checks = {rejections: 2, lastRejection: now - HOUR});
    assert.match(JSON.stringify(await renderOffers(offers(), "1", getUser("1"), "VP")), /Test skin/);
    assert.ok(saved().auth);
    assert.ok(!requests.includes("/authorize"));
});

test("someone who hides their collection while Riot answers doesn't show it", async () => {
    withThemes();
    addUser(signedIn());
    config.loadoutCacheExpiration = 0;
    riot["/store/v1/entitlements/"] = () => {
        setSettings({othersCanViewColl: false});
        return ownsTheOther();
    };
    const text = JSON.stringify(await renderOffers(offers(), byCommand, getUser("1"), "VP"));
    assert.match(text, /Test skin/);
    assert.doesNotMatch(text, /🧩|🔫/);
});

test("the check waits before the next account if it only asked Riot what someone has", async () => {
    addUser(account("p2"));
    addUser(signedIn());
    setSettings({dailyShop: "c1"});
    riotAccepts();
    riot["/store/v1/entitlements/"] = ownsTheOther;
    Object.assign(config, {useShopCache: true, loadoutCacheExpiration: 0, delayBetweenAlerts: 200});
    const json = readUserJson("1");
    json.accounts.sort((a, b) => a.puuid < b.puuid ? -1 : 1);
    saveUserJson("1", {...json, currentAccount: 1});
    await getOffers("1");
    requests = [];

    const start = performance.now();
    await checkAlerts();
    assert.ok(performance.now() - start >= 190);
    assert.ok(!requests.some(path => path.includes("storefront/p1")));
    assert.ok(requests.some(path => path.includes("entitlements/p1")));
    assert.ok(requests.some(path => path.includes("storefront/p2")));
});

test("what the Night Market is, is said once, and only if the shop mentions it", async () => {
    addUser(signedIn());
    riot["/store/v1/entitlements/"] = ownsTheOther;
    const text = async () => JSON.stringify(await renderOffers({...offers(), offers: [SKIN, SKIN_2]}, byCommand, getUser("1"), "VP"));
    assert.doesNotMatch(await text(), /🌙/); // the prices aren't known
    addPrices([SKIN, SKIN_2].map(uuid => ({OfferID: uuid, Cost: {[VP]: 1775}})));
    assert.equal((await text()).split("sale with discounts").length, 2);
});

test("a shop that someone hides from others isn't counted in the stats", async () => {
    config.trackStoreStats = true;
    addUser(signedIn());
    setSettings({othersCanViewShop: false});
    assert.ok((await getOffers("1")).success);
    assert.equal(getOverallStats().shopsIncluded, 0);
    setSettings({othersCanViewShop: true});
    await getOffers("1");
    assert.equal(getOverallStats().shopsIncluded, 1);
});
