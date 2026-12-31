import {DurableObject} from "cloudflare:workers";

// Cloudflare stops a container that gets no requests, but the bot must always stay connected to Discord.
// So every minute the cron trigger renews the timeout, starts the bot if it isn't running, and checks its health.
const INACTIVITY_TIMEOUT = 60 * 60 * 1000;
const HEALTH_PORT = 8080;
const MAX_FAILED_CHECKS = 5; // one per minute

const SIZE = {vcpu: 0.25, memoryMib: 512, diskMb: 2000};
const REQUIRED = ["SKINPEEK_TOKEN", "SKINPEEK_OWNER_ID", "SKINPEEK_ENCRYPTION_KEY", "DATABASE_URL"];
const OPTIONAL = ["DATABASE_CA_CERT"];

/* state, kept in storage because this object can restart at any time: {
 *     started: whether the bot should be running already
 *     failedChecks: failed health checks in a row
 *     down: whether an alert was sent, and the bot hasn't recovered since
 * }
 */
const initialState = {started: false, failedChecks: 0, down: false};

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

        if(state.started) await this.alert(state, "The bot stopped unexpectedly, starting it again. The reason should be in the logs.");

        const env = {SKINPEEK_HEALTH_PORT: String(HEALTH_PORT)};
        for(const name of [...REQUIRED, ...OPTIONAL]) if(this.env[name]) env[name] = this.env[name];

        console.log("Starting the bot...");
        this.ctx.container.start({image: this.ctx.container.images.bot, instance: SIZE, enableInternet: true, env});
        await this.ctx.container.setInactivityTimeout(INACTIVITY_TIMEOUT);

        state.started = true;
        state.failedChecks = 0;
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
            container.signal(15);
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
