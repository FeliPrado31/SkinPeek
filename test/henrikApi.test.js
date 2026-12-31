import {mock, test} from "node:test";
import assert from "node:assert/strict";
import config from "../misc/config.js";
import {getMMRByPUUID} from "../valorant/henrikApi.js";

const respondWith = (body, status) => mock.method(globalThis, "fetch", async () => new Response(body, {status, headers: {"x-ratelimit-remaining": "29"}}));

test("sends the key and returns the data", async () => {
    config.HDevToken = "key";
    const fetch = respondWith('{"status": 200, "data": {"a": 1}}', 200);
    const {data, error, ratelimits} = await getMMRByPUUID("eu", "id");
    assert.deepEqual({data, error, remaining: ratelimits.remaining}, {data: {a: 1}, error: null, remaining: 29});
    assert.equal(fetch.mock.calls[0].arguments[0], "https://api.henrikdev.xyz/valorant/v2/by-puuid/mmr/eu/id");
    assert.equal(fetch.mock.calls[0].arguments[1].headers.Authorization, "key");
});

test("returns the API's errors, even if they aren't JSON", async () => {
    respondWith('{"errors": [{"message": "Not found"}]}', 404);
    assert.equal((await getMMRByPUUID("eu", "id")).error[0].message, "Not found");
    respondWith("<html>", 502);
    assert.equal((await getMMRByPUUID("eu", "id")).error[0].message, "HTTP 502");
});
