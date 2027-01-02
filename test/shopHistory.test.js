import {afterEach, beforeEach, test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import "../discord/bot.js"; // first, because of the circular imports
import config from "../misc/config.js";
import {addCachedShopsToHistory, clearShopHistory, deleteOldShops, getShopHistory, saveToShopHistory, skipShopHistory} from "../misc/shopHistory.js";
import {deleteUser, deleteWholeUser, logoutUser, readUserJson, saveUserJson} from "../valorant/accountSwitcher.js";

const root = process.cwd(), initialConfig = {...config};
const DAY = 24 * 60 * 60;
const at = (date) => Date.parse(date) / 1000;
const empty = {days: {}, nightMarkets: {}};
let folder;

beforeEach((t) => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), "skinpeek-"));
    process.chdir(folder);
    config.shopHistoryDays = 365;
    t.mock.timers.enable({apis: ["Date"], now: Date.parse("2027-01-10T12:00:00Z")});
    saveUserJson("1", {currentAccount: 1, accounts: ["one", "two"].map(puuid => ({username: puuid, puuid, alerts: []})), settings: {}});
});

afterEach(() => {
    for(const key of Object.keys(config)) delete config[key];
    Object.assign(config, initialConfig);
    process.chdir(root);
    fs.rmSync(folder, {recursive: true, force: true});
});

test("each shop is saved once, on the day it was for", (t) => {
    saveToShopHistory("one", ["a"], at("2027-01-10T00:00:02Z")); // seconds after or before midnight
    saveToShopHistory("one", ["b"], at("2027-01-10T23:59:58Z"), null);
    const writes = t.mock.method(fs, "writeFileSync");
    saveToShopHistory("one", ["b"], at("2027-01-11T00:00:00Z"), null);
    assert.equal(writes.mock.callCount(), 0);
    assert.deepEqual(getShopHistory("one"), {days: {"2027-01-09": ["a"], "2027-01-10": ["b"]}, nightMarkets: {}});
    assert.deepEqual(getShopHistory("two"), empty);
});

test("a night market is saved once, however many days it is open", () => {
    const market = {offers: [{uuid: "a", realPrice: 1775, nmPrice: 1000, percent: 43}], expires: at("2027-01-20T00:00:00Z")};
    for(const day of [10, 11]) saveToShopHistory("one", ["b"], at(`2027-01-${day}T00:00:00Z`) + DAY, market);
    assert.deepEqual(getShopHistory("one").nightMarkets, {"2027-01-19": market.offers});
});

test("the shops saved by an older version are added when the bot starts", (t) => {
    const log = t.mock.method(console, "log", () => {}), error = t.mock.method(console, "error", () => {});
    fs.mkdirSync("data/shopCache", {recursive: true});
    fs.writeFileSync("data/shopCache/one.json", JSON.stringify({offers: {offers: ["a"], expires: at("2027-01-11T00:00:00Z")}, night_market: null}));
    fs.writeFileSync("data/shopCache/two.json", "{");
    fs.writeFileSync("data/shopCache/deleted.json", "{");
    addCachedShopsToHistory();
    addCachedShopsToHistory();
    assert.deepEqual(getShopHistory("one"), {days: {"2027-01-10": ["a"]}, nightMarkets: {}});
    assert.deepEqual(fs.readdirSync("data/shopHistory"), ["one.json"]);
    assert.equal(log.mock.callCount(), 1);
    assert.equal(error.mock.callCount(), 2);
});

test("old shops are removed, and nothing is saved if it's turned off or Riot left something out", () => {
    saveToShopHistory("one", ["old"], at("2026-01-09T00:00:00Z"));
    assert.deepEqual(getShopHistory("one"), empty);
    saveToShopHistory("one", [], at("2027-01-11T00:00:00Z"));
    saveToShopHistory("one", ["a"], NaN);
    config.shopHistoryDays = 0;
    saveToShopHistory("one", ["a"], at("2027-01-11T00:00:00Z"));
    assert.equal(fs.existsSync("data/shopHistory"), false);
});

test("a damaged file is kept apart, and /forget deletes it too", (t) => {
    t.mock.method(console, "error", () => {});
    for(const puuid of ["one", "two"]) saveToShopHistory(puuid, ["a"], at("2027-01-11T00:00:00Z"));
    fs.writeFileSync("data/shopHistory/one.json", "{");
    saveToShopHistory("one", ["b"], at("2027-01-11T00:00:00Z"));
    assert.deepEqual(getShopHistory("one").days, {"2027-01-10": ["b"]});
    assert.equal(fs.readdirSync("data/shopHistory").length, 3);

    logoutUser("1", 1);
    assert.equal(fs.readdirSync("data/shopHistory").length, 3);
    deleteUser("1", 1);
    assert.deepEqual(fs.readdirSync("data/shopHistory"), ["two.json"]);
    deleteWholeUser("1");
    assert.deepEqual(fs.readdirSync("data/shopHistory"), []);
});

test("what someone deletes doesn't come back, and a shop isn't added if they turned it off", (t) => {
    const shop = JSON.stringify({offers: {offers: ["a"], expires: at("2027-01-11T00:00:00Z")}, night_market: null});
    fs.mkdirSync("data/shopCache", {recursive: true});
    for(const puuid of ["one", "two"]) fs.writeFileSync(`data/shopCache/${puuid}.json`, shop);
    t.mock.method(console, "log", () => {});
    saveToShopHistory("one", ["b"], at("2027-01-10T00:00:00Z"));
    clearShopHistory("one");
    saveUserJson("1", {...readUserJson("1"), settings: {saveShopHistory: false}});
    addCachedShopsToHistory();
    assert.deepEqual([getShopHistory("one"), getShopHistory("two")], [empty, empty]);
    saveUserJson("1", {...readUserJson("1"), settings: {saveShopHistory: true}});
    addCachedShopsToHistory();
    assert.deepEqual([getShopHistory("one"), getShopHistory("two")], [empty, {days: {"2027-01-10": ["a"]}, nightMarkets: {}}]);
});

test("a user file that can't be read doesn't stop the bot or the other users", (t) => {
    t.mock.method(console, "log", () => {});
    const error = t.mock.method(console, "error", () => {});
    fs.mkdirSync("data/shopCache", {recursive: true});
    fs.writeFileSync("data/shopCache/one.json", JSON.stringify({offers: {offers: ["a"], expires: at("2027-01-11T00:00:00Z")}}));
    fs.mkdirSync("data/users/0.json"); // reading it fails
    addCachedShopsToHistory();
    assert.deepEqual(getShopHistory("one").days, {"2027-01-10": ["a"]});
    assert.equal(error.mock.callCount(), 1);
});

test("old shops aren't shown and are deleted, also if no new ones are saved", () => {
    const days = {"2026-01-09": ["old"], "2026-01-10": ["a"]}, nightMarkets = {"2026-01-01": []};
    fs.mkdirSync("data/shopHistory", {recursive: true});
    const write = (puuid, history) => fs.writeFileSync(`data/shopHistory/${puuid}.json`, JSON.stringify({version: 1, ...history}));
    write("one", {days, nightMarkets});
    write("two", {days: {"2027-01-09": ["b"]}, nightMarkets: {}});
    for(const date of ["2025-12-01", "2026-12-01"]) fs.writeFileSync(`data/shopHistory/one.json.corrupt-${Date.parse(date)}`, "{");
    assert.deepEqual(getShopHistory("one"), {days: {"2026-01-10": ["a"]}, nightMarkets: {}});

    config.shopHistoryDays = 0;
    deleteOldShops();
    assert.match(fs.readFileSync("data/shopHistory/one.json", "utf-8"), /old/);
    config.shopHistoryDays = 365;
    deleteOldShops();
    assert.deepEqual(JSON.parse(fs.readFileSync("data/shopHistory/one.json", "utf-8")), {version: 1, days: {"2026-01-10": ["a"]}, nightMarkets: {}});
    assert.deepEqual(getShopHistory("two").days, {"2027-01-09": ["b"]});
    assert.deepEqual(fs.readdirSync("data/shopHistory"), ["one.json", `one.json.corrupt-${Date.parse("2026-12-01")}`, "two.json"]);
});

test("a shop seen while saving was off isn't added after turning it on", () => {
    fs.mkdirSync("data/shopCache", {recursive: true});
    fs.writeFileSync("data/shopCache/one.json", JSON.stringify({offers: {offers: ["a"], expires: at("2027-01-11T00:00:00Z")}}));
    skipShopHistory("one");
    addCachedShopsToHistory();
    assert.deepEqual(getShopHistory("one"), empty);

    saveToShopHistory("one", ["b"], at("2027-01-12T00:00:00Z"));
    skipShopHistory("one"); // what there was is kept
    assert.deepEqual(getShopHistory("one").days, {"2027-01-11": ["b"]});
});
