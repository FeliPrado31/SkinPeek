import {createServer} from "http";
import {client} from "../discord/bot.js";

// lets supervisor.js check whether the bot is really connected to Discord, and not just running
export const startHealthServer = () => {
    const port = process.env.SKINPEEK_HEALTH_PORT;
    if(!port) return;

    const server = createServer((req, res) => {
        const connected = client.isReady();
        res.writeHead(connected ? 200 : 503).end(connected ? "connected" : "not connected");
    });
    server.on("error", e => console.error("The health check server failed:", e.message));
    return server.listen(parseInt(port), "127.0.0.1");
}
