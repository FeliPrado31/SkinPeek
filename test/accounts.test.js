import {afterEach, beforeEach, test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {ChannelType, DiscordAPIError, DMChannel, Events} from "discord.js";
import {client} from "../discord/bot.js";
import {addAlert, alertExists, alertsForUser, checkAlerts, removeAlert, sendCredentialsExpired} from "../discord/alerts.js";
import config from "../misc/config.js";
import {s} from "../misc/languages.js";
import {tokenExpiry} from "../misc/util.js";
import {defaultSettings, getSetting, handleSettingDropdown} from "../misc/settings.js";
import {removeSavedPasswords, transferUserDataFromOldUsersJson} from "../valorant/auth.js";
import {deleteUser, deleteWholeUser, logoutUser, findTargetAccountIndex, readUserJson, saveUserJson, switchAccount} from "../valorant/accountSwitcher.js";

const root = process.cwd();
let folder;
const initialConfig = {...config};

beforeEach(() => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), "skinpeek-"));
    process.chdir(folder);
    fs.mkdirSync("data/shopCache", {recursive: true});
    saveUserJson("1", {currentAccount: 1, accounts: [{username: "Test", puuid: "abc"}]});
});

afterEach(() => {
    for(const key of Object.keys(config)) delete config[key];
    Object.assign(config, initialConfig);
    process.chdir(root);
    fs.rmSync(folder, {recursive: true, force: true});
});

test("account queries match names, PUUIDs or positive whole numbers", () => {
    for(const query of ["Test", "abc", "1"]) assert.equal(findTargetAccountIndex("1", query), 1);
    for(const query of ["-1", "0", "2abc", "1.5", "+1"]) assert.equal(findTargetAccountIndex("1", query), null);
});

for(const operation of [switchAccount, deleteUser]) {
    test(operation.name + " rejects invalid indexes without writing", t => {
        const write = t.mock.method(fs, "writeFileSync");
        for(const index of [2, -1, 0, 1.5, NaN]) assert.equal(operation("1", index), undefined);
        assert.equal(write.mock.callCount(), 0);
        assert.equal(readUserJson("1").accounts.length, 1);
    });
}

test("an old account without a list of alerts can have alerts", async () => {
    assert.equal(alertExists("1", "skin"), false);
    assert.deepEqual(alertsForUser("1", -1), []);
    assert.equal(removeAlert("1", "skin"), false);
    fs.writeFileSync("data/shopCache/abc.json", "{}"); // and a shop without offers
    assert.ok(addAlert("1", {uuid: "skin", channel_id: "c1"}));
    assert.ok(alertExists("1", "skin"));
});

test("deleting the last account removes both files", () => {
    fs.writeFileSync("data/shopCache/abc.json", "{}");
    assert.equal(deleteUser("1", 1), "Test");
    assert.equal(fs.existsSync("data/users/1.json"), false);
    assert.equal(fs.existsSync("data/shopCache/abc.json"), false);
});

test("deleting an account keeps the same one selected", () => {
    const accounts = ["a", "b", "c"].map(puuid => ({username: puuid, puuid}));
    for(const [current, deleted, expected] of [[2, 1, "b"], [3, 3, "b"], [1, 3, "a"], [2, 2, "c"]]) {
        saveUserJson("1", {currentAccount: current, accounts});
        deleteUser("1", deleted);
        const json = readUserJson("1");
        assert.equal(json.accounts[json.currentAccount - 1].username, expected);
    }
});

test("a damaged user file is kept aside instead of being replaced", t => {
    t.mock.method(console, "error", () => {});
    fs.writeFileSync("data/users/1.json", '{"accounts": [');
    assert.equal(readUserJson("1"), null);
    saveUserJson("1", {currentAccount: 1, accounts: []});
    const backup = fs.readdirSync("data/users").find(name => name.includes("corrupt"));
    assert.equal(fs.readFileSync("data/users/" + backup, "utf-8"), '{"accounts": [');
});

test("deleting everything also deletes the damaged copies, but not someone else's", t => {
    t.mock.method(console, "error", () => {});
    fs.writeFileSync("data/users/1.json", "{");
    fs.writeFileSync("data/users/11.json.corrupt-1", "{");
    assert.equal(readUserJson("1"), null);
    saveUserJson("1", {currentAccount: 1, accounts: [{puuid: "abc"}]});
    deleteUser("1", 1);
    assert.deepEqual(fs.readdirSync("data/users"), ["11.json.corrupt-1"]);
});

test("someone who uses /forget isn't transferred from users.json later", () => {
    const files = ["data/users.json", "data/users.json.old", "data/users.json.old-123"];
    for(const file of files) fs.writeFileSync(file, JSON.stringify({1: {puuid: "abc"}, 2: {puuid: "def"}}));
    fs.mkdirSync("data/users.imported-123");
    for(const id of [1, 2]) fs.writeFileSync(`data/users.imported-123/${id}.json`, "{}");
    deleteWholeUser("1");
    for(const file of files) assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf-8")), {2: {puuid: "def"}});
    assert.deepEqual(fs.readdirSync("data/users.imported-123"), ["2.json"]);
});

test("someone without an account can still delete their damaged copies", t => {
    t.mock.method(console, "error", () => {});
    fs.writeFileSync("data/users/1.json", "{");
    assert.equal(readUserJson("1"), null);
    deleteWholeUser("1");
    assert.deepEqual(fs.readdirSync("data/users"), []);
});

test("a user file that can't be replaced keeps what it had", t => {
    const before = fs.readFileSync("data/users/1.json", "utf-8");
    const rename = t.mock.method(fs, "renameSync", () => { throw Object.assign(new Error("in use"), {code: "EPERM"}); });
    assert.throws(() => saveUserJson("1", {currentAccount: 1, accounts: []}), /in use/);
    assert.equal(fs.readFileSync("data/users/1.json", "utf-8"), before);
    assert.deepEqual(fs.readdirSync("data/users"), ["1.json"]);

    // it's usually only for a moment
    let failures = 2;
    rename.mock.restore();
    const {renameSync} = fs;
    t.mock.method(fs, "renameSync", (...args) => {
        if(failures--) throw Object.assign(new Error("in use"), {code: "EPERM"});
        renameSync(...args);
    });
    saveUserJson("1", {currentAccount: 1, accounts: []});
    assert.deepEqual(readUserJson("1").accounts, []);
});

test("reading a setting doesn't rewrite the user", t => {
    saveUserJson("1", {currentAccount: 1, accounts: [{puuid: "abc"}], settings: {...defaultSettings}});
    const write = t.mock.method(fs, "writeFileSync");
    getSetting("1", "locale");
    assert.equal(write.mock.callCount(), 0);
});

const alert = {uuid: "skin", channel_id: "channel"};
const player = puuid => ({id: "1", puuid, username: "Test", auth: {cookies: {ssid: "test"}}, alerts: [alert]});

test("logout targets one account and skips it during scheduled checks", async t => {
    config.authFailureStrikes = 3;
    saveUserJson("1", {currentAccount: 1, accounts: [player("first"), player("second")]});
    logoutUser("1", 2);
    const {accounts} = readUserJson("1");
    assert.ok(accounts[0].auth);
    assert.equal(accounts[1].auth, null);
    assert.deepEqual(accounts[1].alerts, [alert]);
    logoutUser("1");
    const fetch = t.mock.method(client.channels, "fetch", async () => ({}));
    await checkAlerts();
    assert.equal(fetch.mock.callCount(), 0);
});

test("expired credentials are reported until the strike limit", async t => {
    config.authFailureStrikes = 2;
    saveUserJson("1", {currentAccount: 1, accounts: [player("first")]});
    saveUserJson("1", {currentAccount: 1, accounts: [{...player("first"), auth: null}]});
    const send = t.mock.fn(async () => {});
    t.mock.method(client.channels, "fetch", async () => ({send}));
    let now = Date.now();
    t.mock.method(Date, "now", () => now);
    for(const expected of [1, 2, 2]) {
        await checkAlerts();
        await checkAlerts(); // only once per day
        assert.equal(send.mock.callCount(), expected);
        now += 24 * 60 * 60 * 1000;
    }
});

test("remove buttons follow the account and old buttons use the current one", () => {
    saveUserJson("1", {currentAccount: 1, accounts: [player("first"), player("abcdefgh-123")]});
    assert.ok(removeAlert("1", "skin", "abcdefgh"));
    assert.deepEqual(readUserJson("1").accounts.map(a => a.alerts), [[alert], []]);
    assert.ok(removeAlert("1", "skin", "12345"));
    assert.deepEqual(readUserJson("1").accounts[0].alerts, []);
});

const refuse = async () => { throw new DiscordAPIError({code: 50007, message: "Cannot send messages to this user"}, 50007, 403, "POST", "", {}); };

test("messages go to a DM when the channel is blocked", async t => {
    const request = t.mock.fn();
    const channel = {id: "channel", flags: 1 << 17, guild: {members: {fetch: request}}, send: request};
    t.mock.method(client.channels, "fetch", async () => channel);
    t.mock.method(console, "error", () => {});
    const dm = t.mock.fn();
    t.mock.method(client.users, "fetch", async () => ({send: dm}));
    saveUserJson("1", {currentAccount: 1, accounts: [player("first")]});
    await sendCredentialsExpired("1", alert);
    assert.equal(request.mock.callCount(), 0);
    assert.equal(dm.mock.callCount(), 1);
});

test("a failed credentials notice does not stop the next destination", async t => {
    const account = {...player("first"), auth: null};
    account.alerts.push({...alert, channel_id: "other", uuid: "other"});
    saveUserJson("1", {currentAccount: 1, accounts: [account]});
    config.authFailureStrikes = 3;
    const sent = [];
    t.mock.method(console, "error", () => {});
    t.mock.method(client.channels, "fetch", async id => ({
        send: async message => {
            if(id === "channel") throw new Error("failed");
            sent.push(message.allowedMentions);
        }
    }));
    t.mock.method(client.users, "fetch", async () => ({send: refuse}));
    await checkAlerts();
    assert.deepEqual(sent, [{users: ["1"]}]);
});

test("missing channels forward expired credentials to other shards", async t => {
    const previous = client.shard;
    const broadcastEval = t.mock.fn();
    client.shard = {ids: [0], broadcastEval};
    t.after(() => { client.shard = previous; });
    // The shard receiver is registered on the next timer tick.
    await new Promise(resolve => setTimeout(resolve, 0));
    await client.skinPeekShardMessageReceived({type: "shardsReady"});
    t.mock.method(client.channels, "fetch", async () => null);
    await sendCredentialsExpired("1", alert);
    assert.equal(broadcastEval.mock.calls[0].arguments[1].context.message.type, "credentialsExpired");
});

test("saved passwords are removed, and the rest of the session is kept", () => {
    const old = {...player("first"), auth: {rso: "token", login: "name", password: "c2VjcmV0"}};
    saveUserJson("1", {currentAccount: 1, accounts: [old, {...player("second"), auth: null}]});
    saveUserJson("0", {}); // a damaged file must not stop the bot from starting
    removeSavedPasswords();
    assert.deepEqual(readUserJson("1").accounts.map(a => a.auth), [{rso: "token"}, null]);
});

test("maintenance autocomplete stays empty and failed replies are logged", async t => {
    config.maintenanceMode = true;
    config.status = "x".repeat(101);
    const listener = client.listeners(Events.InteractionCreate)[0];
    const log = t.mock.method(console, "error", () => {});
    const respond = t.mock.fn(async () => { throw new Error("expired"); });
    await listener({user: {id: "1"}, isCommand: () => false, isAutocomplete: () => true, respond});
    assert.deepEqual(respond.mock.calls[0].arguments, [[]]);
    assert.equal(log.mock.callCount(), 1);
});

test("admin secrets are neither logged nor echoed", async t => {
    const log = t.mock.method(console, "log", () => {});
    const listener = client.listeners(Events.MessageCreate)[0];
    const previous = client.user;
    client.user = {id: "bot"};
    t.after(() => { client.user = previous; });
    config.ownerId = "1";
    for(const key of ["token", "githubToken", "HDevToken"]) {
        const reply = t.mock.fn();
        await listener({author: {id: "1", tag: "tester"}, content: `!config ${key} secret-value`, reply});
        assert.match(reply.mock.calls[0].arguments[0], /SKINPEEK_/);
        assert.doesNotMatch(reply.mock.calls[0].arguments[0], /secret-value/);
    }
    assert.ok(log.mock.calls.every(call => call.arguments[0].endsWith("command !config")));
});

test("client errors are logged and a standalone disconnect exits", async t => {
    const log = t.mock.method(console, "error", () => {});
    const exit = t.mock.method(process, "exit", () => {});
    client.emit(Events.Error, new Error("client"));
    client.emit(Events.ShardError, new Error("shard"), 0);
    client.emit(Events.ShardDisconnect, {code: 4014}, 0);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(log.mock.callCount(), 3);
    assert.match(log.mock.calls[2].arguments[0], /4014/);
    assert.deepEqual(exit.mock.calls[0].arguments, [1]);
});

test("a user that can't be read doesn't stop saved passwords from being removed", t => {
    saveUserJson("0", {});
    saveUserJson("1", {currentAccount: 1, accounts: [{...player("first"), auth: {rso: "token", login: "name", password: "c2VjcmV0"}}]});
    const error = t.mock.method(console, "error", () => {});
    const read = fs.readFileSync;
    t.mock.method(fs, "readFileSync", (file, ...options) => {
        if(String(file).endsWith("/0.json")) throw Object.assign(new Error("no access"), {code: "EACCES"});
        return read(file, ...options);
    });
    removeSavedPasswords();
    assert.deepEqual(readUserJson("1").accounts[0].auth, {rso: "token"});
    assert.equal(error.mock.callCount(), 1);
});

test("users.json is transferred without replacing users who were already transferred", async t => {
    t.mock.method(console, "log", () => {});
    fs.writeFileSync("data/users.json", JSON.stringify({1: {puuid: "abc", username: "Old"}, 2: {puuid: "def", username: "New"}}));
    await transferUserDataFromOldUsersJson();
    assert.equal(readUserJson("1").accounts[0].username, "Test");
    assert.equal(readUserJson("2").accounts[0].username, "New");
    assert.ok(fs.existsSync("data/users.json.old"));
    assert.equal(fs.existsSync("data/users.json"), false);
});

test("tokens are decoded even if they have the special characters of base64url", () => {
    const payload = Buffer.from(JSON.stringify({sub: "???>>>~~~ñ", exp: 5})).toString("base64url");
    assert.match(payload, /[-_]/);
    assert.equal(tokenExpiry(`h.${payload}.s`), 5000);
});

test("the daily shop can't be turned on in a channel where the bot can't write", async t => {
    const interaction = {
        user: {id: "1"}, channelId: "c1", values: ["dailyShop/true"], message: {},
        channel: {guild: {members: {}}, permissionsFor: () => ({has: () => false})},
        reply: t.mock.fn(), update: t.mock.fn()
    };
    await handleSettingDropdown(interaction);
    assert.equal(interaction.reply.mock.calls[0].arguments[0].embeds[0].description, s(interaction).error.ALERT_NO_PERMS);
    assert.equal(getSetting("1", "dailyShop"), false);

    interaction.channel.permissionsFor = () => ({has: () => true});
    await handleSettingDropdown(interaction);
    assert.equal(interaction.update.mock.callCount(), 1);
    assert.equal(getSetting("1", "dailyShop"), "c1");

    // direct messages have no permissions, and may not be in the cache
    const dm = new DMChannel(client, {id: "dm", type: ChannelType.DM});
    t.mock.method(client.channels, "fetch", async () => dm);
    for(const channel of [dm, null]) {
        await handleSettingDropdown({...interaction, channel, channelId: "dm"});
        assert.equal(getSetting("1", "dailyShop"), "dm");
        await handleSettingDropdown({...interaction, values: ["dailyShop/false"]});
    }
});
