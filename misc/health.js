import {createServer} from "http";
import {Status} from "discord.js";
import {client} from "../discord/bot.js";

// client.isReady() stays true while a shard is reconnecting
const isConnected = () => client.isReady() && client.ws.shards.size > 0 && client.ws.shards.every(shard => shard.status === Status.Ready);

// lets supervisor.js check whether the bot is really connected to Discord, and not just running
export const startHealthServer = () => {
    const port = process.env.SKINPEEK_HEALTH_PORT;
    if(!port) return;

    const server = createServer((req, res) => {
        const connected = isConnected();
        res.writeHead(connected ? 200 : 503).end(connected ? "connected" : "not connected");
    });
    server.on("error", e => console.error("The health check server failed:", e.message));
    return server.listen(parseInt(port), "127.0.0.1");
}
