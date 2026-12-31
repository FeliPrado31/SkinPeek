import {beforeEach, mock, test} from "node:test";
import assert from "node:assert/strict";
import "../discord/bot.js"; // first, because of the circular imports
import config from "../misc/config.js";
import {renderProfile} from "../discord/embed.js";
import {getMMRByPUUID, resetHenrikLimit} from "../valorant/henrikApi.js";
import {fetchMatchHistory, getAccountInfo} from "../valorant/profile.js";

let now = 1e12, puuid = 0, fetch;
const headers = (remaining, reset = 20) => ({"x-ratelimit-remaining": remaining, "x-ratelimit-reset": reset});
const respondWith = (body, status = 200, headers = {}) => { fetch = mock.method(globalThis, "fetch", async () => new Response(body, {status, headers})); };
const call = () => getMMRByPUUID("eu", "id");
const user = () => ({puuid: `player${puuid}`, region: "eu"});

beforeEach(() => {
    puuid++;
    now += 3600_000;
    mock.restoreAll();
    mock.method(Date, "now", () => now);
    resetHenrikLimit();
    Object.assign(config, {HDevToken: "key", HDevRequestsPerMinute: 30, careerCacheExpiration: 600_000});
});

test("sends the key and returns the data", async () => {
    respondWith('{"status": 200, "data": {"a": 1}}', 200, headers(29));
    assert.deepEqual(await call(), {data: {a: 1}, error: null});
    assert.equal(fetch.mock.calls[0].arguments[0], "https://api.henrikdev.xyz/valorant/v2/by-puuid/mmr/eu/id");
    assert.equal(fetch.mock.calls[0].arguments[1].headers.Authorization, "key");
});

test("returns the API's errors, even if they aren't JSON", async () => {
    respondWith('{"errors": [{"message": "Not found"}]}', 404);
    assert.deepEqual((await call()).error, {message: "Not found", notFound: true});
    respondWith("<html>", 502);
    assert.deepEqual((await call()).error, {message: "HTTP 502", notFound: false});
});

test("stops when HenrikDev says there is nothing left, until it resets", async () => {
    respondWith('{"data": {}}', 200, headers(0));
    await call();
    assert.equal((await call()).error.retryAt, now + 20_000);
    assert.equal(fetch.mock.callCount(), 1);
    now += 20_000;
    assert.equal((await call()).error, null);
});

test("waits after a 429", async () => {
    respondWith("{}", 429, {"retry-after": 7});
    assert.equal((await call()).error.retryAt, now + 7000);
    assert.equal((await call()).error.retryAt, now + 7000);
    assert.equal(fetch.mock.callCount(), 1);
});

test("never makes more than 30 calls a minute, even without headers or all at once", async () => {
    respondWith('{"data": {}}');
    const results = await Promise.all(Array.from({length: 35}, call));
    assert.equal(fetch.mock.callCount(), 30);
    assert.equal(results.filter(r => r.error?.retryAt === now + 60_000).length, 5);
});

test("a profile takes 2 calls, shared by everyone who asks for it", async () => {
    respondWith('{"data": {"current_data": {}}}', 200, headers(20));
    const results = await Promise.all([getAccountInfo(user()), getAccountInfo(user())]);
    assert.ok(results.every(r => r.success));
    await getAccountInfo(user());
    assert.equal(fetch.mock.callCount(), 2);
    now += 600_000;
    await getAccountInfo(user());
    assert.equal(fetch.mock.callCount(), 4);
});

test("being limited halfway keeps what was loaded, and tells the user when to come back", async () => {
    respondWith('{"data": {"current_data": {}}}', 200, headers(0));
    const result = await getAccountInfo(user());
    assert.deepEqual(result, {success: false, error: "Rate limited", retryAt: now + 20_000});
    assert.match((await renderProfile(null, result, "1")).embeds[0].description, new RegExp(`Try again <t:${result.retryAt / 1000}:R>`));

    now += 20_000;
    assert.ok((await getAccountInfo(user())).success);
    assert.equal(fetch.mock.callCount(), 2);
});

test("a network error isn't cached", async () => {
    fetch = mock.method(globalThis, "fetch", async () => { throw new Error("offline"); });
    await assert.rejects(getAccountInfo(user()), /offline/);
    respondWith('{"data": {"current_data": {}}}');
    assert.ok((await getAccountInfo(user())).success);
});

test("the match history joins the matches with their rank changes", async () => {
    const id = user().puuid;
    const player = {puuid: id, team: "Red", character: "Jett", damage_made: 3000, assets: {agent: {small: "a"}}, stats: {headshots: 1, bodyshots: 2, legshots: 1, score: 4000, kills: 20, deaths: 10, assists: 3}};
    const match = {metadata: {matchid: "m", map: "Bind", rounds_played: 20}, players: {all_players: [player]}, teams: {red: {rounds_won: 13, rounds_lost: 7}}};
    fetch = mock.method(globalThis, "fetch", async (url) => new Response(JSON.stringify({data: url.includes("mmr-history") ? [{match_id: "m", mmr_change_to_last_game: 18, images: {large: "i"}}] : [match]})));
    const {data} = await fetchMatchHistory(user());
    assert.equal(data[0].player.mmr, "+18");
    assert.equal(data[0].player.kd, "2.0");
    await fetchMatchHistory(user());
    assert.equal(fetch.mock.callCount(), 2);
});

test("someone who never played ranked still has a profile", async () => {
    fetch = mock.method(globalThis, "fetch", async (url) => url.includes("/account/")
        ? new Response(JSON.stringify({data: {name: "Test", tag: "EUW", account_level: 5}}))
        : new Response(JSON.stringify({errors: [{message: "Not found"}]}), {status: 404}));
    const info = await getAccountInfo(user());
    assert.ok(info.success);
    const {embeds} = await renderProfile({user: {id: "1"}}, info, "1");
    assert.equal(embeds[0].author.name, "Unranked");
    assert.doesNotMatch(JSON.stringify(embeds), /undefined|null|NaN/);
    assert.deepEqual(await fetchMatchHistory(user()), {success: false, empty: true});
});

test("a match without shots, deaths or a rank change has no strange numbers", async () => {
    const id = user().puuid;
    const player = {puuid: id, team: "Red", character: "Jett", damage_made: 0, stats: {headshots: 0, bodyshots: 0, legshots: 0, score: 0, kills: 0, deaths: 0, assists: 0}};
    const match = {metadata: {matchid: "m", map: "Bind", rounds_played: 0}, players: {all_players: [player]}, teams: null};
    const other = {...match, players: {all_players: []}};
    fetch = mock.method(globalThis, "fetch", async (url) => new Response(JSON.stringify({data: url.includes("mmr-history") ? null : [match, other]})));
    const {data} = await fetchMatchHistory(user());
    assert.equal(data.length, 1);
    assert.doesNotMatch(JSON.stringify(data), /undefined|NaN|Infinity/);
});
