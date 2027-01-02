import fs from "fs";
import {loadConfig} from "./misc/config.js";
import {client, startBot} from "./discord/bot.js";
import {flushUserStore, initUserStore} from "./misc/userStore.js";
import {startHealthServer} from "./misc/health.js";
import {loadLogger} from "./misc/logger.js";
import {addCachedShopsToHistory, deleteOldShops} from "./misc/shopHistory.js";
import {removeSavedPasswords, transferUserDataFromOldUsersJson} from "./valorant/auth.js";

/* TODO list:
 * (done) Balance
 * (done) Auto fetch skins on startup
 * (done) Skin notifier/reminder
 * (done) Auto check for new valorant version every 15 minutes
 * (done) See current bundles
 * Inspect weapon skin (all 4 levels + videos + radianite upgrade price)
 * Option to send shop automatically every day
 * More options in config.json
 * Simple analytics to see how many servers the bot is in
 * Admin commands (delete user, see/edit everyone's alerts, etc.)
 */

const config = loadConfig();
if(config) {
    loadLogger();
    fs.mkdirSync("data/shopCache", {recursive: true}); // used even if the users are in a database

    try {
        await initUserStore();
    } catch(e) {
        console.error("Could not load the users!", e.message);
        process.exit(1);
    }

    startHealthServer();

    for(const signal of ["SIGINT", "SIGTERM"]) process.once(signal, async () => {
        console.log(`Received ${signal}, stopping...`);
        client.removeAllListeners("shardDisconnect"); // it exits right away, because it expects a lost connection
        await client.destroy().catch(() => {});
        const saved = await flushUserStore();
        process.exit(saved ? 0 : 1);
    });

    await transferUserDataFromOldUsersJson();
    removeSavedPasswords();
    addCachedShopsToHistory();
    deleteOldShops();
    startBot();
}
