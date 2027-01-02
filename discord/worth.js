import {s} from "../misc/languages.js";
import {getSetting} from "../misc/settings.js";
import {isDefaultSkin, WeaponTypeUuid} from "../misc/util.js";
import {getSkin} from "../valorant/cache.js";
import {getUser} from "../valorant/auth.js";
import {getSkins} from "../valorant/inventory.js";
import {groupShortName, getSkinGroup} from "../valorant/skinGroups.js";

// What can help someone to decide if they buy a skin, under each one of their shop

// the most expensive ones that come to the Night Market. Riot only says which editions, and some knives are an exception
// https://support.riotgames.com/en-us/valorant/store/nightmarket-valorant
// https://wiki.playvalorant.com/en-us/Night.Market
const MAX_NIGHT_MARKET_PRICE = 1775, MAX_NIGHT_MARKET_KNIFE_PRICE = 3550;

const MAX_WAIT = 3000; // the shop is already known, so don't hold it up for longer

// returns null if it isn't known, or if they don't want others to see it, because the shop can be in a public channel
// this can sign in again, so the session may be closed after it. canSignIn: false if nobody would be told
export const getOwnedSkins = async (user, canSignIn = true) => {
    const isShown = () => getSetting(user.id, "othersCanViewColl");
    if(!user?.auth || !isShown()) return null;

    let timer;
    try {
        const tooSlow = new Promise((_, reject) => timer = setTimeout(() => reject(new Error("Riot is taking too long")), MAX_WAIT));
        const {success, skins} = await Promise.race([getSkins(user, canSignIn), tooSlow]);
        // they may have hidden them, or deleted their account, in the meantime
        return success && getUser(user)?.auth && isShown() ? new Set(skins) : null;
    } catch(e) { // the shop is still useful without it
        console.error(`Could not fetch the skins of ${user.username} to compare them with their shop!`, e.message);
        return null;
    } finally {
        clearTimeout(timer);
    }
}

// owned: what the above returns. inNightMarket: whether it's already there
export const worthLines = async (skin, ...args) => {
    try {
        return await getLines(skin, ...args);
    } catch(e) { // the same here
        console.error(`Could not compare the skin ${skin?.uuid} with the ones they have!`, e);
        return [];
    }
}

const getLines = async (skin, owned, interaction, inNightMarket = false) => {
    if(!skin || isDefaultSkin(skin) || owned?.has(skin.uuid)) return []; // the saved shop still has what they bought today
    const {info} = s(interaction), lines = [];

    if(owned) {
        const collection = skin.themeUuid && await getSkinGroup(`theme:${skin.themeUuid}`);
        if(collection?.sold.has(skin.uuid)) {
            const total = collection.sold.size, has = [...collection.sold].filter(uuid => owned.has(uuid)).length;
            const values = {n: has, t: total, c: groupShortName(collection, interaction)};
            if(has) lines.push(has + 1 === total ? info.WORTH_COMPLETES.f(values) : info.WORTH_COLLECTION.f(values));
        }

        const weapon = await getSkinGroup(`weapon:${skin.weapon}`);
        if(weapon) {
            const skins = await Promise.all([...weapon.skins].filter(uuid => owned.has(uuid)).map(uuid => getSkin(uuid, false)));
            const has = skins.filter(skin => !isDefaultSkin(skin)).length;
            const isKnife = skin.weapon === WeaponTypeUuid.Knife;
            if(has) lines.push((isKnife ? info.WORTH_KNIVES : info.WORTH_WEAPON).f({n: has}));
            else lines.push(isKnife ? info.WORTH_NEW_KNIFE : info.WORTH_NEW_WEAPON);
        }
    }

    if(skin.price && !inNightMarket) {
        const max = skin.weapon === WeaponTypeUuid.Knife ? MAX_NIGHT_MARKET_KNIFE_PRICE : MAX_NIGHT_MARKET_PRICE;
        lines.push(skin.price <= max ? info.WORTH_NMARKET : info.WORTH_NO_NMARKET);
    }
    return lines.map(line => `-# ${line}`);
}
