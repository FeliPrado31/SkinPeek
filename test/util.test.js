import test from "node:test";
import assert from "node:assert/strict";
import https from "node:https";
import {EventEmitter} from "node:events";
import {MessageFlags, PermissionsBitField} from "discord.js";
import "../discord/bot.js";
import config from "../misc/config.js";
import * as util from "../misc/util.js";

const mockRequest = t => {
    const req = Object.assign(new EventEmitter(), {write() {}, end() {}, destroy: t.mock.fn()});
    const response = new EventEmitter();
    t.mock.method(https, "request", (url, options, callback) => {
        callback(response);
        return req;
    });
    const timer = {unref: t.mock.fn()};
    t.mock.method(globalThis, "setTimeout", (callback, delay) => Object.assign(timer, {callback, delay}));
    t.mock.method(globalThis, "clearTimeout", handle => { if(handle === timer) timer.cleared = true; });
    return {req, response, timer};
}

test("fetch times out even after receiving data and only names the host", async t => {
    const {req, response, timer} = mockRequest(t);
    config.requestTimeout = 123;
    t.after(() => delete config.requestTimeout);
    const result = util.fetch("https://example.org:8443/private?token=secret");
    response.emit("data", Buffer.from("partial"));
    assert.equal(timer.delay, 123);
    assert.equal(timer.unref.mock.callCount(), 1);
    timer.callback();
    await assert.rejects(result, error => {
        assert.ok(error instanceof Error);
        assert.equal(error.code, "ETIMEDOUT");
        assert.match(error.message, /example\.org/);
        assert.doesNotMatch(error.message, /https|8443|private|secret/);
        return true;
    });
    assert.equal(req.destroy.mock.callCount(), 1);
    assert.ok(timer.cleared);
});

test("fetch clears the default deadline after success", async t => {
    const {response, timer} = mockRequest(t);
    const result = util.fetch("https://example.org");
    response.emit("end");
    await result;
    assert.equal(timer.delay, 20000);
    assert.ok(timer.cleared);
});

test("request and response errors settle once", async t => {
    const {req, response, timer} = mockRequest(t);
    const log = t.mock.method(console, "error", () => {});
    const result = util.fetch("https://example.org");
    const error = new Error("disconnected");
    response.emit("error", error);
    req.emit("error", error);
    await assert.rejects(result, error);
    assert.ok(log.mock.callCount() <= 1);
    assert.ok(timer.cleared);
});

const {Ephemeral, IsComponentsV2} = MessageFlags;
for(const [flags, expected] of [[Ephemeral | IsComponentsV2, IsComponentsV2], [[Ephemeral, IsComponentsV2], [IsComponentsV2]], [undefined, undefined]]) {
    test("answer edits once and preserves other flags for " + typeof flags, async () => {
        const interaction = {
            replied: false,
            deferReply: options => assert.equal(options.flags, Ephemeral),
            editReply: message => message.flags,
            followUp: message => message
        };
        await util.defer(interaction, true);
        assert.equal(interaction.deferred, true);
        const message = {flags};
        assert.deepEqual(await util.answer(interaction, message), expected);
        assert.equal(await util.answer(interaction, message), message);
        assert.equal(message.flags, flags);
    });
}

test("answer follows up for untracked or already answered interactions", async () => {
    const interaction = {deferReply() {}, followUp: message => message};
    assert.equal(await util.answer(interaction, "first"), "first");
    await util.defer(interaction);
    interaction.replied = true;
    assert.equal(await util.answer(interaction, "next"), "next");
});

test("alert buttons identify the account and retain a random fallback", () => {
    const args = ["123", "skin", "Remove"];
    const row = util.removeAlertActionRow(...args, "abcdefgh-more").toJSON();
    assert.equal(row.components[0].custom_id, "removealert/skin/123/abcdefgh");
    assert.match(util.removeAlertButton(...args).toJSON().custom_id, /^removealert\/skin\/123\/\d+$/);
    assert.ok(util.removeAlertButton("1".repeat(90), "skin", "Remove", "abcdefgh").toJSON().custom_id.length <= 100);
});

const {ViewChannel, EmbedLinks, SendMessages, SendMessagesInThreads} = PermissionsBitField.Flags;
const channel = permission => ({
    guild: {members: {me: {}}},
    permissionsFor: () => new PermissionsBitField([ViewChannel, EmbedLinks, permission])
});

test("obfuscated channels cannot receive messages", () => {
    const guildChannel = channel(SendMessages);
    assert.equal(util.canSendMessages(guildChannel), true);
    guildChannel.flags = {bitfield: 1 << 17};
    assert.equal(util.canSendMessages(guildChannel), false);
});

test("threads need their own send permission", () => {
    const isThread = () => true;
    assert.equal(util.canSendMessages({...channel(SendMessagesInThreads), isThread}), true);
    assert.equal(util.canSendMessages({...channel(SendMessages), isThread}), false);
});

test("DMs work and unresolved permissions fail closed", () => {
    assert.equal(util.canSendMessages({guild: null}), true);
    assert.equal(util.canSendMessages(null), false);
    assert.equal(util.canSendMessages({...channel(SendMessages), permissionsFor: () => null}), false);
    assert.equal(util.canSendMessages({...channel(SendMessages), permissionsFor() { throw new Error(); }}), false);
});

test("the ssid cookie can be pasted in any form", () => {
    for(const input of ["eyJ.a_b-c==", " 'eyJ.a_b-c==' ", "eyJ.a\n_b-c==\r\n", "“eyJ.a_b-c==”", "ssid=eyJ.a_b-c==", ' "ssid=eyJ.a_b-c==" ', "ssid = eyJ.a_b-c=="]) {
        assert.equal(util.parseCookieInput(input), "ssid=eyJ.a_b-c==");
    }
    assert.equal(util.parseCookieInput("a=1; ssid=good; b=2"), "a=1;ssid=good;b=2");
});
