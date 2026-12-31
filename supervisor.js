import {spawn} from "node:child_process";
import {fileURLToPath, pathToFileURL} from "node:url";

/* Keeps the bot running on a server: starts it, checks every minute that it is connected to Discord, and starts it again
 * if it stopped or lost the connection. This is what the Docker image runs. It is a separate process, so it still works
 * when the bot crashes or freezes.
 *
 * Optional environment variables:
 *  - SKINPEEK_ALERT_WEBHOOK_URL: a Discord webhook that gets a message when the bot stops, and when it is back
 *  - SKINPEEK_HEARTBEAT_URL: requested every minute while the bot is connected. If a monitoring service stops getting it,
 *    the whole server may be down, which nothing on the server itself can report
 */

const MINUTE = 60 * 1000;
const MAX_FAILED_CHECKS = 5; // one per minute
const STOP_TIMEOUT = 25 * 1000; // docker waits 30 seconds, see stop_grace_period

// Discord allows 1000 logins a day, and resets the bot's token after that. So if the bot keeps stopping, wait longer
// before each start: 1 minute, 2, 4... up to an hour. This is forgotten once the bot runs for a while.
const MAX_START_DELAY = 60 * MINUTE;
const STABLE_AFTER = 15 * MINUTE;

const healthPort = process.env.SKINPEEK_HEALTH_PORT || "8080";

const spawnBot = () => spawn(process.execPath, [fileURLToPath(new URL("SkinPeek.js", import.meta.url))], {stdio: "inherit", env: {...process.env, SKINPEEK_HEALTH_PORT: healthPort}});

const request = (url, options) => fetch(url, {signal: AbortSignal.timeout(10_000), ...options});

export class Supervisor {
    bot = null; // the process, or null if it isn't running
    failedChecks = 0; // in a row
    down = false; // whether an alert was sent, and the bot hasn't recovered since
    starts = 0; // since the bot last ran for a while
    startedAt = 0;

    constructor(startBot = spawnBot) {
        this.startBot = startBot;
    }

    // called every minute
    async check() {
        if(!this.bot) return this.start();

        if(await this.isHealthy()) {
            this.failedChecks = 0;
            if(Date.now() - this.startedAt >= STABLE_AFTER) this.starts = 0;
            if(this.down) {
                this.down = false;
                await this.notify("The bot is connected to Discord again.");
            }
            await this.sendHeartbeat();
            return;
        }

        if(!this.bot) return; // it stopped while checking

        this.failedChecks++;
        console.warn(`The bot is not connected to Discord (check ${this.failedChecks}/${MAX_FAILED_CHECKS})`);
        if(this.failedChecks >= MAX_FAILED_CHECKS) {
            // ask it to stop, so that it can save everything. if it's still there at the next check, it's frozen
            this.bot.kill(this.failedChecks === MAX_FAILED_CHECKS ? "SIGTERM" : "SIGKILL");
            await this.alert(`The bot has not been connected to Discord for ${MAX_FAILED_CHECKS} minutes, restarting it.`);
        }
    }

    start() {
        const delay = this.starts ? Math.min(MINUTE * 2 ** (this.starts - 1), MAX_START_DELAY) : 0;
        const waitMs = this.startedAt + delay - Date.now();
        if(waitMs > 0) return console.warn(`The bot keeps stopping, waiting ${Math.ceil(waitMs / MINUTE)} more minutes before starting it`);

        console.log("Starting the bot...");
        this.failedChecks = 0;
        this.starts++;
        this.startedAt = Date.now();

        const bot = this.bot = this.startBot();
        const onStop = (reason) => {
            if(this.bot !== bot) return;
            this.bot = null;
            if(!this.stopping) this.alert(`The bot stopped (${reason}), it will be started again. The reason should be in the logs.`);
        }
        bot.once("exit", (code, signal) => onStop(signal || `exit code ${code}`));
        bot.once("error", e => onStop(e.message));
    }

    // returns the exit code
    async stop() {
        this.stopping = true;
        const bot = this.bot;
        if(!bot) return 0;

        const exited = new Promise(resolve => bot.once("exit", code => resolve(code ?? 1)));
        const timeout = setTimeout(() => bot.kill("SIGKILL"), STOP_TIMEOUT);
        bot.kill("SIGTERM");
        const code = await exited;
        clearTimeout(timeout);
        return code;
    }

    async isHealthy() {
        try {
            return (await request(`http://127.0.0.1:${healthPort}`)).ok;
        } catch {
            return false;
        }
    }

    async sendHeartbeat() {
        if(!process.env.SKINPEEK_HEARTBEAT_URL) return;
        try {
            await request(process.env.SKINPEEK_HEARTBEAT_URL);
        } catch(e) {
            console.error("Could not send the heartbeat:", e.message);
        }
    }

    // only sends the first alert until the bot recovers, but always logs it
    async alert(message) {
        console.error(message);
        if(this.down) return;

        this.down = true;
        await this.notify(message);
    }

    async notify(message) {
        if(!process.env.SKINPEEK_ALERT_WEBHOOK_URL) return;
        try {
            const response = await request(process.env.SKINPEEK_ALERT_WEBHOOK_URL, {
                method: "POST",
                headers: {"Content-Type": "application/json"},
                body: JSON.stringify({content: message, allowed_mentions: {parse: []}})
            });
            if(!response.ok) console.error(`Could not send the alert, Discord answered ${response.status}`);
        } catch(e) {
            console.error("Could not send the alert:", e.message);
        }
    }
}

if(process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const supervisor = new Supervisor();
    for(const signal of ["SIGINT", "SIGTERM"]) process.once(signal, async () => process.exit(await supervisor.stop()));

    supervisor.start();
    setInterval(() => supervisor.check(), MINUTE);
}
