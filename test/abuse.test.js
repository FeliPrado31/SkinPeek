import {beforeEach, test} from "node:test";
import assert from "node:assert/strict";
import config from "../misc/config.js";
import {checkAbuse, interactionKind} from "../misc/abuse.js";

const SECOND = 1000, MINUTE = 60 * SECOND;
let user = 0, now = 1e12;
const check = (kind, id = String(user)) => checkAbuse(id, kind, now);
const times = (n, run) => Array.from({length: n}, run);

beforeEach(() => {
    user++;
    now += 60 * MINUTE;
    Object.assign(config, {actionsPerMinute: 20, commandsPerMinute: 5, loginsPer10Minutes: 3, totalLoginsPerMinute: 8, abuseTimeout: 10 * MINUTE, blockedUsers: ""});
});

test("commands are limited per user, and allowed again after the wait", () => {
    const start = now;
    for(const result of times(5, () => check("command"))) assert.equal(result, null);
    now += 20 * SECOND;
    const {reason, until} = check("command");
    assert.deepEqual({reason, until}, {reason: "speed", until: start + MINUTE});
    assert.equal(check("command", "someone else"), null);
    assert.equal(check("action"), null); // buttons have their own, higher limit

    now = until;
    assert.equal(check("command"), null);
});

test("logins are limited per user, and for the whole bot", () => {
    times(3, () => assert.equal(check("login"), null));
    now += 2 * MINUTE;
    assert.equal(check("login").reason, "logins");
    assert.equal(check("command"), null);

    times(8, (_, n) => assert.equal(check("login", `raider${n}`), null));
    times(20, () => assert.equal(check("login", "bystander").reason, "busy")); // never leads to a timeout
    assert.equal(check("command", "bystander"), null);
});

test("someone who doesn't stop is told once, then ignored for a while", () => {
    times(5, () => check("command"));
    const reasons = times(12, () => check("command").reason);
    assert.deepEqual(reasons, [...Array(9).fill("speed"), "timeout", "ignored", "ignored"]);
    assert.equal(check("autocomplete").reason, "ignored");

    now += 10 * MINUTE;
    assert.equal(check("command"), null);
});

test("blocked users are ignored, and a limit of 0 is off", () => {
    config.blockedUsers = "123, 456";
    assert.equal(check("command", "456").reason, "ignored");
    assert.equal(check("command", "45"), null);

    config.commandsPerMinute = config.actionsPerMinute = 0;
    times(100, () => assert.equal(check("command"), null));
});

test("every way of logging in counts as a login", () => {
    const command = (commandName, value) => ({commandName, isCommand: () => true, options: {get: () => value}});
    const component = (customId) => ({customId, isCommand: () => false, isAutocomplete: () => false});
    assert.deepEqual([command("login"), command("2fa"), command("cookies", {value: "ssid=a"}), component("cookies"), component("retry_auth/1")].map(interactionKind), Array(5).fill("login"));
    assert.deepEqual([command("cookies", null), command("shop"), component("account/shop/1/2")].map(interactionKind), Array(3).fill("command"));
    assert.equal(interactionKind(component("clpage/1/2")), "action");
});
