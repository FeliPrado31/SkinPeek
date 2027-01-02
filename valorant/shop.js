import fs from "fs";
import { authUser, discardTokens, getUser } from "./auth.js";
import {
    discordTag,
    fetch,
    formatBundle,
    formatNightMarket,
    isMaintenance, isSameDay,
    itemTypes,
    userRegion,
    parseJson,
    riotClientHeaders,
} from "../misc/util.js";
import { writeFileAtomic } from "../misc/files.js";
import { addBundleData, addPrices, getSkin, getSkinFromSkinUuid } from "./cache.js";
import { addStore } from "../misc/stats.js";
import { saveToShopHistory, skipShopHistory } from "../misc/shopHistory.js";
import { getSetting } from "../misc/settings.js";
import config from "../misc/config.js";
import { findTargetAccountIndex, updateAccount } from "./accountSwitcher.js";
import { mqGetShop, useMultiqueue } from "../misc/multiqueue.js";

export const getShop = async (id, account = null, retry = true) => {
    if (useMultiqueue()) return await mqGetShop(id, account);

    const puuid = getUser(id, account)?.puuid;
    const authSuccess = await authUser(id, account);
    if (!authSuccess.success) return authSuccess;

    // they may have switched or deleted accounts in the meantime
    account = findTargetAccountIndex(id, puuid);
    if (!account) return { success: false, temporary: true };

    const user = getUser(id, account);
    console.log(`Fetching shop for ${user.username}...`);

    // https://github.com/techchrism/valorant-api-docs/blob/trunk/docs/Store/GET%20Store_GetStorefrontV2.md
    const req = await fetch(`https://pd.${userRegion(user)}.a.pvp.net/store/v3/storefront/${user.puuid}`, {
        method: "POST",
        headers: {
            "Authorization": "Bearer " + user.auth.rso,
            "X-Riot-Entitlements-JWT": user.auth.ent,
            ...riotClientHeaders(),
        },
        body: JSON.stringify({})
    });
    const json = parseJson(req.body);
    if (json.httpStatus === 400 && json.errorCode === "BAD_CLAIMS") {
        discardTokens(user);
        account = findTargetAccountIndex(id, puuid);
        return retry && account ? await getShop(id, account, false) : { success: false, temporary: true };
    } else if (isMaintenance(json)) return { success: false, maintenance: true };

    if (!json.SkinsPanelLayout) {
        console.error(`Riot didn't return a shop! Status code ${req.statusCode}, error ${json.errorCode}`);
        return { success: false, temporary: true };
    }

    // shop stats tracking. with few people, the stats could tell what was in the shop of someone who hides it
    try {
        if (findTargetAccountIndex(id, puuid) && getSetting(id, "othersCanViewShop")) addStore(user.puuid, json.SkinsPanelLayout.SingleItemOffers);
    } catch (e) {
        console.error("Error adding shop stats!");
        console.error(e);
        console.error(json);
    }

    // add to shop cache, unless the account was deleted in the meantime
    if (getUser(user)) addShopCache(user.puuid, json, getSetting(id, "saveShopHistory"));

    // save bundle data & prices
    addPrices(json.SkinsPanelLayout.SingleItemStoreOffers);
    try {
        for (const rawBundle of json.FeaturedBundle?.Bundles || []) await addBundleData(await formatBundle(rawBundle));
    } catch (e) {
        console.error("Could not save the bundles!", e);
    }

    return { success: true, shop: json };
}

export const getOffers = async (id, account = null, forAlerts = false) => {
    const shopCache = cachedShop(id, account, "offers");
    const others = (shop) => forAlerts ? { nightMarket: shop.night_market, bundles: shop.bundles } : {};
    if (shopCache) return { success: true, cached: true, ...shopCache.offers, ...others(shopCache) };

    const resp = await getShop(id, account);
    if (!resp.success) return resp;

    const shop = formatShop(resp.shop);
    const offers = { success: true, ...shop.offers, ...others(shop) };
    return forAlerts ? offers : await easterEggOffers(id, account, offers);
}

export const getBundles = async (id, account = null) => {
    const shopCache = cachedShop(id, account, "bundles");
    if (shopCache) return { success: true, bundles: shopCache.bundles };

    const resp = await getShop(id, account);
    if (!resp.success) return resp;

    const formatted = await Promise.all((resp.shop.FeaturedBundle?.Bundles || []).map(rawBundle => formatBundle(rawBundle)));

    return { success: true, bundles: formatted };
}

export const getNightMarket = async (id, account = null) => {
    const shopCache = cachedShop(id, account, "night_market");
    if (shopCache) return { success: true, ...shopCache.night_market };

    const resp = await getShop(id, account);
    if (!resp.success) return resp;

    if (!resp.shop.BonusStore) return {
        success: true,
        offers: false
    }

    return { success: true, ...formatNightMarket(resp.shop.BonusStore) };
}

export const getBalance = async (id, account = null, retry = true) => {
    const puuid = getUser(id, account)?.puuid;
    const authSuccess = await authUser(id, account);
    if (!authSuccess.success) return authSuccess;

    // they may have switched or deleted accounts in the meantime
    account = findTargetAccountIndex(id, puuid);
    if (!account) return { success: false, temporary: true };

    const user = getUser(id, account);
    console.log(`Fetching balance for ${user.username}...`);

    // https://github.com/techchrism/valorant-api-docs/blob/trunk/docs/Store/GET%20Store_GetWallet.md
    const req = await fetch(`https://pd.${userRegion(user)}.a.pvp.net/store/v1/wallet/${user.puuid}`, {
        headers: {
            "Authorization": "Bearer " + user.auth.rso,
            "X-Riot-Entitlements-JWT": user.auth.ent,
            ...riotClientHeaders(),
        }
    });
    const json = parseJson(req.body);
    if (json.httpStatus === 400 && json.errorCode === "BAD_CLAIMS") {
        discardTokens(user);
        account = findTargetAccountIndex(id, puuid);
        return retry && account ? await getBalance(id, account, false) : { success: false, temporary: true };
    } else if (isMaintenance(json)) return { success: false, maintenance: true };

    if (!json.Balances) {
        console.error(`Riot didn't return a balance! Status code ${req.statusCode}, error ${json.errorCode}`);
        return { success: false, temporary: true };
    }

    return {
        success: true,
        vp: json.Balances["85ad13f7-3d1b-5128-9eb2-7cd8ee0b5741"],
        rad: json.Balances["e59aa87c-4cbf-517a-5983-6e81511be9b7"],
        kc: json.Balances["85ca954a-41f2-ce94-9b45-8ca3dd39a00d"]
    };
}

let nextNMTimestamp = null, nextNMTimestampUpdated = 0;
export const getNextNightMarketTimestamp = async () => {
    // only fetch every 5 minutes
    if (nextNMTimestampUpdated > Date.now() - 5 * 60 * 1000) return nextNMTimestamp;

    nextNMTimestampUpdated = Date.now(); // even if it fails, don't try again right away
    try {
        // thx Mistral for maintaining this!
        const req = await fetch("https://gist.githubusercontent.com/mistralwz/17bb10db4bb77df5530024bcb0385042/raw/nmdate.txt");

        nextNMTimestamp = parseInt(req.statusCode === 200 ? req.body : "");
    } catch (e) {
        console.error("Could not find out when the next Night Market is!", e.message);
    }
    if (!(nextNMTimestamp > Date.now() / 1000)) nextNMTimestamp = null;

    return nextNMTimestamp;
}

let nightMarketEnd = null;

/** Whether there is a Night Market now. Everyone has it at the same time, so it's enough if one user had it */
export const isThereANM = () => {
    if (nightMarketEnd === null) { // the bot just started
        nightMarketEnd = 0;
        try {
            for (const file of fs.readdirSync("data/shopCache")) {
                const cached = parseJson(fs.readFileSync("data/shopCache/" + file, "utf-8"));
                if (cached.night_market?.expires > nightMarketEnd) nightMarketEnd = cached.night_market.expires;
            }
        } catch { } // nothing was cached yet
    }
    return nightMarketEnd > Date.now() / 1000;
}

/** Shop cache format:
 * {
 *     offers: {
 *         offers: [...],
 *         expires: timestamp,
 *         accessory: {
 *              offers: [{
 *                  "cost": 4000,
 *                  "rewards": [{
 *                      "ItemTypeID": uuid,
 *                      "ItemID": uuid,
 *                      "Quantity": number
 *                      }],
 *                  "contractID": uuid
 *                  },...],
 *              expires: timestamp
 *          }
 *     },
 *     bundles: [{
 *         uuid: uuid,
 *         expires: timestamp,
 *         skins: [{uuid: uuid, price: 1775}, {...}] (missing in files from old versions)
 *     }, {...}],
 *     night_market?: {
 *         offers: [{
 *             uuid: uuid,
 *             realPrice: 5000,
 *             nmPrice: 1000,
 *             percent: 80
 *         }, {...}],
 *         expires: timestamp
 *     },
 *     timestamp: timestamp
 * }
 */

// what we saved may still be valid, but showing it would look like the session still works
const cachedShop = (id, account, target) => {
    const user = getUser(id, account);
    return user?.auth ? getShopCache(user.puuid, target) : null;
}

export const getShopCache = (puuid, target = "offers", print = true) => {
    if (!config.useShopCache) return null;

    try {
        const shopCache = JSON.parse(fs.readFileSync("data/shopCache/" + puuid + ".json", "utf8"));

        let expiresTimestamp;
        if (target === "offers") expiresTimestamp = shopCache[target].expires;
        else if (target === "night_market") expiresTimestamp = shopCache[target] ? shopCache[target].expires : getMidnightTimestamp(shopCache.timestamp);
        else if (target === "bundles") expiresTimestamp = Math.min(...shopCache.bundles.map(bundle => bundle.expires), next9PMTimestamp(shopCache.timestamp));
        else console.error("Invalid target for shop cache! " + target);

        if (Date.now() / 1000 > expiresTimestamp) return null;

        if (print) console.log(`Fetched shop cache for user ${discordTag(puuid)}`);

        if (!shopCache.offers.accessory) return null;// If there are no accessories in the cache, it returns null so that the user's shop is checked again.

        return shopCache;
    } catch (e) { }
    return null;
}

// returns null if Riot didn't say, which isn't the same as having no accessories left
const formatAccessories = (store) => store?.AccessoryStoreOffers ? {
    offers: store.AccessoryStoreOffers.map(rawAccessory => ({
        cost: rawAccessory.Offer.Cost["85ca954a-41f2-ce94-9b45-8ca3dd39a00d"],
        rewards: rawAccessory.Offer.Rewards,
        contractID: rawAccessory.ContractID
    })),
    expires: Math.floor(Date.now() / 1000) + (store.AccessoryStoreRemainingDurationInSeconds || 0)
} : null;

const formatShop = (shopJson) => {
    const now = Date.now();
    return {
        offers: {
            offers: shopJson.SkinsPanelLayout.SingleItemOffers,
            expires: Math.floor(now / 1000) + shopJson.SkinsPanelLayout.SingleItemOffersRemainingDurationInSeconds,
            accessory: formatAccessories(shopJson.AccessoryStore)
        },
        bundles: (shopJson.FeaturedBundle?.Bundles || []).map(rawBundle => {
            return {
                uuid: rawBundle.DataAssetID,
                expires: Math.floor(now / 1000) + rawBundle.DurationRemainingInSeconds,
                // without the discount, which is only for those who buy the whole bundle
                skins: (rawBundle.Items || []).filter(({ Item }) => Item.ItemTypeID === itemTypes.SKIN)
                    .map(({ Item, BasePrice, DiscountedPrice }) => ({ uuid: Item.ItemID, price: BasePrice, isFreeWithBundle: DiscountedPrice === 0 }))
            }
        }),
        night_market: formatNightMarket(shopJson.BonusStore),
        timestamp: now
    }
}

const addShopCache = (puuid, shopJson, saveHistory) => {
    const shopCache = formatShop(shopJson);

    if (shopCache.night_market) nightMarketEnd = shopCache.night_market.expires;

    try {
        if (!saveHistory) skipShopHistory(puuid);
        const saved = saveHistory && saveToShopHistory(puuid, shopCache.offers.offers, shopCache.offers.expires, shopCache.night_market);
        if (saved) console.log(`Added a shop to the history of user ${discordTag(puuid)}`);
    } catch (e) {
        console.error("Could not save a shop in the history!", e);
    }

    if (!config.useShopCache) return;

    try {
        fs.mkdirSync("data/shopCache", {recursive: true});
        writeFileAtomic("data/shopCache/" + puuid + ".json", JSON.stringify(shopCache, null, 2));
        console.log(`Added shop cache for user ${discordTag(puuid)}`);
    } catch (e) {
        console.error("Could not save a shop!", e);
    }
}

const getMidnightTimestamp = (timestamp) => {
    const date = new Date(timestamp);
    return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), 23, 59, 59, 999) / 1000;
}

const next9PMTimestamp = (timestamp) => { // new bundles appear at 9PM UTC
    const date = new Date(timestamp);
    return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + (date.getUTCHours() >= 21 ? 1 : 0), 20, 59, 59, 999) / 1000;
}


const easterEggOffers = async (id, account, offers) => {
    // shhh...
    try {
        const _offers = { ...offers, offers: [...offers.offers] };
        const user = getUser(id, account);
        if (!user) return offers; // they just deleted their account

        const sawEasterEgg = isSameDay(user.lastSawEasterEgg, Date.now());
        const isApril1st = new Date().getMonth() === 3 && new Date().getDate() === 1;
        if (isApril1st && !sawEasterEgg) {

            for (const [i, uuid] of Object.entries(_offers.offers)) {
                const skin = await getSkin(uuid);
                const defaultSkin = await getSkinFromSkinUuid(skin.defaultSkinUuid);
                _offers.offers[i] = defaultSkin.uuid;
            }

            updateAccount(id, user.puuid, account => account.lastSawEasterEgg = Date.now());
            return _offers
        }
    } catch (e) {
        console.error(e);
    }
    return offers;
}
