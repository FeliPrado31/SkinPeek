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

// the middle of the day, so that Discord shows the same date almost everywhere
const timestampOf = (day) => Date.parse(`${day}T12:00:00Z`) / 1000;

// every saved shop and Night Market, the latest first: {day, market, skins: [{uuid, nmPrice, realPrice, percent}]}
const allShops = (puuid) => {
    const {days, nightMarkets} = getShopHistory(puuid);
    return [
        ...Object.entries(nightMarkets).map(([day, skins]) => ({day, market: true, skins})),
        ...Object.entries(days).map(([day, uuids]) => ({day, market: false, skins: uuids.map(uuid => ({uuid}))}))
    ].sort((a, b) => a.day < b.day ? 1 : a.day > b.day ? -1 : 0);
}

// matches: if they searched for something, the uuids of the skins it can be, and query is what they typed
export const renderHistory = async (interaction, page = 0, query = null, matches = []) => {
    const {info} = s(interaction), id = interaction.user.id, user = getUser(id);
    if(!(config.shopHistoryDays > 0)) return {embeds: [basicEmbed(info.HISTORY_DISABLED)], components: []};

    const embeds = [], buttons = [];
    const shops = allShops(user.puuid), components = [], isSaving = getSetting(id, "saveShopHistory");
    if(!user.auth) {
        embeds.push(basicEmbed([info.SIGNED_OUT, isSaving && shops.length && info.HISTORY_PAUSED].filter(Boolean).join("\n")));
        buttons.push(signInButton(id));
    }
    if(!isSaving) embeds.push(basicEmbed(info.HISTORY_OFF));

    if(query?.length > MAX_QUERY) query = query.slice(0, MAX_QUERY) + "...";
    const emoji = await VPEmoji(interaction);
    const skinLine = async ({uuid, nmPrice, realPrice, percent}) => {
        const skin = await getSkin(uuid) || unknownItem(interaction, uuid);
        const price = nmPrice ? `${priceDescription(emoji, nmPrice)} ~~${realPrice}~~ (-${percent}%)` : priceDescription(emoji, skin.price);
        return [await skinNameAndEmoji(skin, interaction.channel, interaction), price].filter(Boolean).join(" · ");
    }
    const dateOf = ({day, market}) => market ? info.HISTORY_NMARKET.f({t: timestampOf(day)}) : `<t:${timestampOf(day)}:D>`;

    if(!shops.length) embeds.push(basicEmbed([info.HISTORY_EMPTY, isSaving && user.auth && info.HISTORY_EMPTY_NEXT].filter(Boolean).join("\n")));
    else if(query !== null) {
        const found = shops.flatMap(shop => shop.skins.filter(({uuid}) => matches.includes(uuid)).map(skin => ({shop, skin})));
        const lines = [];
        for(const {shop, skin} of found.slice(0, MAX_FOUND)) lines.push(`**${dateOf(shop)}**\n${await skinLine(skin)}`);
        if(found.length > MAX_FOUND) lines.push(info.MORE_ITEMS.f({n: found.length - MAX_FOUND}));
        embeds.push(found.length ? {title: info.HISTORY_FOUND.f({s: query}).slice(0, 256), description: lines.join("\n\n"), color: VAL_COLOR_1, footer: {text: info.HISTORY_HOW}}
            : {description: info.HISTORY_NOT_FOUND.f({s: query}), color: VAL_COLOR_1, footer: {text: info.HISTORY_HOW}});
    } else {
        const pages = Math.ceil(shops.length / SHOPS_PER_PAGE);
        if(page < 0) page = pages - 1;
        if(page >= pages) page = 0;

        const daily = shops.filter(shop => !shop.market);
        const texts = daily.length ? [info.HISTORY_COUNT.f({n: daily.length, t: timestampOf(daily.at(-1).day)})] : [];
        for(const shop of shops.slice(page * SHOPS_PER_PAGE, (page + 1) * SHOPS_PER_PAGE)) {
            texts.push([`**${dateOf(shop)}**`, ...await Promise.all(shop.skins.map(skinLine))].join("\n"));
        }
        embeds.push({title: info.HISTORY_TITLE, description: texts.join("\n\n"), color: VAL_COLOR_1, footer: {text: info.HISTORY_HOW}});
        if(pages > 1) components.push(pageButtons("changehistorypage", id, page, pages));
    }

    if(shops.length) buttons.push(new ButtonBuilder().setCustomId(`deletehistory/ask/${accountKey(id, user.puuid)}`).setStyle(ButtonStyle.Danger).setLabel(info.HISTORY_DELETE_BUTTON));
    if(buttons.length) components.push(new ActionRowBuilder().addComponents(buttons));
    components.push(...switchAccountButtons(interaction, "history"));
    return {embeds, components};
}

// like in the buttons to switch accounts, so that someone who hides their names still knows which one it is
export const historyAccountName = (interaction, {puuid, username}) => {
    const {info} = s(interaction), id = interaction.user.id;
    if(!getSetting(id, "hideIgn")) return username;
    return info.SWITCH_ACCOUNT_BUTTON.f({n: readUserJson(id).accounts.findIndex(account => account.puuid === puuid) + 1});
}

export const deleteHistoryConfirmation = (interaction, account) => {
    const {info} = s(interaction), id = interaction.user.id;
    const text = [info.HISTORY_DELETE_CONFIRM.f({u: historyAccountName(interaction, account)}), getSetting(id, "saveShopHistory") && info.HISTORY_DELETE_KEEPS, info.HISTORY_DELETE_IGNORE];
    return {
        embeds: [basicEmbed(text.filter(Boolean).join("\n"))],
        components: [new ActionRowBuilder().addComponents(new ButtonBuilder()
            .setCustomId(`deletehistory/yes/${accountKey(id, account.puuid)}`).setStyle(ButtonStyle.Danger).setLabel(info.HISTORY_DELETE_BUTTON))]
    };
}
