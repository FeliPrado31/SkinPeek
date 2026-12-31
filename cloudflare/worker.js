import {DurableObject} from "cloudflare:workers";

// Cloudflare stops a container that gets no requests, but the bot must always stay connected to Discord.
// So every minute the cron trigger renews the timeout, and starts the bot if it isn't running.
const INACTIVITY_TIMEOUT = 60 * 60 * 1000;

const SIZE = {vcpu: 0.25, memoryMib: 512, diskMb: 2000};
const REQUIRED = ["SKINPEEK_TOKEN", "SKINPEEK_OWNER_ID", "SKINPEEK_ENCRYPTION_KEY", "DATABASE_URL"];
const OPTIONAL = ["DATABASE_CA_CERT"];

export class BotContainer extends DurableObject {
    constructor(ctx, env) {
        super(ctx, env);

        // the timeout is lost when this object restarts
        if(ctx.container.running) ctx.blockConcurrencyWhile(() => ctx.container.setInactivityTimeout(INACTIVITY_TIMEOUT));
    }

    async keepRunning() {
        const container = this.ctx.container;

        if(container.running) {
            // a new version was deployed: stop the old one, and the next run will start the new one.
            // the image is empty while the container is still starting
            const info = await container.inspect();
            if(info?.image && info.image !== container.images.bot) {
                console.log("New version found, stopping the old one...");
                container.signal(15);
                return;
            }
        } else {
            const missing = REQUIRED.filter(name => !this.env[name]);
            if(missing.length) return console.error(`Can't start the bot, these secrets are missing: ${missing.join(", ")}`);

            const env = {};
            for(const name of [...REQUIRED, ...OPTIONAL]) if(this.env[name]) env[name] = this.env[name];

            console.log("Starting the bot...");
            container.start({image: container.images.bot, instance: SIZE, enableInternet: true, env});
        }

        await container.setInactivityTimeout(INACTIVITY_TIMEOUT);
    }
}

export default {
    async scheduled(controller, env) {
        // always the same name, so that there is only ever one copy of the bot
        await env.BOT.getByName("bot").keepRunning();
    }
}
