import fs from "fs";
import config from "./config.js";
import {writeFileAtomic} from "./files.js";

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

export const getShopHistory = (puuid) => {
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

    const history = getShopHistory(puuid);
    const before = JSON.stringify(history);

    // from the middle of the day that the shop lasts, because the exact time can be some seconds off
    history.days[formatDay(expires - DAY / 2)] = offers;
    if(nightMarket && Number.isFinite(nightMarket.expires)) history.nightMarkets[formatDay(nightMarket.expires - DAY / 2)] = nightMarket.offers;

    const oldest = formatDay(Date.now() / 1000 - config.shopHistoryDays * DAY);
    for(const list of [history.days, history.nightMarkets]) {
        for(const day in list) if(day < oldest) delete list[day];
    }

    if(JSON.stringify(history) === before) return;
    fs.mkdirSync(folder, {recursive: true});
    writeFileAtomic(`${folder}/${puuid}.json`, JSON.stringify({version: 1, ...history}));
    return true;
}

// the latest shop of each account may be from before the history existed. call when the bot starts
export const addCachedShopsToHistory = () => {
    if(!fs.existsSync("data/shopCache")) return;
    let added = 0;
    for(const name of fs.readdirSync("data/shopCache")) {
        if(!name.endsWith(".json")) continue;
        try {
            const {offers, night_market} = JSON.parse(fs.readFileSync(`data/shopCache/${name}`, "utf-8"));
            if(saveToShopHistory(name.slice(0, -".json".length), offers?.offers, offers?.expires, night_market)) added++;
        } catch(e) {
            console.error("Could not add a saved shop to the history!", e.code || e.name);
        }
    }
    if(added) console.log(`Added ${added} saved shops to the shop history!`);
}

// also if the history was turned off later, and with its damaged copies
export const deleteShopHistory = (puuid) => {
    if(!fs.existsSync(folder)) return;
    for(const name of fs.readdirSync(folder)) {
        if(name.startsWith(`${puuid}.json`)) fs.rmSync(`${folder}/${name}`, {force: true});
    }
}
