import fs from "fs";
import {writeFileAtomic} from "./files.js";

export let config = {};
export default config;

/* Every setting can come from an environment variable, or from a .env file in the bot's folder. They are named after the
 * setting, e.g. SKINPEEK_LOG_TO_CHANNEL for logToChannel. The defaults are at the bottom of loadConfig().
 * config.json is optional: it holds what admins change with !config, and still works for bots that were set up with it.
 * If a setting is in both places, the environment is used, and it is removed from config.json.
 */
const configPath = process.env.SKINPEEK_CONFIG || "config.json";
const otherVariables = ["SKINPEEK_CONFIG", "SKINPEEK_HEALTH_PORT", "SKINPEEK_DATABASE_URL", "SKINPEEK_DATABASE_CA_CERT", "SKINPEEK_ENCRYPTION_KEY",
    "SKINPEEK_ALERT_WEBHOOK_URL", "SKINPEEK_HEARTBEAT_URL"];

// these can't be read or changed from Discord
export const secretSettings = ["token", "HDevToken", "githubToken"];

export const envName = (setting) => {
    if(setting === "HDevToken") return "SKINPEEK_HENRIKDEV_KEY";
    return "SKINPEEK_" + setting.replace(/(?<!^)[A-Z]/g, letter => "_" + letter).toUpperCase();
}

// an empty variable is the same as no variable
export const isFromEnv = (setting) => Boolean(process.env[envName(setting)]);

const defaults = {};
export {defaults as defaultConfig};
let savedSettings = []; // the settings that are in config.json

const loadEnvFile = () => {
    try {
        process.loadEnvFile(".env"); // doesn't replace variables that are already set
    } catch(e) {
        if(e.code !== "ENOENT") console.error("Could not read the .env file!", e.message);
    }
}

export const loadConfig = (filename=configPath) => {
    loadEnvFile();

    let loadedConfig = {};
    try {
        loadedConfig = JSON.parse(fs.readFileSync(filename, "utf-8"));
    } catch(e) {
        if(e.code !== "ENOENT") return console.error(`Could not read ${filename}! Is it corrupt?`, e.code || `It's not valid JSON ${e.message.match(/at position \d+( \(line \d+ column \d+\))?$/)?.[0] || ""}`); // the rest of the message could show the token
    }

    if(!isFromEnv("token") && (!loadedConfig.token || loadedConfig.token === "token goes here"))
        return console.error("There is no bot token! Copy .env.example to .env, and put your token in SKINPEEK_TOKEN.");

    savedSettings = Object.keys(loadedConfig);

    // backwards compatibility
    loadedConfig.fetchSkinPrices ??= loadedConfig.showSkinPrices;
    loadedConfig.fetchSkinRarities ??= loadedConfig.showSkinRarities;

    // to see what these keys do, check here:
    // https://github.com/giorgi-o/SkinPeek/wiki/SkinPeek-Admin-Guide#the-option-list

    applyConfig(loadedConfig, "token", "token goes here");
    applyConfig(loadedConfig, "HDevToken", "");
    applyConfig(loadedConfig, "HDevTokenAlert", true);
    applyConfig(loadedConfig, "HDevRequestsPerMinute", 30);
    //TODO applyConfig(loadedConfig, "useUnofficialValorantApi", true);
    applyConfig(loadedConfig, "fetchSkinPrices", true);
    applyConfig(loadedConfig, "fetchSkinRarities", true);
    applyConfig(loadedConfig, "localiseText", true);
    applyConfig(loadedConfig, "localiseSkinNames", true);
    applyConfig(loadedConfig, "linkItemImage", true);
    applyConfig(loadedConfig, "refreshSkins", "10 0 0 * * *");
    applyConfig(loadedConfig, "retryAlerts", "10 */15 * * * *");
    applyConfig(loadedConfig, "checkGameVersion", "*/15 * * * *");
    applyConfig(loadedConfig, "updateUserAgent", "*/15 * * * *");
    applyConfig(loadedConfig, "delayBetweenAlerts", 5 * 1000);
    applyConfig(loadedConfig, "requestTimeout", 20000);
    applyConfig(loadedConfig, "alertsPerPage", 10);
    applyConfig(loadedConfig, "careerCacheExpiration", 10 * 60 * 1000);
    applyConfig(loadedConfig, "loadoutCacheExpiration", 10 * 60 * 1000);
    applyConfig(loadedConfig, "useShopCache", true);
    applyConfig(loadedConfig, "useLoginQueue", false);
    applyConfig(loadedConfig, "loginQueueInterval", 3000);
    applyConfig(loadedConfig, "authFailureStrikes", 2);
    applyConfig(loadedConfig, "maxAccountsPerUser", 5);
    applyConfig(loadedConfig, "userDataCacheExpiration", 168);
    applyConfig(loadedConfig, "rateLimitBackoff", 60);
    applyConfig(loadedConfig, "rateLimitCap", 10 * 60);
    applyConfig(loadedConfig, "actionsPerMinute", 40);
    applyConfig(loadedConfig, "commandsPerMinute", 12);
    applyConfig(loadedConfig, "loginsPer10Minutes", 5);
    applyConfig(loadedConfig, "totalLoginsPerMinute", 20);
    applyConfig(loadedConfig, "abuseTimeout", 10 * 60 * 1000);
    applyConfig(loadedConfig, "blockedUsers", "");
    applyConfig(loadedConfig, "useMultiqueue", false);
    applyConfig(loadedConfig, "trackStoreStats", true);
    applyConfig(loadedConfig, "statsExpirationDays", 14);
    applyConfig(loadedConfig, "shopHistoryDays", 365); // 0 to not save past shops
    applyConfig(loadedConfig, "statsPerPage", 8);
    applyConfig(loadedConfig, "shardReadyTimeout", 60 * 1000);
    applyConfig(loadedConfig, "autoDeployCommands", true);
    applyConfig(loadedConfig, "ownerId", "");
    applyConfig(loadedConfig, "ownerName", "");
    applyConfig(loadedConfig, "status", "Up and running!");
    applyConfig(loadedConfig, "notice", "");
    applyConfig(loadedConfig, "onlyShowNoticeOnce", true);
    applyConfig(loadedConfig, "maintenanceMode", false);
    applyConfig(loadedConfig, "githubToken", "");
    applyConfig(loadedConfig, "logToChannel", "");
    applyConfig(loadedConfig, "logFrequency", "*/10 * * * * *");
    applyConfig(loadedConfig, "logUrls", false);

    if(config.HDevTokenAlert && !config.HDevToken) {
        console.error("The /profile command won't work, because SKINPEEK_HENRIKDEV_KEY is not set. To get a key, see https://discord.gg/B7AarTMZMK");
        console.error("If you don't want to see this message again, set SKINPEEK_H_DEV_TOKEN_ALERT to false");
    }

    for(const name of Object.keys(process.env)) {
        if(name.startsWith("SKINPEEK_") && !otherVariables.includes(name) && !Object.keys(defaults).some(setting => envName(setting) === name))
            console.warn(`There is no setting called ${name}, is it a typo?`);
    }

    if(savedSettings.some(isFromEnv)) saveConfig(filename);

    return config;
}

// only saves what was changed, and never what comes from the environment
export const saveConfig = (filename=configPath) => {
    const toSave = Object.entries(config).filter(([name, value]) => !isFromEnv(name) && (savedSettings.includes(name) || value !== defaults[name]));
    writeFileAtomic(filename, JSON.stringify(Object.fromEntries(toSave), null, 2), true);
}

const applyConfig = (loadedConfig, name, defaultValue) => {
    defaults[name] = defaultValue;
    if(isFromEnv(name)) config[name] = parseEnv(name, defaultValue);
    else if(loadedConfig[name] === undefined) config[name] = defaultValue;
    else config[name] = loadedConfig[name];
}

const parseEnv = (setting, defaultValue) => {
    const value = process.env[envName(setting)];
    if(typeof defaultValue === "boolean" && ["true", "false"].includes(value.toLowerCase())) return value.toLowerCase() === "true";
    if(typeof defaultValue === "number" && Number.isFinite(Number(value))) return Number(value);
    if(typeof defaultValue === "string") return value;

    console.error(`${envName(setting)} should be ${typeof defaultValue === "boolean" ? "true or false" : "a number"}, using ${defaultValue} instead!`);
    return defaultValue;
}
