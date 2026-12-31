import {EventEmitter} from "node:events";
import {beforeEach, mock, test} from "node:test";
import assert from "node:assert/strict";
import {Supervisor} from "../supervisor.js";

const MINUTE = 60 * 1000;
process.env.SKINPEEK_ALERT_WEBHOOK_URL = "https://example.com/webhook";
process.env.SKINPEEK_HEARTBEAT_URL = "https://example.com/heartbeat";

let supervisor, starts, signals, alerts, heartbeats, healthy, frozen;

const stopBot = (code = 1) => supervisor.bot?.emit("exit", code, null);

beforeEach(() => {
    mock.timers.reset();
    mock.timers.enable({apis: ["Date"], now: 1e12});
    for(const method of ["log", "warn", "error"]) mock.method(console, method, () => {});

    starts = heartbeats = 0;
    signals = [];
    alerts = [];
    healthy = true;
    frozen = false;
    mock.method(globalThis, "fetch", async (url, {body}) => {
        if(url.endsWith("webhook")) alerts.push(JSON.parse(body).content);
        else if(url.endsWith("heartbeat")) heartbeats++;
        else return new Response("", {status: healthy ? 200 : 503});
        return new Response();
    });

    supervisor = new Supervisor(() => {
        starts++;
        const bot = new EventEmitter();
        bot.kill = signal => {
            signals.push(signal);
            if(!frozen || signal === "SIGKILL") bot.emit("exit", signal === "SIGKILL" ? null : 0, signal === "SIGKILL" ? signal : null);
        };
        return bot;
    });
});

const minutes = async (n, beforeCheck = () => {}) => {
    for(let i = 0; i < n; i++) {
        beforeCheck();
        await supervisor.check();
        mock.timers.tick(MINUTE);
    }
}

test("starts the bot once, and sends heartbeats while it's connected", async () => {
    await minutes(10);
    assert.equal(starts, 1);
    assert.equal(heartbeats, 9);
    healthy = false;
    await minutes(2);
    assert.equal(heartbeats, 9);
    assert.deepEqual(alerts, []);
});

test("one crash is fixed in a minute, with one alert and one recovery message", async () => {
    await minutes(60);
    stopBot();
    await minutes(2);
    assert.equal(starts, 2);
    assert.equal(alerts.length, 2);
    assert.match(alerts[0], /stopped \(exit code 1\)/);
    assert.match(alerts[1], /connected to Discord again/);
});

test("a bot that always crashes logs in far less than 1000 times a day", async () => {
    await minutes(24 * 60, stopBot);
    assert.ok(starts > 20 && starts < 40, `${starts} starts`);
    assert.equal(alerts.length, 1);
});

test("running for a while resets the delay", async () => {
    await minutes(100, stopBot);
    await minutes(80);
    const before = starts;
    stopBot();
    await minutes(1);
    assert.equal(starts, before + 1);
});

test("restarts a bot that lost Discord", async () => {
    await minutes(20);
    healthy = false;
    await minutes(5);
    assert.deepEqual(signals, ["SIGTERM"]);
    healthy = true;
    await minutes(2);
    assert.equal(starts, 2);
    assert.equal(alerts.length, 2);
});

test("kills a frozen bot", async () => {
    await minutes(20);
    healthy = false;
    frozen = true;
    await minutes(6);
    assert.deepEqual(signals, ["SIGTERM", "SIGKILL"]);
    assert.equal(alerts.length, 1);
});

test("stopping on purpose waits for the bot, without an alert", async () => {
    await minutes(2);
    assert.equal(await supervisor.stop(), 0);
    assert.deepEqual(signals, ["SIGTERM"]);
    assert.deepEqual(alerts, []);
});
