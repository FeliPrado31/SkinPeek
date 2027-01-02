import {ActionRowBuilder, ButtonBuilder, ButtonStyle} from "discord.js";
import {basicEmbed, pageButtons, priceDescription, switchAccountButtons, VAL_COLOR_1} from "./embed.js";
import {signInButton} from "./alerts.js";
import {VPEmoji} from "./emoji.js";
import config from "../misc/config.js";
import {s} from "../misc/languages.js";
import {getSetting} from "../misc/settings.js";
import {getShopHistory} from "../misc/shopHistory.js";
import {skinNameAndEmoji, unknownItem} from "../misc/util.js";
import {accountKey, readUserJson} from "../valorant/accountSwitcher.js";
import {getUser} from "../valorant/auth.js";
import {getSkin} from "../valorant/cache.js";

const SHOPS_PER_PAGE = 5;
const MAX_FOUND = 20;
const MAX_QUERY = 100; // what is shown of it. someone can type thousands of characters

// when the shop of a day starts and ends, in seconds. Discord shows it in the time of each person: in America it starts the day before
const DAY = 24 * 60 * 60;
const startOf = (day) => Date.parse(`${day}T00:00:00Z`) / 1000;
const endOf = (day) => startOf(day) + DAY - 1;
const isNow = ({day, market}) => !market && startOf(day) * 1000 <= Date.now() && Date.now() <= endOf(day) * 1000;

// every saved shop and Night Market, the latest first: {day, market, skins: [{uuid, nmPrice, realPrice, percent}]}
const allShops = (puuid) => {
    const {days, nightMarkets} = getShopHistory(puuid);
    return [
        ...Object.entries(nightMarkets).map(([day, skins]) => ({day, market: true, skins})),
        ...Object.entries(days).map(([day, uuids]) => ({day, market: false, skins: uuids.map(uuid => ({uuid}))}))
    ].sort((a, b) => a.day < b.day ? 1 : a.day > b.day ? -1 : 0);
}

// the skins in the saved shops of this person, the latest first
export const skinsInHistory = (id) => {
    const user = getUser(id);
    return user ? [...new Set(allShops(user.puuid).flatMap(({skins}) => skins.map(({uuid}) => uuid)))] : [];
}

// matches: if they searched for something, the uuids of the skins it can be, and query is its name or what they typed
export const renderHistory = async (interaction, page = 0, query = null, matches = []) => {
    const {info} = s(interaction), id = interaction.user.id, user = getUser(id);
    if(!(config.shopHistoryDays > 0)) return {embeds: [basicEmbed(info.HISTORY_DISABLED)], components: []};

    const embeds = [];
    const shops = allShops(user.puuid), components = [], isSaving = getSetting(id, "saveShopHistory");
    if(!user.auth) {
        embeds.push(basicEmbed([info.SIGNED_OUT, isSaving && shops.length && info.HISTORY_PAUSED].filter(Boolean).join("\n")));
        components.push(new ActionRowBuilder().addComponents(signInButton(id)));
    }
    if(!isSaving) embeds.push(basicEmbed(info.HISTORY_OFF));

    if(query?.length > MAX_QUERY) query = query.slice(0, MAX_QUERY) + "...";
    const emoji = await VPEmoji(interaction);
    const skinLine = async ({uuid, nmPrice, realPrice, percent}) => {
        const skin = await getSkin(uuid) || unknownItem(interaction, uuid);
        const price = nmPrice ? `${priceDescription(emoji, nmPrice)} ~~${realPrice}~~ (-${percent}%)` : priceDescription(emoji, skin.price);
        return [await skinNameAndEmoji(skin, interaction.channel, interaction), price].filter(Boolean).join(" · ");
    }
    const dateOf = (shop) => shop.market ? info.HISTORY_NMARKET.f({t: endOf(shop.day)}) : info[isNow(shop) ? "HISTORY_NOW" : "HISTORY_SHOP"].f({t: startOf(shop.day)});
    const footer = isSaving && user.auth ? {text: info.HISTORY_HOW} : undefined; // otherwise they aren't being saved

    if(!shops.length) embeds.push(basicEmbed([info.HISTORY_EMPTY, isSaving && user.auth && info.HISTORY_EMPTY_NEXT].filter(Boolean).join("\n")));
    else if(query !== null) {
        const found = shops.flatMap(shop => shop.skins.filter(({uuid}) => matches.includes(uuid)).map(skin => ({shop, skin})));
        const lines = [];
        for(const {shop, skin} of found.slice(0, MAX_FOUND)) lines.push(`**${dateOf(shop)}**\n${await skinLine(skin)}`);
        if(found.length > MAX_FOUND) lines.push(info.MORE_ITEMS.f({n: found.length - MAX_FOUND}));
        embeds.push(found.length ? {title: info.HISTORY_FOUND.f({s: query}).slice(0, 256), description: lines.join("\n\n"), color: VAL_COLOR_1, footer}
            : {description: info.HISTORY_NOT_FOUND.f({s: query}), color: VAL_COLOR_1, footer});
    } else {
        const pages = Math.ceil(shops.length / SHOPS_PER_PAGE);
        if(page < 0) page = pages - 1;
        if(page >= pages) page = 0;

        const daily = shops.filter(shop => !shop.market);
        const texts = daily.length ? [info.HISTORY_COUNT.f({n: daily.length, t: startOf(daily.at(-1).day)})] : [];
        for(const shop of shops.slice(page * SHOPS_PER_PAGE, (page + 1) * SHOPS_PER_PAGE)) {
            texts.push([`**${dateOf(shop)}**`, ...await Promise.all(shop.skins.map(skinLine))].join("\n"));
        }
        embeds.push({title: info.HISTORY_TITLE, description: texts.join("\n\n"), color: VAL_COLOR_1, footer});
        if(pages > 1) components.push(pageButtons("changehistorypage", id, page, pages));
    }

    // not under a search, where it would look like it only deletes that skin.
    // it's the first of its row, where the question has the button that deletes nothing, in case they press twice
    if(shops.length && query === null) components.push(new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`deletehistory/ask/${accountKey(id, user.puuid)}`).setStyle(ButtonStyle.Danger).setLabel(info.HISTORY_DELETE_BUTTON)));
    components.push(...switchAccountButtons(interaction, "history"));
    return {embeds, components};
}

// like in the buttons to switch accounts, so that someone who hides their names still knows which one it is
export const historyAccountName = (interaction, {puuid, username}) => {
    const {info} = s(interaction), id = interaction.user.id;
    if(!getSetting(id, "hideIgn")) return username;
    return info.SWITCH_ACCOUNT_BUTTON.f({n: readUserJson(id).accounts.findIndex(account => account.puuid === puuid) + 1});
}

// whether they pressed a button of the question so soon that they can't have read it, e.g. by pressing twice. both times are from Discord
export const isTooSoon = (interaction) => interaction.createdTimestamp - interaction.message.createdTimestamp < 3000;

export const deleteHistoryConfirmation = (interaction, account) => {
    const {info} = s(interaction), id = interaction.user.id;
    const text = [info.HISTORY_DELETE_CONFIRM.f({u: historyAccountName(interaction, account)}), getSetting(id, "saveShopHistory") && info.HISTORY_DELETE_KEEPS];
    return {
        embeds: [basicEmbed(text.filter(Boolean).join("\n"))],
        // Discord scrolls down to this, so the last row is where the button that opened it was. a second press there has to be harmless
        components: [["yes", ButtonStyle.Danger, info.HISTORY_DELETE_YES], ["no", ButtonStyle.Secondary, info.HISTORY_DELETE_NO]].map(([step, style, label]) =>
            new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`deletehistory/${step}/${accountKey(id, account.puuid)}`).setStyle(style).setLabel(label)))
    };
}
