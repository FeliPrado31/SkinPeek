import {isToday} from "../misc/util.js";
import {VPEmoji, KCEmoji} from "../discord/emoji.js";
import {renderBundles, renderNightMarket, renderOffers, renderAccessoryOffers} from "../discord/embed.js";
import {getUser} from "./auth.js";
import {getBundles, getNightMarket, getOffers, NMTimestamp} from "./shop.js";

export const fetchShop = async (interaction, user, targetId=interaction.user.id, accessory = null) => {
    // start uploading emoji now
    const emojiPromise = VPEmoji(interaction);
    const KCEmojiPromise = KCEmoji();

    let shop = await getOffers(targetId);
    if(shop.inQueue) shop = await waitForShopQueueResponse(shop);

    user = getUser(user);
    if(accessory === "daily" || !accessory) {
        return await renderOffers(shop, interaction, user, await emojiPromise, targetId)
    }else {
        return await renderAccessoryOffers(shop, interaction, user, await KCEmojiPromise, targetId)
    }
    
}

export const isThereANM = () => {
    if(!NMTimestamp)return false;
    if(isToday(NMTimestamp))return true;
    else {
        //NMTimestamp = null; not working, waiting for fix.
        return false;
    }
}

export const fetchBundles = async (interaction) => {
    const emojiPromise = VPEmoji(interaction);

    let bundles = await getBundles(interaction.user.id);
    if(bundles.inQueue) bundles = await waitForShopQueueResponse(bundles);

    return await renderBundles(bundles, interaction, await emojiPromise);
}

export const fetchNightMarket = async (interaction, targetId=interaction.user.id) => {
    const emojiPromise = VPEmoji(interaction);

    let market = await getNightMarket(targetId);
    if(market.inQueue) market = await waitForShopQueueResponse(market);

    return await renderNightMarket(market, interaction, targetId, await emojiPromise);
}
