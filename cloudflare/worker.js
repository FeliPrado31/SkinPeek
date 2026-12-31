import {DurableObject} from "cloudflare:workers";

// Cloudflare stops a container that gets no requests, but the bot must always stay connected to Discord.
// So every minute the cron trigger renews the timeout, starts the bot if it isn't running, and checks its health.
const INACTIVITY_TIMEOUT = 60 * 60 * 1000;
const HEALTH_PORT = 8080;
const MAX_FAILED_CHECKS = 5; // one per minute

// Discord allows 1000 logins a day, and resets the bot's token after that. So if the bot keeps stopping, wait longer
// before each start: 1 minute, 2, 4... up to an hour. This is forgotten once the bot runs for a while.
const MINUTE = 60 * 1000;
const MAX_START_DELAY = 60 * MINUTE;
const STABLE_AFTER = 15 * MINUTE;

const SIZE = {vcpu: 0.25, memoryMib: 512, diskMb: 2000};
const REQUIRED = ["SKINPEEK_TOKEN", "SKINPEEK_OWNER_ID", "SKINPEEK_ENCRYPTION_KEY", "DATABASE_URL"];

/* state, kept in storage because this object can restart at any time: {
 *     started: whether the bot should be running already
 *     failedChecks: failed health checks in a row
 *     down: whether an alert was sent, and the bot hasn't recovered since
 *     starts: how many times the bot was started since it last ran for a while
 *     startedAt: when it was last started
 *     image: the version that was last started
 * }
 */
const initialState = {started: false, failedChecks: 0, down: false, starts: 0, startedAt: 0, image: null};

export class BotContainer extends DurableObject {
    constructor(ctx, env) {
        super(ctx, env);

        // the timeout is lost when this object restarts
        if(ctx.container.running) ctx.blockConcurrencyWhile(() => ctx.container.setInactivityTimeout(INACTIVITY_TIMEOUT));
    }

    async check() {
        const oldState = await this.ctx.storage.get("state") || initialState;
        const state = {...oldState};

        try {
            if(this.ctx.container.running) await this.checkRunning(state);
            else await this.start(state);
        } finally {
            if(JSON.stringify(state) !== JSON.stringify(oldState)) await this.ctx.storage.put("state", state);
        }
    }

    async start(state) {
        const missing = REQUIRED.filter(name => !this.env[name]);
        if(missing.length) return await this.alert(state, `The bot can't start, these secrets are missing: ${missing.join(", ")}`);

        if(state.started) {
            state.started = false;
            await this.alert(state, "The bot stopped unexpectedly, it will be started again. The reason should be in the logs.");
        }

        const image = this.ctx.container.images.bot;
        if(state.image !== image) state.starts = 0; // a new version may have fixed it

        const delay = state.starts ? Math.min(MINUTE * 2 ** (state.starts - 1), MAX_START_DELAY) : 0;
        const waitMs = state.startedAt + delay - Date.now();
        if(waitMs > 0) return console.warn(`The bot keeps stopping, waiting ${Math.ceil(waitMs / MINUTE)} more minutes before starting it`);

        // every SKINPEEK_ and DATABASE_ variable is for the bot, the others are only for this Worker
        const env = Object.fromEntries(Object.entries(this.env).filter(([name, value]) => typeof value === "string" && /^(SKINPEEK|DATABASE)_/.test(name)));
        env.SKINPEEK_HEALTH_PORT = String(HEALTH_PORT);

        console.log("Starting the bot...");
        this.ctx.container.start({image, instance: SIZE, enableInternet: true, env});
        await this.ctx.container.setInactivityTimeout(INACTIVITY_TIMEOUT);

        state.started = true;
        state.failedChecks = 0;
        state.starts++;
        state.startedAt = Date.now();
        state.image = image;
    }

    async checkRunning(state) {
        const container = this.ctx.container;
        await container.setInactivityTimeout(INACTIVITY_TIMEOUT);

        // the image is empty while the container is still starting
        const info = await container.inspect();
        if(info?.image && info.image !== container.images.bot) {
            console.log("New version found, stopping the old one...");
            state.started = false; // the next check starts the new version
            return container.signal(15);
        }

        if(await this.isHealthy()) {
            state.failedChecks = 0;
            if(Date.now() - state.startedAt >= STABLE_AFTER) state.starts = 0;
            if(state.down) {
                state.down = false;
                await this.notify("The bot is connected to Discord again.");
            }
            return;
        }

        state.failedChecks++;
        console.warn(`The bot is not connected to Discord (check ${state.failedChecks}/${MAX_FAILED_CHECKS})`);
        if(state.failedChecks >= MAX_FAILED_CHECKS) {
            await this.alert(state, `The bot has not been connected to Discord for ${MAX_FAILED_CHECKS} minutes, restarting it.`);
            state.started = false;
            // ask it to stop, so that it can save everything. if it's still there at the next check, it's frozen
            container.signal(state.failedChecks === MAX_FAILED_CHECKS ? 15 : 9);
        }
    }

    async isHealthy() {
        try {
            const response = await this.ctx.container.getTcpPort(HEALTH_PORT).fetch("http://bot/", {signal: AbortSignal.timeout(5000)});
            await response.body?.cancel();
            return response.ok;
        } catch {
            return false;
        }
    }

    // only sends the first alert until the bot recovers, but always logs it
    async alert(state, message) {
        console.error(message);
        if(state.down) return;

        state.down = true;
        await this.notify(message);
    }

    async notify(message) {
        if(!this.env.ALERT_WEBHOOK_URL) return;
        try {
            const response = await fetch(this.env.ALERT_WEBHOOK_URL, {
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

export default {
    async scheduled(controller, env) {
        // always the same name, so that there is only ever one copy of the bot
        await env.BOT.getByName("bot").check();
    }
}
