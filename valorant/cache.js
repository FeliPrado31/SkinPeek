import { asyncReadJSONFile, fetch, fetchRiotVersionData, isMaintenance, itemTypes, userRegion } from "../misc/util.js";
import { writeFileAtomic } from "../misc/files.js";
import { authUser, getUser, getUserList } from "./auth.js";
import config from "../misc/config.js";
import fuzzysort from "fuzzysort";
import fs from "fs";
import { DEFAULT_VALORANT_LANG, valorantLanguage } from "../misc/languages.js";
import { client } from "../discord/bot.js";
import { sendShardMessage } from "../misc/shardMessage.js";
import { riotClientHeaders } from "../misc/util.js";

const formatVersion = 14;
const DAY = 24 * 60 * 60 * 1000;
let gameVersion = null;
let loadedFromDisk = false;

let weapons, skins, themes, rarities, buddies, sprays, cards, titles, flexes, bundles, battlepass;
let prices = { timestamp: null };
let pricesRetryAfter = 0; // don't call the offers endpoint again before this time if it failed

export const clearCache = () => {
    weapons = skins = themes = rarities = buddies = sprays = cards = titles = flexes = bundles = battlepass = null;
    prices = { timestamp: null };
    pricesRetryAfter = 0;
    gameVersion = null;
    loadedFromDisk = false;
    retryAfter.clear();
}

export const loadSkinsJSON = async (filename = "data/skins.json") => {
    loadedFromDisk = true;

    const jsonData = await asyncReadJSONFile(filename).catch(e => {
        if (e.code !== "ENOENT") console.error(`Could not read ${filename}, everything in it will be downloaded again!`, e.message);
    });
    if (!jsonData || jsonData.formatVersion !== formatVersion) return;

    // the lists are still useful if valorant-api.com is down
    gameVersion ??= jsonData.gameVersion;

    weapons = jsonData.weapons;
    skins = jsonData.skins;
    themes = jsonData.themes;
    // files from before alerts for collections don't say the collection of each skin, so that list is downloaded again.
    // the format stays the same, because changing it would also delete the prices that were seen in shops
    if (skins && Object.values(skins).some(skin => skin?.uuid && skin.themeUuid === undefined)) skins.version = null;
    prices = jsonData.prices || { timestamp: null };
    rarities = jsonData.rarities;
    bundles = jsonData.bundles;
    buddies = jsonData.buddies;
    sprays = jsonData.sprays;
    cards = jsonData.cards;
    titles = jsonData.titles;
    flexes = jsonData.flexes;
    battlepass = jsonData.battlepass;
}

export const saveSkinsJSON = (filename = "data/skins.json") => {
    try {
        fs.mkdirSync("data", { recursive: true });
        writeFileAtomic(filename, JSON.stringify({ formatVersion, gameVersion, weapons, skins, themes, prices, bundles, rarities, buddies, sprays, cards, titles, flexes, battlepass }));
    } catch (e) { // everything is still in memory
        console.error(`Could not save ${filename}!`, e);
    }
}

// what is being downloaded, so that everyone who needs the same list waits for the same request
const inProgress = new Map();
const retryAfter = new Map();

// downloads something once. If it fails, what we had is kept, and it isn't tried again right away
const download = (name, load, hadData) => {
    if (inProgress.has(name)) return inProgress.get(name);
    if (Date.now() < (retryAfter.get(name) || 0)) return Promise.resolve(false);

    const promise = load().then(() => {
        retryAfter.delete(name);
        return true;
    }, e => {
        console.error(`Could not download the ${name}!`, e);
        retryAfter.set(name, Date.now() + (hadData ? 5 * 60 * 1000 : 10 * 1000));
        return false;
    }).finally(() => inProgress.delete(name));
    inProgress.set(name, promise);
    return promise;
}

const lists = {
    skins: { get: () => skins, load: version => getSkinList(version) },
    themes: { get: () => themes, load: version => getThemes(version) },
    bundles: { get: () => bundles, load: version => getBundleList(version) },
    rarities: { get: () => rarities, load: version => getRarities(version), isEnabled: () => config.fetchSkinRarities },
    buddies: { get: () => buddies, load: version => getBuddies(version) },
    cards: { get: () => cards, load: version => getCards(version) },
    sprays: { get: () => sprays, load: version => getSprays(version) },
    titles: { get: () => titles, load: version => getTitles(version) },
    flexes: { get: () => flexes, load: version => getFlexes(version) },
    battlepass: { get: () => battlepass, load: version => fetchBattlepassInfo(version) }
};

/** Makes sure that these lists (or all of them) are loaded.
 * The prices are only refreshed if they are asked for, because that uses the accounts of the users. */
export const fetchData = async (types = null, checkVersion = false) => {
    try {
        if (!loadedFromDisk) await loadSkinsJSON();
        if (checkVersion || !gameVersion) await download("game version", async () => {
            gameVersion = (await fetchRiotVersionData()).manifestId;
        }, gameVersion);

        // valorant-api.com sometimes adds things after the version changed, so also refresh them every day
        const isOutdated = (list) => !list || list.version !== gameVersion || types === null && Date.now() - (list.timestamp || 0) > DAY;

        const promises = [];
        for (const [name, { get, load, isEnabled }] of Object.entries(lists)) {
            if (types && !types.includes(name) || isEnabled && !isEnabled() || !isOutdated(get())) continue;
            promises.push(download(name, () => load(gameVersion), get()));
        }

        const pricesExpired = prices.version !== gameVersion || Date.now() - prices.timestamp > DAY;
        if ((!types || types.includes("prices")) && pricesExpired && Date.now() >= pricesRetryAfter) {
            if (getUserList().length) pricesRetryAfter = Date.now() + DAY;
            promises.push(getPrices(gameVersion).then(success => { if (success) pricesRetryAfter = 0; return success; }));
        }

        const results = await Promise.all(promises);
        if (!results.includes(true)) return;

        saveSkinsJSON();

        // we fetched the skins, tell other shards to load them
        if (client.shard) sendShardMessage({ type: "skinsReload" });
    } catch (e) {
        console.error("There was an error while trying to fetch skin data!");
        console.error(e);
    }
}

// the CDN keeps each url for hours, so the version and the day are in it
const fetchList = async (path, version) => {
    const url = new URL(`https://valorant-api.com/v1/${path}`);
    url.searchParams.set("v", `${version}-${new Date().toISOString().slice(0, 10)}`);

    const req = await fetch(url.href);
    if (req.statusCode !== 200) throw new Error(`valorant-api.com answered ${req.statusCode}`);

    const json = JSON.parse(req.body);
    if (!Array.isArray(json.data) || !json.data.length) throw new Error("valorant-api.com answered an empty list");
    return json.data;
}

// turns the answer into {uuid: item}
const createList = (version, items) => {
    const list = { version, timestamp: Date.now() };
    for (const item of items) if (item?.uuid) list[item.uuid] = item;
    return list;
}

export const getSkinList = async (gameVersion) => {
    console.log("Fetching valorant skin list...");

    const data = await fetchList("weapons?language=all", gameVersion);

    const newWeapons = {}, newSkins = [];
    for (const weapon of data) {
        newWeapons[weapon.uuid] = {
            uuid: weapon.uuid,
            names: weapon.displayName,
            icon: weapon.displayIcon,
            defaultSkinUuid: weapon.defaultSkinUuid,
        }
        for (const skin of weapon.skins) {
            const levelOne = skin.levels[0];
            if (!levelOne) continue;

            const chromas = skin.chromas || [];
            const isDefault = skin.themeUuid === "5a629df4-4765-0214-bd40-fbb96542941f";
            const icon = isDefault ? chromas[0]?.fullRender : skin.levels.find(level => level?.displayIcon)?.displayIcon;
            newSkins.push({
                uuid: levelOne.uuid,
                skinUuid: skin.uuid,
                weapon: weapon.uuid,
                themeUuid: skin.themeUuid || null,
                names: skin.displayName,
                icon: icon || null,
                rarity: skin.contentTierUuid,
                defaultSkinUuid: weapon.defaultSkinUuid,
                levels: skin.levels,
                chromas,
            });
        }
    }

    weapons = newWeapons;
    skins = createList(gameVersion, newSkins);
}

// the collections
const getThemes = async (gameVersion) => {
    console.log("Fetching skin collections list...");

    const data = await fetchList("themes?language=all", gameVersion);
    themes = createList(gameVersion, data.filter(theme => theme.displayName).map(theme => ({
        uuid: theme.uuid,
        names: theme.displayName
    })));
}

// what is needed to know the skins of each weapon and collection, or null if something is missing
export const getSkinGroupData = async () => {
    await fetchData(["skins", "themes", "battlepass"]);
    if (!skins?.version || !weapons || !themes) return null;
    return { skins, weapons, themes, battlepass };
}

const getPrices = async (gameVersion, id = null) => {
    if (!config.fetchSkinPrices) return false;

    // if no ID is passed, try with some users. If it fails with all of them, it's not because of their accounts
    if (id === null) {
        const ids = getUserList().filter(id => getUser(id)?.auth).slice(0, 3);
        for (const id of ids) {
            const success = await getPrices(gameVersion, id).catch(e => console.error("Could not fetch the skin prices!", e));
            if (success) return true;
        }
        return false;
    }

    const authSuccess = await authUser(id);
    const user = getUser(id);
    if (!authSuccess.success || !user?.auth?.rso || !user.auth.ent || !user.region) return false;
    console.log(`Fetching skin prices using ${user.username}'s access token...`);

    // https://github.com/techchrism/valorant-api-docs/blob/trunk/docs/Store/GET%20Store_GetOffers.md
    const req = await fetch(`https://pd.${userRegion(user)}.a.pvp.net/store/v1/offers/`, {
        headers: {
            "Authorization": "Bearer " + user.auth.rso,
            "X-Riot-Entitlements-JWT": user.auth.ent,
            ...riotClientHeaders(),
        }
    });
    if (req.statusCode !== 200) {
        console.log(`Riot didn't return the list of skin prices (status code ${req.statusCode}), so only the ones seen in shops are known`);
        return false;
    }

    let json;
    try {
        json = JSON.parse(req.body);
    } catch {
        return false;
    }
    if (!json || isMaintenance(json) || json.errorCode === "BAD_CLAIMS") return false;

    return addPrices(json.Offers, gameVersion);
}

export const addPrices = (offers, version = null) => {
    if (!Array.isArray(offers)) return false;

    // Only a full offers refresh updates the timestamp.
    const updated = version ? { ...prices, version, timestamp: Date.now() } : prices;
    let found = false, changed = false;
    for (const offer of offers) {
        if (!offer?.OfferID || !offer.Cost) continue;
        const [price] = Object.values(offer.Cost);
        if (typeof price !== "number") continue;
        found = true;
        if (updated[offer.OfferID] === price) continue;
        updated[offer.OfferID] = price;
        changed = true;
    }
    if (!found || !changed && !version) return false;

    prices = updated;
    saveSkinsJSON();
    return true;
}

const getBundleList = async (gameVersion) => {
    console.log("Fetching valorant bundle list...");

    const data = await fetchList("bundles?language=all", gameVersion);
    bundles = createList(gameVersion, data.map(bundle => ({
        // what shops told us about it: the list doesn't have it
        items: null,
        price: null,
        basePrice: null,
        expires: null,
        last_seen: null,
        ...bundles?.[bundle.uuid],

        uuid: bundle.uuid,
        names: bundle.displayName,
        subNames: bundle.displayNameSubText,
        descriptions: bundle.extraDescription,
        icon: bundle.displayIcon
    })));
}

export const addBundleData = async (bundleData) => {
    await fetchData(["bundles"]);

    const bundle = bundles?.[bundleData.uuid];
    if (bundle) {
        bundle.items = bundleData.items.map(item => {
            return {
                uuid: item.uuid,
                type: item.type,
                price: item.price,
                basePrice: item.basePrice,
                discount: item.discount,
                amount: item.amount
            }
        });
        bundle.price = bundleData.price;
        bundle.basePrice = bundleData.basePrice;
        bundle.expires = bundleData.expires;

        saveSkinsJSON();
    }
}

const getRarities = async (gameVersion) => {
    console.log("Fetching skin rarities list...");

    const data = await fetchList("contenttiers", gameVersion);
    rarities = createList(gameVersion, data.map(rarity => ({
        uuid: rarity.uuid,
        name: rarity.devName,
        icon: rarity.displayIcon
    })));
}

const getBuddies = async (gameVersion) => {
    console.log("Fetching gun buddies list...");

    const data = await fetchList("buddies?language=all", gameVersion);
    buddies = createList(gameVersion, data.map(buddy => ({
        uuid: buddy.levels[0]?.uuid,
        names: buddy.displayName,
        icon: buddy.levels[0]?.displayIcon
    })));
}

const getCards = async (gameVersion) => {
    console.log("Fetching player cards list...");

    const data = await fetchList("playercards?language=all", gameVersion);
    cards = createList(gameVersion, data.map(card => ({
        uuid: card.uuid,
        names: card.displayName,
        icons: {
            small: card.smallArt,
            wide: card.wideArt,
            large: card.largeArt
        }
    })));
}

const getSprays = async (gameVersion) => {
    console.log("Fetching sprays list...");

    const data = await fetchList("sprays?language=all", gameVersion);
    sprays = createList(gameVersion, data.map(spray => ({
        uuid: spray.uuid,
        names: spray.displayName,
        icon: spray.fullTransparentIcon || spray.displayIcon
    })));
}

const getTitles = async (gameVersion) => {
    console.log("Fetching player titles list...");

    const data = await fetchList("playertitles?language=all", gameVersion);
    titles = createList(gameVersion, data.map(title => ({
        uuid: title.uuid,
        names: title.displayName,
        text: title.titleText
    })));
}

const getFlexes = async (gameVersion) => {
    console.log("Fetching flex list...");

    const data = await fetchList("flex?language=all", gameVersion);
    flexes = createList(gameVersion, data.map(flex => ({
        uuid: flex.uuid,
        names: flex.displayName,
        icon: flex.displayIcon
    })));
}

export const fetchBattlepassInfo = async (gameVersion) => {
    console.log("Fetching battlepass UUID and end date...");

    // terminology for this function:
    // act = one in-game period with one battlepass, usually around 2 months
    // episode = 3 acts
    // season = both act and episode. basically any "event" with a start and end date.

    const seasons = await fetchList("seasons", gameVersion); // current act end date
    const contracts = await fetchList("contracts", gameVersion); // battlepass uuid

    // we need to find the "current battlepass season" i.e. the last season to have a battlepass.
    // it's not always the current season, since between acts there is sometimes a period during
    // server maintenance where the new act has started but there is no battlepass contract for it yet.

    // get all acts
    const all_acts = seasons.filter(season => season.type === "EAresSeasonType::Act");
    // sort them by start date (oldest first)
    all_acts.sort((a, b) => new Date(a.startTime) - new Date(b.startTime));
    // and reverse
    all_acts.reverse();
    // we sort then reverse instead of just sorting the other way round directly, because most likely
    // the acts are already sorted beforehand, so this is more efficient.

    // get all battlepass contracts
    const all_bp_contracts = contracts.filter(contract => contract.content.relationType === "Season");

    // find the last act that has a battlepass
    let currentSeason = null;
    let currentBattlepass = null;
    for (const act of all_acts) {
        const bp_contract = all_bp_contracts.find(contract => contract.content.relationUuid === act.uuid);
        if (bp_contract) {
            currentSeason = act;
            currentBattlepass = bp_contract;
            break;
        }
    }

    // skins from battlepasses, agent contracts and events, which are never sold in the shop
    const rewardSkins = contracts
        .flatMap(contract => contract.content.chapters)
        .flatMap(chapter => [...chapter.levels.map(level => level.reward), ...(chapter.freeRewards || [])])
        .filter(reward => reward.type === "EquippableSkinLevel")
        .map(reward => reward.uuid);

    if (!currentBattlepass) throw new Error("There is no battlepass in the list");

    battlepass = {
        version: gameVersion,
        timestamp: Date.now(),
        uuid: currentBattlepass.uuid,
        end: currentSeason.endTime,
        chapters: currentBattlepass.content.chapters,
        rewardSkins
    }
}

export const getItem = async (uuid, type) => {
    switch (type) {
        case itemTypes.SKIN: return await getSkin(uuid);
        case itemTypes.BUDDY: return await getBuddy(uuid);
        case itemTypes.CARD: return await getCard(uuid);
        case itemTypes.SPRAY: return await getSpray(uuid);
        case itemTypes.TITLE: return await getTitle(uuid);
        case itemTypes.FLEX: return await getFlex(uuid);
    }
}

export const getSkin = async (uuid, reloadData = true) => {
    if (reloadData) await fetchData(["skins"]);

    const skin = skins?.[uuid];
    if (!skin) return null;

    skin.price = await getPrice(uuid);

    return skin;
}

export const getSkinFromSkinUuid = async (uuid, reloadData = true) => {
    if (reloadData) await fetchData(["skins"]);

    const skin = Object.values(skins || {}).find(skin => skin.skinUuid === uuid);
    if (!skin) return null;

    skin.price = await getPrice(skin.uuid);

    return skin;
}

export const getWeapon = async (uuid) => {
    await fetchData(["skins"]);

    return weapons?.[uuid] || null;
}

export const getPrice = async (uuid) => {
    if (prices[uuid]) return prices[uuid];

    // it may have been in a bundle, where the price before the discount is the one of the shop
    const item = getAllBundles().flatMap(bundle => bundle.items || []).find(item => item.uuid === uuid);
    return item?.basePrice || item?.price || null;
}

// a missing price only means that the bot hasn't seen the skin in a shop yet
export const isNeverSold = async (skin) => {
    if (skin.price) return false;
    if (!skin.rarity && skin.levels?.length !== 0) return true; // default skins. the ones that valorant-api.com doesn't have yet have no levels

    await fetchData(["battlepass"]);
    return battlepass?.rewardSkins?.includes(skin.uuid) || false;
}

export const getRarity = async (uuid) => {
    if (!rarities) await fetchData(["rarities"]);
    return rarities?.[uuid] || null;
}

export const getAllSkins = async () => {
    return await Promise.all(Object.values(skins || {}).filter(o => typeof o === "object").map(skin => getSkin(skin.uuid, false)));
}

export const searchSkin = async (query, interaction, limit = 20, threshold = 0.4) => {
    await fetchData(["skins"]);

    const valLocale = valorantLanguage(interaction);
    const keys = [`names.${valLocale}`];
    if (valLocale !== DEFAULT_VALORANT_LANG) keys.push(`names.${DEFAULT_VALORANT_LANG}`);

    const allSkins = await getAllSkins()
    return fuzzysort.go(query, allSkins, {
        keys: keys,
        limit: limit,
        threshold: threshold
    });
}

export const getBundle = async (uuid) => {
    await fetchData(["bundles"]);
    return bundles?.[uuid] || null;
}

export const getAllBundles = () => {
    // reverse the array so that the older bundles are first
    return Object.values(bundles || {}).reverse().filter(o => typeof o === "object");
}

export const searchBundle = async (query, interaction, limit = 20, threshold = 0.5) => {
    await fetchData(["bundles"]);

    const valLocale = valorantLanguage(interaction);
    const keys = [`names.${valLocale}`];
    if (valLocale !== DEFAULT_VALORANT_LANG) keys.push(`names.${DEFAULT_VALORANT_LANG}`);

    return fuzzysort.go(query, getAllBundles(), {
        keys: keys,
        limit: limit,
        threshold: threshold
    });
}

export const getBuddy = async (uuid) => {
    if (!buddies) await fetchData(["buddies"]);
    return buddies?.[uuid] || null;
}

export const getSpray = async (uuid) => {
    if (!sprays) await fetchData(["sprays"]);
    return sprays?.[uuid] || null;
}

export const getCard = async (uuid) => {
    if (!cards) await fetchData(["cards"]);
    return cards?.[uuid] || null;
}

export const getTitle = async (uuid) => {
    if (!titles) await fetchData(["titles"]);
    return titles?.[uuid] || null;
}

export const getFlex = async (uuid) => {
    if (!flexes) await fetchData(["flexes"]);
    return flexes?.[uuid] || null;
}

export const getBattlepassInfo = async () => {
    if (!battlepass) await fetchData(["battlepass"]);
    return battlepass;
}
