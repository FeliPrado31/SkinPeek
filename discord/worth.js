import {s} from "../misc/languages.js";
import {getSetting} from "../misc/settings.js";
import {isDefaultSkin, WeaponTypeUuid} from "../misc/util.js";
import {getSkin} from "../valorant/cache.js";
import {getSkins} from "../valorant/inventory.js";
import {groupShortName, getSkinGroup} from "../valorant/skinGroups.js";

// What can help someone to decide if they buy a skin, under each one of their shop

// the most expensive ones that come to the Night Market. Riot only says which editions, and some knives are an exception
// https://support.riotgames.com/en-us/valorant/store/nightmarket-valorant
// https://wiki.playvalorant.com/en-us/Night.Market
const MAX_NIGHT_MARKET_PRICE = 1775, MAX_NIGHT_MARKET_KNIFE_PRICE = 3550;

// returns null if it isn't known, or if they don't want others to see it, because the shop can be in a public channel
export const getOwnedSkins = async (user) => {
    if(!user?.auth || !getSetting(user.id, "othersCanViewColl")) return null;
    try {
        const {success, skins} = await getSkins(user);
        return success ? new Set(skins) : null;
    } catch(e) { // the shop is still useful without it
        console.error(`Could not fetch the skins of ${user.username} to compare them with their shop!`, e.message);
        return null;
    }
}

// owned: what the above returns. inNightMarket: whether it's already there
export const worthLines = async (skin, owned, interaction, inNightMarket = false) => {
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
            lines.push(has ? info.WORTH_WEAPON.f({n: has}) : info.WORTH_NEW_WEAPON);
        }
    }

    if(skin.price && !inNightMarket) {
        const max = skin.weapon === WeaponTypeUuid.Knife ? MAX_NIGHT_MARKET_KNIFE_PRICE : MAX_NIGHT_MARKET_PRICE;
        lines.push(skin.price <= max ? info.WORTH_NMARKET : info.WORTH_NO_NMARKET);
    }
    return lines.map(line => `-# ${line}`);
}
