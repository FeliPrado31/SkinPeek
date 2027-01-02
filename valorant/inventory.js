import {fetch, isMaintenance, parseJson, userRegion, WeaponTypeUuid} from "../misc/util.js";
import {authUser, discardTokens, getUser, hasValidToken} from "./auth.js";
import {findTargetAccountIndex} from "./accountSwitcher.js";
import {authFailureMessage, basicEmbed, skinCollectionSingleEmbed, collectionOfWeaponEmbed} from "../discord/embed.js";
import config from "../misc/config.js";
import {s} from "../misc/languages.js";
import {riotClientHeaders} from "../misc/util.js";


export const getEntitlements = async (user, itemTypeId, itemType="item") => {
    // https://valapidocs.techchrism.me/endpoint/owned-items
    const req = await fetch(`https://pd.${userRegion(user)}.a.pvp.net/store/v1/entitlements/${user.puuid}/${itemTypeId}`, {
        headers: {
            "Authorization": "Bearer " + user.auth.rso,
            "X-Riot-Entitlements-JWT": user.auth.ent,
            ...riotClientHeaders(),
        }
    });

    const json = parseJson(req.body);
    if (json.httpStatus === 400 && json.errorCode === "BAD_CLAIMS") {
        discardTokens(user);
        return { success: false, temporary: true };
    } else if (isMaintenance(json))
        return { success: false, maintenance: true };

    if (!Array.isArray(json.Entitlements)) {
        console.error(`Riot didn't return the ${itemType} of a user! Status code ${req.statusCode}, error ${json.errorCode}`);
        return { success: false, temporary: true };
    }

    return {
        success: true,
        entitlements: json
    }

}

const skinCache = {};

const removeExpired = (cache) => {
    for(const puuid in cache) {
        if(cache[puuid].timestamp + config.loadoutCacheExpiration <= Date.now()) delete cache[puuid];
    }
}

// canSignIn: whether to get a new token if the last one expired, which closes the session if Riot rejects it too many times
export const getSkins = async (user, canSignIn = true) => {
    // get all the owned skins of a user
    if(user.auth && user.puuid in skinCache) {
        const cached = skinCache[user.puuid];
        const expiresIn = cached.timestamp - Date.now() + config.loadoutCacheExpiration;
        if(expiresIn <= 0) {
            delete skinCache[user.puuid];
        } else {
            console.log(`Fetched skins collection from cache for user ${user.username}! It expires in ${Math.ceil(expiresIn / 1000)}s.`);
            return {success: true, skins: cached.skins};
        }
    }

    if(!canSignIn && !hasValidToken(getUser(user))) return {success: false, temporary: true};

    // not the selected account, because they could have changed it in the meantime
    const authResult = await authUser(user.id, findTargetAccountIndex(user.id, user.puuid));
    if(!authResult.success) return authResult;

    user = getUser(user) || user; // the tokens may have just been replaced
    const data = await getEntitlements(user, "e7c63390-eda7-46e0-bb7a-a6abdacd2433", "skins");
    if(!data.success) return data;

    const skins = data.entitlements.Entitlements.map(ent => ent.ItemID);

    removeExpired(skinCache);
    skinCache[user.puuid] = {
        skins: skins,
        timestamp: Date.now()
    }

    console.log(`Fetched skins collection for ${user.username}`);

    return {
        success: true,
        skins: skins
    }
}


const loadoutCache = {};

const fetchPlayerData = async (user, service, name) => {
    const req = await fetch(`https://pd.${userRegion(user)}.a.pvp.net/${service}/players/${user.puuid}/${name}`, {
        headers: {
            "Authorization": "Bearer " + user.auth.rso,
            "X-Riot-Entitlements-JWT": user.auth.ent,
            ...riotClientHeaders(),
        }
    });

    const json = parseJson(req.body);

    if(json.httpStatus === 400 && json.errorCode === "BAD_CLAIMS") {
        discardTokens(user);
        return { success: false, badClaims: true, temporary: true };
    }
    if(isMaintenance(json)) return { success: false, maintenance: true };

    if(req.statusCode !== 200) {
        console.error(`Valorant ${name} fetch code is ${req.statusCode}!`);
        return { success: false };
    }

    return { success: true, data: json };
}

export const getLoadout = async (user) => {
    // get the currently equipped skins of a user
    if(user.auth && user.puuid in loadoutCache) {
        const cached = loadoutCache[user.puuid];
        const expiresIn = cached.timestamp - Date.now() + config.loadoutCacheExpiration;
        if(expiresIn <= 0) {
            delete loadoutCache[user.puuid];
        } else {
            console.log(`Fetched loadout from cache for user ${user.username}! It expires in ${Math.ceil(expiresIn / 1000)}s.`);
            return {success: true, loadout: cached.loadout, favorites: cached.favorites};
        }
    }

    const authResult = await authUser(user.id, findTargetAccountIndex(user.id, user.puuid));
    if(!authResult.success) return authResult;

    user = getUser(user) || user;
    console.log(`Fetching loadout for ${user.username}...`);

    const loadoutResult = await fetchPlayerData(user, "personalization/v3", "playerloadout");
    if(!loadoutResult.success) return loadoutResult;

    const loadout = loadoutResult.data;
    if(!Array.isArray(loadout.Guns)) {
        console.error("Valorant loadout response has no weapons!");
        return { success: false };
    }

    // favorites only add a star next to a skin, so the collection is still shown without them
    const favoritesResult = await fetchPlayerData(user, "favorites/v1", "favorites");
    if(favoritesResult.badClaims || favoritesResult.maintenance) return favoritesResult;
    const favorites = favoritesResult.data?.FavoritedContent ? favoritesResult.data : { FavoritedContent: {} };

    removeExpired(loadoutCache);
    loadoutCache[user.puuid] = {
        loadout,
        favorites,
        timestamp: Date.now()
    }

    console.log(`Fetched loadout for ${user.username}`);

    return {
        success: true,
        loadout,
        favorites
    }
}

export const renderCollection = async (interaction, targetId=interaction.user.id, weaponName=null) => {
    const user = getUser(targetId);
    if(!user) return await interaction.reply({embeds: [basicEmbed(s(interaction).error.NOT_REGISTERED)]});

    if(weaponName) return await renderCollectionOfWeapon(interaction, targetId, weaponName);

    const loadout = await getLoadout(user);
    if (!loadout.success) return errorFetchingCollection(loadout, interaction, targetId);

    return await skinCollectionSingleEmbed(interaction, targetId, user, loadout);
}

const renderCollectionOfWeapon = async (interaction, targetId, weaponName) => {
    const user = getUser(targetId);
    const skins = await getSkins(user);
    if(!skins.success) return errorFetchingCollection(skins, interaction, targetId);

    return await collectionOfWeaponEmbed(interaction, targetId, user, WeaponTypeUuid[weaponName], skins.skins)
}

const errorFetchingCollection = (result, interaction, targetId) => {
    if(!result.success) {
        let errorText;
        if(targetId && targetId !== interaction.user.id) errorText = s(interaction).error.AUTH_ERROR_COLLECTION_OTHER.f({u: `<@${targetId}>`});
        else errorText = s(interaction).error.AUTH_ERROR_COLLECTION;

        return authFailureMessage(interaction, result, errorText);
    }
}