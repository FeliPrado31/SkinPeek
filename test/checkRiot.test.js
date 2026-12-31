import {test} from "node:test";
import assert from "node:assert/strict";
import {classify} from "../scripts/check-riot.js";

const response = (statusCode, body = "", headers = {}) => ({statusCode, body, headers});

test("tells a block apart from Riot refusing a request without an account", () => {
    assert.equal(classify(response(303)), "ok");
    assert.equal(classify(response(400, '{"httpStatus": 400, "errorCode": "BAD_CLAIMS"}')), "ok");
    assert.equal(classify(response(403, '{"errorCode": "FORBIDDEN"}')), "ok");

    assert.equal(classify(response(403, "<html>", {"x-frame-options": "SAMEORIGIN"})), "blocked");
    assert.equal(classify(response(403, "error code: 1020")), "blocked");
    assert.equal(classify(response(403, '{"cloudflare_error": true, "error_code": 1020}')), "blocked");

    assert.equal(classify(response(429, "{}")), "unclear");
    assert.equal(classify(response(502, "<html>")), "unclear");
});
