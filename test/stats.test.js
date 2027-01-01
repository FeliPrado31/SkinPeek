import {afterEach, beforeEach, test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import "../discord/bot.js"; // first, because of the circular imports
import config from "../misc/config.js";
import {countAlerts, renderRanking, topOf} from "../discord/ranking.js";
import {addStore, getOverallStats, getRecentStats, getStatsFor, loadStats} from "../misc/stats.js";
import {deleteUser, deleteWholeUser, saveUserJson} from "../valorant/accountSwitcher.js";

const root = process.cwd(), initialConfig = {...config};
const DAY = 24 * 60 * 60 * 1000;
let folder, now;

const key = (time) => { const date = new Date(time); return `${date.getUTCDate()}-${date.getUTCMonth() + 1}-${date.getUTCFullYear()}`; };
const saved = () => JSON.parse(fs.readFileSync("data/stats.json", "utf-8")).stats;
const write = (stats) => fs.writeFileSync("data/stats.json", JSON.stringify({fileVersion: 2, stats}));

beforeEach(() => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), "skinpeek-"));
    process.chdir(folder);
    fs.mkdirSync("data/shopCache", {recursive: true});
    Object.assign(config, {trackStoreStats: true, statsExpirationDays: 14});
    now = Date.now();
    write({});
    saveUserJson("1", {currentAccount: 1, accounts: ["one", "two"].map(puuid => ({username: puuid, puuid, alerts: []}))});
});

afterEach(() => {
    for(const key of Object.keys(config)) delete config[key];
    Object.assign(config, initialConfig);
    process.chdir(root);
    fs.rmSync(folder, {recursive: true, force: true});
});

test("/forget removes the account from the stats and keeps the counts", () => {
    for(const puuid of ["one", "two", "three"]) addStore(puuid, ["skin"]);
    addStore("one", ["skin"]); // already counted today
    assert.deepEqual(saved()[key(now)].users, ["one", "two", "three"]);

    deleteUser("1", 1);
    assert.deepEqual(saved()[key(now)].users, ["two", "three"]);

    config.trackStoreStats = false; // they may have been turned off later
    deleteWholeUser("1");
    assert.deepEqual(saved()[key(now)], {shopsIncluded: 3, items: {skin: 3}, users: ["three"]});
});

test("the ids of previous days are removed, and the counts stay until they expire", () => {
    const day = {shopsIncluded: 2, items: {skin: 1}, users: ["one", "two"]};
    write({[key(now)]: day, [key(now - DAY)]: day, [key(now - 20 * DAY)]: day});
    assert.deepEqual(getOverallStats(), {shopsIncluded: 4, items: {skin: 2}});
    const {users, ...counts} = day;
    assert.deepEqual(saved(), {[key(now)]: day, [key(now - DAY)]: counts});
});

test("an account is deleted even if the stats can't be read", t => {
    const error = t.mock.method(console, "error", () => {});
    fs.writeFileSync("data/stats.json", "{");
    loadStats();
    deleteWholeUser("1");
    assert.equal(fs.existsSync("data/users/1.json"), false);
    assert.ok(error.mock.callCount());
});

test("the ranking has the last 7 days, and ties share a place", () => {
    const day = (items) => ({shopsIncluded: 1, items});
    write({[key(now)]: day({a: 1, b: 1}), [key(now - 6 * DAY)]: day({b: 1}), [key(now - 7 * DAY)]: day({a: 5})});
    assert.deepEqual(getRecentStats(7), {shopsIncluded: 2, items: {a: 1, b: 2}});

    const counts = {a: 1, b: 2, "weapon:x": 1};
    assert.deepEqual(topOf(counts, 2), [{place: 1, uuid: "b", count: 2}, {place: 2, uuid: "a", count: 1}]);
    assert.deepEqual(topOf(counts).map(({place}) => place), [1, 2, 2]);
});

const wants = (id, ...accounts) => saveUserJson(String(id), {currentAccount: 1, accounts: accounts.map((uuids, i) =>
    ({username: "x", puuid: `${id}-${i}`, alerts: uuids.map(uuid => ({uuid, channel_id: "c"}))})), settings: {}});

test("an alert is only in the ranking if several people have it and several don't", () => {
    for(let id = 1; id <= 4; id++) wants(id, ["a", "b"], ["a"]); // each person counts once
    for(let id = 5; id <= 9; id++) wants(id, ["b"]);
    assert.deepEqual(countAlerts(), {}); // 4 have one, and all of them have the other
    wants(10, ["a"]);
    assert.deepEqual(countAlerts(), {a: 5});
    for(let id = 11; id <= 14; id++) wants(id, []);
    assert.deepEqual(countAlerts(), {a: 5, b: 9});
});

test("the ranking doesn't say how many people want a skin, or change when one alert is added", async t => {
    for(const method of ["log", "error"]) t.mock.method(console, method, () => {});
    t.mock.method(https, "request", () => { throw new Error("no network"); });
    for(let id = 1; id <= 11; id++) wants(id, id <= 5 ? ["a"] : id <= 9 ? ["b"] : []);
    const wanted = async () => (await renderRanking({user: {id: "1"}})).embeds[2].description;
    const before = await wanted();
    assert.match(before, /🥇/);
    assert.doesNotMatch(before.split("\n\n")[1], /\d/);

    wants(10, ["b"]);
    assert.equal(await wanted(), before);
    const real = Date.now();
    t.mock.method(Date, "now", () => real + DAY);
    assert.notEqual(await wanted(), before);
});

test("skins seen the same number of times share their place", () => {
    write({[key(now)]: {shopsIncluded: 4, items: {a: 3, b: 1, c: 1, d: 2}}});
    assert.deepEqual(["a", "d", "b", "c"].map(uuid => getStatsFor(uuid).rank), [1, 2, 3, 3]);
});
