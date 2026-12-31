// Runs the Cloudflare Worker against a fake container
import {registerHooks} from "node:module";
import {beforeEach, mock, test} from "node:test";
import assert from "node:assert/strict";

registerHooks({
    resolve: (specifier, context, next) => specifier === "cloudflare:workers"
        ? {url: "data:text/javascript,export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }", shortCircuit: true}
        : next(specifier, context)
});
const {BotContainer} = await import("../cloudflare/worker.js");

const MINUTE = 60 * 1000;
let bot, container, state, alerts, healthy;

beforeEach(() => {
    mock.timers.reset();
    mock.timers.enable({apis: ["Date"], now: 1e12});
    for(const method of ["log", "warn", "error"]) mock.method(console, method, () => {});
    alerts = [];
    mock.method(globalThis, "fetch", async (url, {body}) => {
        alerts.push(JSON.parse(body).content);
        return new Response();
    });

    healthy = true;
    state = undefined;
    container = {
        running: false, images: {bot: "v1"}, starts: [], signals: [],
        start(options) { this.running = true; this.image = options.image; this.starts.push(options); },
        signal(signal) { this.signals.push(signal); },
        setInactivityTimeout: async () => {},
        inspect: async () => ({image: container.image}),
        getTcpPort: () => ({fetch: async () => new Response("", {status: healthy ? 200 : 503})})
    };
    const storage = {get: async () => structuredClone(state), put: async (key, value) => { state = structuredClone(value); }};
    bot = new BotContainer({container, storage}, {
        SKINPEEK_TOKEN: "t", SKINPEEK_OWNER_ID: "1", SKINPEEK_ENCRYPTION_KEY: "k", DATABASE_URL: "d", ALERT_WEBHOOK_URL: "https://example.com"
    });
});

// what the cron trigger does every minute
const minutes = async (n, beforeCheck = () => {}) => {
    for(let i = 0; i < n; i++) {
        beforeCheck();
        await bot.check();
        mock.timers.tick(MINUTE);
    }
}

test("starts the bot once, without giving it the webhook", async () => {
    await minutes(10);
    assert.equal(container.starts.length, 1);
    assert.equal(container.starts[0].env.SKINPEEK_TOKEN, "t");
    assert.ok(!("ALERT_WEBHOOK_URL" in container.starts[0].env));
    assert.deepEqual(alerts, []);
});

test("doesn't start without the secrets", async () => {
    delete bot.env.DATABASE_URL;
    await minutes(3);
    assert.equal(container.starts.length, 0);
    assert.equal(alerts.length, 1);
    assert.match(alerts[0], /DATABASE_URL/);
});

test("one crash is fixed in a minute, with one alert and one recovery message", async () => {
    await minutes(60);
    container.running = false;
    await minutes(2);
    assert.equal(container.starts.length, 2);
    assert.equal(alerts.length, 2);
    assert.match(alerts[0], /stopped unexpectedly/);
    assert.match(alerts[1], /connected to Discord again/);
});

test("a bot that always crashes logs in far less than 1000 times a day", async () => {
    await minutes(24 * 60, () => container.running = false);
    assert.ok(container.starts.length > 20 && container.starts.length < 40, `${container.starts.length} starts`);
    assert.equal(alerts.length, 1);

    // a new version doesn't have to wait
    container.images.bot = "v2";
    await minutes(1);
    assert.equal(container.starts.at(-1).image, "v2");
});

test("running for a while resets the delay", async () => {
    await minutes(100, () => container.running = false);
    await minutes(80);
    const starts = container.starts.length;
    container.running = false;
    await minutes(1);
    assert.equal(container.starts.length, starts + 1);
});

test("restarts a bot that lost Discord, and kills it if it's frozen", async () => {
    await minutes(20);
    healthy = false;
    await minutes(5);
    assert.deepEqual(container.signals, [15]);
    await minutes(1);
    assert.deepEqual(container.signals, [15, 9]);
    assert.equal(alerts.length, 1);

    container.running = false;
    healthy = true;
    await minutes(2);
    assert.equal(container.starts.length, 2);
    assert.equal(alerts.length, 2);
});

test("replaces an old version without an alert", async () => {
    await minutes(20);
    container.images.bot = "v2";
    await minutes(1);
    assert.deepEqual(container.signals, [15]);
    container.running = false;
    await minutes(1);
    assert.equal(container.starts.at(-1).image, "v2");
    assert.deepEqual(alerts, []);
});
