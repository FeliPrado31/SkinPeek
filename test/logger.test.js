import {test, before, beforeEach, after} from "node:test";
import assert from "node:assert/strict";
import {inspect} from "node:util";
import {DiscordAPIError} from "discord.js";
import {setTimeout as wait} from "node:timers/promises";
import config from "../misc/config.js";

const errors = [];
const sent = [];
const channel = {};
const {log, error} = console;
let client, logger;

before(async () => {
    // Capture localError before the logger saves the original console methods.
    console.error = (...args) => errors.push(args);
    ({client} = await import("../discord/bot.js"));
    logger = await import("../misc/logger.js");
    config.logToChannel = "logs";
    client.channels.cache.set("logs", channel);
    await wait(0);
});

beforeEach(() => {
    errors.length = sent.length = 0;
    channel.send = message => {
        if(sent.length >= 10) throw new Error("Queue made no progress");
        sent.push(message);
    };
});

after(() => Object.assign(console, {log, error}));

test("interaction tokens are not logged", () => {
    const e = logger.hideTokens(Object.assign(new Error(), {url: "https://discord.com/api/v10/webhooks/123/secret-token/messages/@original"}));
    assert.equal(e.url, "https://discord.com/api/v10/webhooks/123/[hidden]/messages/@original");
    config.HDevToken = "henrik-secret";
    let invalid;
    try { new Headers({Authorization: "henrik-secret\nabc"}); } catch(e) { invalid = e; }
    assert.match(invalid.message, /henrik-secret/);
    assert.doesNotMatch(logger.hideTokens(invalid).stack + invalid.message, /henrik-secret/);
    assert.equal(logger.hideTokens("text"), "text");
    assert.equal(logger.hideTokens(null), null);
});

test("a message that Discord didn't accept is not logged", () => {
    const refused = new DiscordAPIError({code: 50278, message: "No mutual guilds"}, 50278, 403, "POST", "https://discord.com/api/v10/channels/1/messages", {json: {content: "private"}});
    const e = logger.hideTokens(new Error("outer", {cause: refused}));
    assert.doesNotMatch(inspect(e, {depth: 9}), /private/);
    assert.match(inspect(e), /50278[^]*No mutual guilds|No mutual guilds[^]*50278/);
});

test("a pending send prevents concurrent flushes without losing new entries", async () => {
    let release;
    channel.send = message => {
        sent.push(message);
        if(sent.length === 1) return new Promise(resolve => release = resolve);
    };
    logger.addMessagesToLog(["first"]);
    const pending = logger.sendConsoleOutput();
    logger.addMessagesToLog(["second"]);
    await logger.sendConsoleOutput();
    assert.equal(sent.length, 1);
    release();
    await pending;
    await logger.sendConsoleOutput();
    assert.equal(sent.length, 2);
    assert.match(sent[1].content, /second/);
});

test("send failures are logged locally and later sends still work", async () => {
    const failure = new Error("send failed");
    channel.send = async () => { throw failure; };
    logger.addMessagesToLog(["failed"]);
    await logger.sendConsoleOutput();
    assert.ok(errors.flat().includes(failure));
    channel.send = message => sent.push(message);
    logger.addMessagesToLog(["next"]);
    await logger.sendConsoleOutput();
    assert.equal(sent.length, 1);
});

test("console.error handles null and undefined", async () => {
    logger.loadLogger();
    console.error(null, undefined);
    await logger.sendConsoleOutput();
    assert.match(sent[0].content, /null undefined/);
});

test("unknown shard messages are reported locally", async () => {
    await client.skinPeekShardMessageReceived({type: "unexpected"});
    assert.match(errors.flat().join(" "), /unexpected/);
    await logger.sendConsoleOutput();
    assert.equal(sent.length, 0);
});

test("flush splits long entries and disables mentions", async () => {
    const entries = ["a".repeat(2000), "b".repeat(1998) + "\u{1F600}" + "c".repeat(2100), "@everyone"];
    logger.addMessagesToLog(entries);
    await logger.sendConsoleOutput();
    assert.equal(errors.length, 0);
    assert.equal(sent.map(m => m.content).join("").replaceAll("\n", ""), entries.join(""));
    for(const message of sent) {
        assert.ok(message.content.trim() && message.content.length <= 2000);
        assert.doesNotMatch(message.content, /[\uD800-\uDBFF]$/);
        assert.deepEqual(message.allowedMentions, {parse: []});
    }
    logger.addMessagesToLog(["", "   "]);
    const count = sent.length;
    await logger.sendConsoleOutput();
    assert.equal(sent.length, count);
});
