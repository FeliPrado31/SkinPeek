import {mock, test} from "node:test";
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {once} from "node:events";
import {Status} from "discord.js";
import {client} from "../discord/bot.js";
import {startHealthServer} from "../misc/health.js";

const freePort = async () => {
    const server = createServer().listen(0, "127.0.0.1");
    await once(server, "listening");
    return server;
}

test("the health check says whether the bot is connected, and survives a port in use", async (t) => {
    const other = await freePort();
    process.env.SKINPEEK_HEALTH_PORT = other.address().port;
    const errors = mock.method(console, "error", () => {});
    startHealthServer();
    while(!errors.mock.callCount()) await new Promise(resolve => setTimeout(resolve, 10));
    assert.match(errors.mock.calls[0].arguments.join(" "), /EADDRINUSE/);

    other.close();
    await once(other, "close");
    const server = startHealthServer();
    t.after(() => server.closeAllConnections() || server.close());
    await once(server, "listening");
    const status = async () => (await fetch(`http://127.0.0.1:${process.env.SKINPEEK_HEALTH_PORT}`)).status;
    assert.equal(await status(), 503);
    mock.method(client, "isReady", () => true);
    assert.equal(await status(), 503); // no shards

    // discord.js still says that the client is ready while it reconnects
    client.ws.shards.set(0, {status: Status.Ready});
    t.after(() => client.ws.shards.clear());
    assert.equal(await status(), 200);
    client.ws.shards.set(0, {status: Status.Resuming});
    assert.equal(await status(), 503);
});
