import fs from "fs";
import config from "./config.js";
import {writeFileAtomic} from "./files.js";
import {getSetting} from "./settings.js";
import {getUserList} from "../valorant/auth.js";
import {readUserJson} from "../valorant/accountSwitcher.js";

/* The past shops of each account, because Riot only returns the current one. Each account has a file in data/shopHistory:
 * {
 *     version: 1,
 *     days: {"2027-01-31": [uuid of each skin]},
 *     nightMarkets: {"2027-02-20": [{uuid, realPrice, nmPrice, percent}]} // by the day they end
 * }
 */

const folder = "data/shopHistory";
const DAY = 24 * 60 * 60;

const formatDay = (timestamp) => new Date(timestamp * 1000).toISOString().slice(0, 10);

const withoutOldShops = (history) => {
    if(!(config.shopHistoryDays > 0)) return history;

    const oldest = formatDay(Date.now() / 1000 - config.shopHistoryDays * DAY);
    return Object.fromEntries(Object.entries(history).map(([name, list]) => [name, Object.fromEntries(Object.entries(list).filter(([day]) => day >= oldest))]));
}

export const getShopHistory = (puuid) => withoutOldShops(readHistory(puuid));

const writeHistory = (puuid, history) => {
    fs.mkdirSync(folder, {recursive: true});
    writeFileAtomic(`${folder}/${puuid}.json`, JSON.stringify({version: 1, ...history}));
}

const readHistory = (puuid) => {
    const filename = `${folder}/${puuid}.json`;
    try {
        const {days, nightMarkets} = JSON.parse(fs.readFileSync(filename, "utf-8"));
        return {days: days || {}, nightMarkets: nightMarkets || {}};
    } catch(e) {
        if(e instanceof SyntaxError) { // keep it, because these shops can't be fetched again
            console.error(`${filename} is damaged, so a new one will be started!`);
            fs.renameSync(filename, `${filename}.corrupt-${Date.now()}`);
        } else if(e.code !== "ENOENT") throw e;
        return {days: {}, nightMarkets: {}};
    }
}

// expires: when this shop changes, in seconds. nightMarket: what formatNightMarket() returns, or null
// returns true if there was something new
export const saveToShopHistory = (puuid, offers, expires, nightMarket) => {
    if(!(config.shopHistoryDays > 0) || !offers?.length || !Number.isFinite(expires)) return;

    let history = readHistory(puuid);
    const before = JSON.stringify(history);

    // from the middle of the day that the shop lasts, because the exact time can be some seconds off
    history.days[formatDay(expires - DAY / 2)] = offers;
    if(nightMarket && Number.isFinite(nightMarket.expires)) history.nightMarkets[formatDay(nightMarket.expires - DAY / 2)] = nightMarket.offers;

    history = withoutOldShops(history);
    if(JSON.stringify(history) === before) return;
    writeHistory(puuid, history);
    return true;
}

// the latest shop of each account may be from before the history existed. call when the bot starts
// accounts that already have a history are skipped, because their shops are saved as they come, and they may have deleted some
export const addCachedShopsToHistory = () => {
    let added = 0;
    const tryTo = (action) => { // one file that can't be read doesn't stop the others, or the bot
        try {
            return action();
        } catch(e) {
            if(e.code !== "ENOENT") console.error("Could not add a saved shop to the history!", e.code || e.name);
        }
    }
    for(const id of getUserList()) {
        const accounts = tryTo(() => getSetting(id, "saveShopHistory") && readUserJson(id)?.accounts) || [];
        for(const {puuid} of accounts) tryTo(() => {
            if(fs.existsSync(`${folder}/${puuid}.json`)) return;
            const {offers, night_market} = JSON.parse(fs.readFileSync(`data/shopCache/${puuid}.json`, "utf-8"));
            if(saveToShopHistory(puuid, offers?.offers, offers?.expires, night_market)) added++;
        });
    }
    if(added) console.log(`Added ${added} saved shop${added === 1 ? "" : "s"} to the shop history!`);
}

// the shops that are too old, also of those who turned this off or are signed out, whose history doesn't get new ones
export const deleteOldShops = () => {
    if(!(config.shopHistoryDays > 0) || !fs.existsSync(folder)) return;
    for(const name of fs.readdirSync(folder)) {
        try {
            const damagedAt = name.match(/\.corrupt-(\d+)$/)?.[1];
            if(damagedAt && Date.now() - damagedAt > config.shopHistoryDays * DAY * 1000) fs.rmSync(`${folder}/${name}`, {force: true});
            if(!name.endsWith(".json")) continue;

            const puuid = name.slice(0, -".json".length);
            const saved = readHistory(puuid), history = withoutOldShops(saved);
            if(JSON.stringify(history) !== JSON.stringify(saved)) writeHistory(puuid, history);
        } catch(e) {
            console.error("Could not delete the old shops of an account!", e.code || e.name);
        }
    }
}

// when someone turned this off, so that what was seen in the meantime isn't added if they turn it on again
export const skipShopHistory = (puuid) => {
    if(config.shopHistoryDays > 0 && !fs.existsSync(`${folder}/${puuid}.json`)) writeHistory(puuid, {days: {}, nightMarkets: {}});
}

// when someone deletes their past shops but keeps the account. the empty file is so that the latest shop isn't added again
export const clearShopHistory = (puuid) => {
    deleteShopHistory(puuid);
    writeHistory(puuid, {days: {}, nightMarkets: {}});
}

// also if the history was turned off later, and with its damaged copies
export const deleteShopHistory = (puuid) => {
    if(!fs.existsSync(folder)) return;
    for(const name of fs.readdirSync(folder)) {
        if(name.startsWith(`${puuid}.json`)) fs.rmSync(`${folder}/${name}`, {force: true});
    }
}
