import {
    getBuddy,
    getBundle,
    getCard,
    getFlex,
    getSkin,
    getSkinFromSkinUuid,
    getSpray,
    getTitle,
    getWeapon,
    isNeverSold
} from "../valorant/cache.js";
import {alertItemName, getAlertItem} from "../valorant/skinGroups.js";
import {
    skinNameAndEmoji,
    itemTypes,
    removeAlertActionRow,
    removeAlertButton,
    fetchChannel, isDefaultSkin, WeaponTypeUuid, unknownItem
} from "../misc/util.js";
import config, {defaultConfig} from "../misc/config.js";
import {DEFAULT_VALORANT_LANG, valorantLanguage, l, s, hideUsername} from "../misc/languages.js";
import {ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, MessageFlags, StringSelectMenuBuilder, StringSelectMenuOptionBuilder} from "discord.js";
import {getStatsFor} from "../misc/stats.js";
import {getUser} from "../valorant/auth.js";
import {accountKey, readUserJson, removeDupeAccounts, updateAccount} from "../valorant/accountSwitcher.js";
import {getSetting, humanifyValue, settingIsVisible, settingName} from "../misc/settings.js";
import {VPEmoji} from "./emoji.js";
import {getOwnedSkins, worthLines} from "./worth.js";
import {getNextNightMarketTimestamp, isThereANM} from "../valorant/shop.js";

export const VAL_COLOR_1 = 0xFD4553;
export const VAL_COLOR_2 = 0x202225;
export const VAL_COLOR_3 = 0xEAEEB2;

const thumbnails = [
    "https://media.valorant-api.com/sprays/290565e7-4540-5764-31da-758846dc2a5a/fulltransparenticon.png",
    "https://media.valorant-api.com/sprays/31ba7f82-4fcb-4cbb-a719-06a3beef8603/fulltransparenticon.png",
    "https://media.valorant-api.com/sprays/fef66645-4e35-ff38-1b7c-799dd5fc7468/fulltransparenticon.png",
    "https://media.valorant-api.com/sprays/02f4c1db-46bb-a572-e830-0886edbb0981/fulltransparenticon.png",
    "https://media.valorant-api.com/sprays/40222bb5-4fce-9320-f4f1-95861df83c47/fulltransparenticon.png",
    "https://media.valorant-api.com/sprays/a7e1a9b6-4ab5-e6f7-e5fe-bc86f87b44ee/fulltransparenticon.png",
    "https://media.valorant-api.com/sprays/09786b0a-4c3e-5ba8-46ab-c49255620a5f/fulltransparenticon.png",
    "https://media.valorant-api.com/sprays/7b0e0c8d-4f91-2a76-19b9-079def2fa843/fulltransparenticon.png",
    "https://media.valorant-api.com/sprays/ea087a08-4b9f-bd0d-15a5-d3ba09c4c381/fulltransparenticon.png",
    "https://media.valorant-api.com/sprays/40ff9251-4c11-b729-1f27-088ee032e7ce/fulltransparenticon.png"
];

export const authFailureMessage = (interactionOrId, authResponse, message="AUTH_ERROR") => {
    const id = interactionOrId?.user?.id || interactionOrId;
    const tag = interactionOrId?.user?.tag || id;
    let embed;

    if(authResponse.maintenance) embed = basicEmbed(s(interactionOrId).error.MAINTENANCE);
    else if(authResponse.rateLimit) {
        console.log(`${tag} got rate-limited`);
        if(typeof authResponse.rateLimit === "number") embed = basicEmbed(s(interactionOrId).error.LOGIN_RATELIMIT_UNTIL.f({t: Math.ceil(authResponse.rateLimit / 1000)}));
        else embed = basicEmbed(s(interactionOrId).error.LOGIN_RATELIMIT);
    }
    else if(authResponse.temporary) embed = basicEmbed(s(interactionOrId).error.RIOT_UNAVAILABLE);
    else embed = basicEmbed(message);

    return {
        embeds: [embed],
        flags: MessageFlags.Ephemeral
    }
}

// where a skin is on sale and its price (see the format in alerts.js)
export const saleText = async ({uuid, type, expires, price, oldPrice, percent, bundle, isFreeWithBundle}, interaction, emoji) => {
    const {FOUND_IN_SHOP, FOUND_IN_NMARKET, FOUND_IN_BUNDLE} = s(interaction).info;
    const cost = priceDescription(emoji, price ?? (await getSkin(uuid))?.price);
    const where = type === "shop" ? FOUND_IN_SHOP.f({t: expires})
        : type === "nightMarket" ? FOUND_IN_NMARKET.f({t: expires})
        : FOUND_IN_BUNDLE.f({b: l((await getBundle(bundle) || unknownItem(interaction)).names, interaction), t: expires});
    return [cost && oldPrice ? `${cost} ~~${oldPrice}~~ (-${percent}%)` : cost, cost && isFreeWithBundle && s(interaction).info.FREE_WITH_BUNDLE, where].filter(Boolean).join("\n");
}

export const MAX_FOUND = 10; // what fits in the answer to /alert

// skin: also a group of skins. finds: what it already finds on sale
export const skinChosenEmbed = async (interaction, skin, finds = []) => {
    const channel = interaction.channel || await fetchChannel(interaction.channelId);
    let description = s(interaction).info.ALERT_SET.f({s: await alertItemName(skin, channel, interaction)});
    if(!skin.type && config.fetchSkinPrices && await isNeverSold(skin)) description += s(interaction).info.ALERT_BP_SKIN;
    else description += s(interaction).info.ALERT_WHERE;

    // today's shop may have been checked already, so the alert wouldn't arrive until the next time
    if(finds.length === 1 && finds[0].uuid === skin.uuid && finds[0].type === "shop") description += s(interaction).info.ALERT_IN_SHOP_NOW.f({t: finds[0].expires});
    else if(finds.length) {
        const emoji = await VPEmoji(interaction);
        description += s(interaction).info.ALERT_FOUND_NOW;
        for(const find of finds.slice(0, MAX_FOUND)) {
            const name = await skinNameAndEmoji(await getSkin(find.uuid) || unknownItem(interaction, find.uuid), channel, interaction);
            description += `\n\n**${name}**\n${await saleText(find, interaction, emoji)}`;
        }
        if(finds.length > MAX_FOUND) description += "\n\n" + s(interaction).info.MORE_ITEMS.f({n: finds.length - MAX_FOUND});
    }

    return {
        description: description,
        color: VAL_COLOR_1,
        thumbnail: image(skin.icon)
    }
}

// adds the notice of the bot's owner, if there is one
const addNotice = (embeds, user) => {
    // users shouldn't see the same notice twice
    if(!config.notice || !user || config.onlyShowNoticeOnce && user.lastNoticeSeen === config.notice) return;

    try {
        // the notice can either be just a simple string, or a raw JSON embed data object
        if(typeof config.notice === "string" && !config.notice.startsWith('{')) embeds.push(basicEmbed(config.notice));
        else embeds.push(EmbedBuilder.from(typeof config.notice === "string" ? JSON.parse(config.notice) : config.notice).toJSON());
    } catch(e) {
        return console.error("The notice in the config is not valid!", e);
    }

    updateAccount(user.id, user.puuid, account => account.lastNoticeSeen = config.notice);
}

// the session can be closed while a shop that was already saved is being shown
const isSignedOut = (user) => {
    const current = user && getUser(user);
    return Boolean(current) && !current.auth;
}

export const renderOffers = async (shop, interaction, valorantUser, VPemoji, otherId=null) => {
    const forOtherUser = otherId && otherId !== interaction.user.id;
    const otherUserMention = `<@${otherId}>`;
    const targetId = forOtherUser ? otherId : interaction?.user?.id;

    if(!shop.success) {
        let errorText;

        if(forOtherUser) errorText = s(interaction).error.AUTH_ERROR_SHOP_OTHER.f({u: otherUserMention});
        else errorText = s(interaction).error.AUTH_ERROR_SHOP;

        return authFailureMessage(interaction, shop, errorText);
    }

    let headerText;
    if(forOtherUser) {
        const json = readUserJson(otherId);

        let usernameText = otherUserMention;
        if(json.accounts.length > 1) usernameText += ' ' + s(interaction).info.SWITCH_ACCOUNT_BUTTON.f({n: json.currentAccount});

        headerText = s(interaction).info.SHOP_HEADER.f({u: usernameText, t: shop.expires});
    }
    else headerText = s(interaction).info.SHOP_HEADER.f({u: valorantUser.username, t: shop.expires}, interaction);

    const embeds = [headerEmbed(headerText)];

    // the daily shop doesn't sign in only for this, because nobody would see that the session was closed
    const owned = forOtherUser ? null : await getOwnedSkins(valorantUser, Boolean(interaction.user));
    if(!forOtherUser && interaction.user && isSignedOut(valorantUser)) return authFailureMessage(interaction, {success: false}, s(interaction).error.AUTH_ERROR_SHOP);

    let mentionsNightMarket = false;
    for(const uuid of shop.offers) {
        const skin = await getSkin(uuid);
        const price = skin && isDefaultSkin(skin) ? "0" : skin?.price; // force render price for defaults
        const embed = await skinEmbed(uuid, price, interaction, VPemoji);
        const lines = await worthLines(skin, owned, interaction);
        mentionsNightMarket ||= lines.some(line => line.includes("🌙"));
        embed.description = [embed.description, ...lines].filter(Boolean).join("\n");
        embeds.push(embed);
    }
    if(mentionsNightMarket) embeds.push(basicEmbed(`-# ${s(interaction).info.WORTH_NMARKET_IS}`)); // once, not under each skin

    addNotice(embeds, valorantUser);

    let components;
    if(forOtherUser && !getSetting(otherId, "othersCanUseAccountButtons")) {
        components = null;
    } else {
        components = switchAccountButtons(interaction, "shop", true, "daily", targetId);
    }

    const levels = await getSkinLevels(shop.offers, interaction);
    if(levels) components === null ? components = [levels] : components.unshift(levels)

    return {
        embeds, components
    };
}

export const renderAccessoryOffers = async (shop, interaction, valorantUser, KCemoji, id=interaction?.user?.id) => {
    if(shop.success && !shop.accessory) shop = {success: false, temporary: true}; // Riot sent the skins without the accessories

    if(!shop.success) {
        let errorText = s(interaction).error.AUTH_ERROR_SHOP;

        return authFailureMessage(interaction, shop, errorText);
    }

    const forOtherUser = id && id !== interaction.user.id;
    const otherUserMention = `<@${id}>`;

    let headerText;
    if(forOtherUser) {
        const json = readUserJson(id);

        let usernameText = otherUserMention;
        if(json.accounts.length > 1) usernameText += ' ' + s(interaction).info.SWITCH_ACCOUNT_BUTTON.f({n: json.currentAccount});

        headerText = s(interaction).info.ACCESSORY_SHOP_HEADER.f({ u: usernameText, t: shop.accessory.expires });
    }
    else headerText = s(interaction).info.ACCESSORY_SHOP_HEADER.f({ u: valorantUser.username, t: shop.accessory.expires }, interaction);

    const embeds = [headerEmbed(headerText)];
    for (const offer of shop.accessory.offers) {
        for (const reward of offer.rewards){
            
            switch (reward.ItemTypeID) {
                case "d5f120f8-ff8c-4aac-92ea-f2b5acbe9475": //sprays
                    embeds.push(await sprayEmbed(reward.ItemID, offer.cost, interaction, KCemoji))
                    break;
                case "dd3bf334-87f3-40bd-b043-682a57a8dc3a": //gun buddies
                    embeds.push(await buddyEmbed(reward.ItemID, offer.cost, interaction, KCemoji))
                    break;
                case "3f296c07-64c3-494c-923b-fe692a4fa1bd": //cards
                    embeds.push(await cardEmbed(reward.ItemID, offer.cost, interaction, KCemoji))
                    break;
                case "de7caa6b-adf7-4588-bbd1-143831e786c6": //titles
                    embeds.push(await titleEmbed(reward.ItemID, offer.cost, interaction, KCemoji))
                    break;
                case itemTypes.FLEX:
                    embeds.push(await flexEmbed(reward.ItemID, offer.cost, interaction, KCemoji))
                    break;
                default:
                    console.error(`Unknown item type in the accessory shop: ${reward.ItemTypeID}`);
                    embeds.push({...basicEmbed(priceDescription(KCemoji, offer.cost)), title: s(interaction).info.UNKNOWN_ITEM});
            }
        }
    }

    // leave a little message if the accessory shop is empty (i.e. they have every single accessory in the game)
    if(shop.accessory.offers.length === 0) {
        embeds.push(basicEmbed(s(interaction).info.NO_MORE_ACCESSORIES));
    }

    addNotice(embeds, valorantUser);

    let components = switchAccountButtons(interaction, "accessoryshop", true, "accessory", id);

    return {
        embeds, components
    };
}

export const getSkinLevels = async (offers, interaction, nightmarket = false) => {
    const skinSelector = new StringSelectMenuBuilder()
        .setCustomId("select-skin-with-level")
        .setPlaceholder(s(interaction).info.SELECT_SKIN_WITH_LEVEL)

    for (const uuid of offers) {
        let skin = await getSkin(nightmarket ? uuid.uuid : uuid);
        if(!skin) continue;

        for (let i = 0; i < skin.levels.length; i++) {
            const level = skin.levels[i];
            if(level.streamedVideo){
                skinSelector.addOptions(
                    new StringSelectMenuOptionBuilder()
                        .setLabel(`${l(skin.names, interaction)}`)
                        .setValue(`${skin.uuid}`)
                )
                break;
            }
        }
    }

    if(skinSelector.options.length===0) return false;
    return new ActionRowBuilder().addComponents(skinSelector);
}

export const renderBundles = async (bundles, interaction, VPemoji) => {
    if(!bundles.success) return authFailureMessage(interaction, bundles, s(interaction).error.AUTH_ERROR_BUNDLES);

    // the list has the names and images, and the shop has when they expire
    bundles = await Promise.all(bundles.bundles.map(async ({uuid, expires}) => ({...await getBundle(uuid) || unknownItem(interaction), expires})));

    if(bundles.length === 0) return {embeds: [basicEmbed(s(interaction).info.NO_BUNDLES)]};

    if(bundles.length === 1) {
        const [bundle] = bundles;

        const renderedBundle = await renderBundle(bundle, interaction, VPemoji, false);
        const titleEmbed = renderedBundle.embeds[0];
        titleEmbed.title = s(interaction).info.BUNDLE_HEADER.f({b: titleEmbed.title});
        titleEmbed.description += ` *(${s(interaction).info.EXPIRES.f({t: bundle.expires})})*`;

        return renderedBundle;
    }

    const embeds = [{
        title: s(interaction).info.BUNDLES_HEADER,
        description: s(interaction).info.BUNDLES_HEADER_DESC,
        color: VAL_COLOR_1
    }];

    const buttons = [];

    for(const bundle of bundles) {
        const subName = bundle.subNames ? l(bundle.subNames, interaction) + "\n" : "";
        const slantedDescription = bundle.descriptions ? "*" + l(bundle.descriptions, interaction) + "*\n" : "";
        const embed = {
            title: s(interaction).info.BUNDLE_NAME.f({b: l(bundle.names, interaction)}),
            description: `${subName}${slantedDescription}${bundlePrice(bundle, interaction, VPemoji)} - ${s(interaction).info.EXPIRES.f({t:bundle.expires})}`,
            color: VAL_COLOR_2,
            thumbnail: image(bundle.icon)
        };
        embeds.push(embed);

        if(bundle.uuid && buttons.length < 5) {
            buttons.push(new ButtonBuilder().setCustomId(`viewbundle/${interaction.user.id}/${bundle.uuid}`).setStyle(ButtonStyle.Primary).setLabel(l(bundle.names, interaction).slice(0, 80)).setEmoji("🔎"));
        }
    }

    return {
        embeds: embeds,
        components: buttons.length ? [new ActionRowBuilder().addComponents(...buttons)] : []
    };
}

const bundlePrice = ({price, basePrice}, interaction, emoji) => {
    if(typeof price !== "number") return `**${s(interaction).info.SKIN_PRICE_UNKNOWN}**`;
    if(price === 0) return `${emoji} **${s(interaction).info.FREE}**`;
    return `${emoji} **${price}**` + (basePrice && basePrice !== price ? ` ~~${basePrice}~~` : "");
}

export const renderBundle = async (bundle, interaction, emoji, includeExpires=true) => {
    const subName = bundle.subNames ? l(bundle.subNames, interaction) + "\n" : "";
    const slantedDescription = bundle.descriptions ? "*" + l(bundle.descriptions, interaction) + "*\n" : "";
    const UnixStamp = bundle.last_seen / 1000 ? `\n_${s(interaction).info.BUNDLE_RELEASED.f({t: Math.round(bundle.last_seen / 1000)})}_\n` : "";

    if(!bundle.items) return {embeds: [{
        title: s(interaction).info.BUNDLE_NAME.f({b: l(bundle.names, interaction)}),
        description: `${subName}${slantedDescription}\n${s(interaction).info.NO_BUNDLE_DATA}`,
        color: VAL_COLOR_1,
        image: image(bundle.icon)
    }]};

    const bundleTitleEmbed = {
        title: s(interaction).info.BUNDLE_NAME.f({b: l(bundle.names, interaction)}),
        description: `${subName}${slantedDescription}${UnixStamp}${bundlePrice(bundle, interaction, emoji)}`,
        color: VAL_COLOR_3,
        image: image(bundle.icon)
    }

    if(includeExpires && bundle.expires) bundleTitleEmbed.description += ` (${(bundle.expires > Date.now() / 1000 ? 
        s(interaction).info.EXPIRES : s(interaction).info.EXPIRED).f({t: bundle.expires})})`;

    const itemEmbeds = await renderBundleItems(bundle, interaction, emoji);
    const levels = await getSkinLevels(bundle.items.map(i=>i.uuid), interaction);
    return levels ? {embeds: [bundleTitleEmbed, ...itemEmbeds], components: [levels]} : {embeds: [bundleTitleEmbed, ...itemEmbeds], components: []};
}

export const renderNightMarket = async (market, interaction, targetId, emoji) => {
    if(!market.success) return authFailureMessage(interaction, market, s(interaction).error.AUTH_ERROR_NMARKET);

    if(!market.offers) {
        const nextNightMarketTimestamp = await getNextNightMarketTimestamp();
        const text = nextNightMarketTimestamp ? s(interaction).error.NO_NMARKET_WITH_DATE.f({t: nextNightMarketTimestamp}) : s(interaction).error.NO_NMARKET;
        return {embeds: [basicEmbed(text)]};
    }

    const header = s(interaction).info.NMARKET_HEADER;
    const embeds = [{
        description: targetId === interaction.user.id
            ? header.f({u: getUser(targetId).username, t: market.expires}, interaction)
            : header.f({u: `<@${targetId}>`, t: market.expires}),
        color: VAL_COLOR_3
    }];

    const user = targetId === interaction.user.id ? getUser(targetId) : null;
    const owned = user && await getOwnedSkins(user);
    if(user && isSignedOut(user)) return authFailureMessage(interaction, {success: false}, s(interaction).error.AUTH_ERROR_NMARKET);

    for(const offer of market.offers) {
        const embed = await skinEmbed(offer.uuid, null, interaction, emoji);
        embed.description = [`${emoji} **${offer.nmPrice}**\n${emoji} ~~${offer.realPrice}~~ (-${offer.percent}%)`,
            ...await worthLines(await getSkin(offer.uuid), owned, interaction, true)].join("\n");

        embeds.push(embed);
    }
    
    const components = switchAccountButtons(interaction, "nm", true, false, targetId);

    const levels = await getSkinLevels(market.offers, interaction, true);
    if(levels) components.unshift(levels);
    return {
        embeds, components
    };
}

export const renderBattlepass = async (battlepass, targetlevel, interaction, targetId=interaction.user.id) => {
    if(!battlepass.success) {
        if(battlepass.unavailable) return {embeds: [basicEmbed(s(interaction).battlepass.UNAVAILABLE)]};
        return authFailureMessage(interaction, battlepass, s(interaction).error.AUTH_ERROR_BPASS);
    }

    const strings = s(interaction).battlepass;
    const rewardTypes = {
        EquippableSkinLevel: strings.SKIN,
        EquippableCharmLevel: strings.GUN_BUDDY,
        PlayerCard: strings.CARD,
        Currency: strings.CURRENCY,
        Spray: strings.SPRAY,
        Title: strings.TITLE,
        Totem: strings.FLEX
    };
    const user = getUser(targetId);

    const forOtherUser = targetId !== interaction.user.id;

    let embeds = []
    if(battlepass.bpdata.progressionLevelReached < 55) {
        const otherUserMention = `<@${targetId}>`;

        let headerText;
        if(forOtherUser) {
            const json = readUserJson(targetId);
    
            let usernameText = otherUserMention;
            if(json.accounts.length > 1) usernameText += ' ' + s(interaction).info.SWITCH_ACCOUNT_BUTTON.f({n: json.currentAccount});

            headerText = s(interaction).battlepass.TIER_HEADER.f({u: usernameText})
        }
        else headerText = s(interaction).battlepass.TIER_HEADER.f({u: user.username}, interaction)

        embeds.push({
            title: s(interaction).battlepass.CALCULATIONS_TITLE,
            thumbnail: {url: thumbnails[Math.floor(Math.random()*thumbnails.length)]},
            description: `${headerText}\n${createProgressBar(battlepass.nextReward.XP, battlepass.bpdata.progressionTowardsNextLevel, battlepass.bpdata.progressionLevelReached)}\n${strings.TOTAL_ROW}: **${battlepass.totalxp}**`,
            color: VAL_COLOR_1,
            fields: [
                {
                    "name": s(interaction).battlepass.GENERAL_COL,
                    "value": `${s(interaction).battlepass.LVLUP_ROW}\n${s(interaction).battlepass.TIER50_ROW.f({t: targetlevel})}\n${s(interaction).battlepass.WEEKLY_LEFT_ROW}`,
                    "inline": true
                },
                {
                    "name": s(interaction).battlepass.XP_COL,
                    "value": `\`${battlepass.xpneeded}\`\n\`${battlepass.totalxpneeded}\`\n\`${battlepass.weeklyxp}\``,
                    "inline": true
                }
            ],
            footer: {
                text: battlepass.battlepassPurchased && !forOtherUser ? s(interaction).battlepass.BP_PURCHASED : ""
            }
        },
        {
            title: s(interaction).battlepass.GAMES_HEADER,
            color: VAL_COLOR_1,
            fields: [
                {
                    "name": s(interaction).battlepass.GAMEMODE_COL,
                    "value": `${s(interaction).battlepass.SPIKERUSH_ROW}\n${s(interaction).battlepass.NORMAL_ROW}\n`,
                    "inline": true
                },
                {
                    "name": "#",
                    "value": `\`${battlepass.spikerushneeded}\`\n\`${battlepass.normalneeded}\``,
                    "inline": true
                },
                {
                    "name": s(interaction).battlepass.INCL_WEEKLIES_COL,
                    "value": `\`${battlepass.spikerushneededwithweeklies}\`\n\`${battlepass.normalneededwithweeklies}\``,
                    "inline": true
                }
            ],
            footer: {
                text: s(interaction).battlepass.ACT_END.f({d: battlepass.season_days_left})
            }
        },
        {
            title: s(interaction).battlepass.XP_HEADER,
            color: VAL_COLOR_1,
            fields: [
                {
                    "name": s(interaction).battlepass.AVERAGE_COL,
                    "value": `${s(interaction).battlepass.DAILY_XP_ROW}\n${s(interaction).battlepass.WEEKLY_XP_ROW}`,
                    "inline": true
                },
                {
                    "name": s(interaction).battlepass.XP_COL,
                    "value": `\`${battlepass.dailyxpneeded}\`\n\`${battlepass.weeklyxpneeded}\``,
                    "inline": true
                },
                {
                    "name": s(interaction).battlepass.INCL_WEEKLIES_COL,
                    "value": `\`${battlepass.dailyxpneededwithweeklies}\`\n\`${battlepass.weeklyxpneededwithweeklies}\``,
                    "inline": true
                }
            ]
        },
        {
            title: s(interaction).battlepass.NEXT_BP_REWARD,
            color: VAL_COLOR_1,
            fields: [
                {
                    "name": `**${s(interaction).battlepass.TYPE}:** ${rewardTypes[battlepass.nextReward.rewardType] || strings.OTHER}`,
                    "value": `**${s(interaction).battlepass.REWARD}:** ${battlepass.nextReward.rewardName}\n**${s(interaction).battlepass.XP_COL}:** ${battlepass.bpdata.progressionTowardsNextLevel.toLocaleString("en-US")} / ${(battlepass.nextReward.XP || 0).toLocaleString("en-US")}`,
                    "inline": true
                },
            ],
            thumbnail: image(battlepass.nextReward.rewardIcon),
        });
    } else {
        embeds.push({
            description: s(interaction).battlepass.FINISHED,
            color: VAL_COLOR_1,
        })
    }

    const components = switchAccountButtons(interaction, "bp", false, false, targetId);

    return {embeds, components};
}

const renderBundleItems = async (bundle, interaction, VPemojiString) => {
    if(!bundle.items) return [];

    const priorities = {};
    priorities[itemTypes.SKIN] = 5;
    priorities[itemTypes.BUDDY] = 4;
    priorities[itemTypes.SPRAY] = 3;
    priorities[itemTypes.CARD] = 2;
    priorities[itemTypes.TITLE] = 1;

    const items = bundle.items.sort((a, b) => priorities[b.type] - priorities[a.type]);

    const embeds = [];
    for(const item of items) {
        const embed = await bundleItemEmbed(item, interaction, VPemojiString);

        if(item.amount !== 1) embed.title = `${item.amount}x ${embed.title}`;
        if(item.basePrice && item.price !== item.basePrice) {
            embed.description = `${VPemojiString} **${item.price || s(interaction).info.FREE}** ~~${item.basePrice}~~`;
            if(item.type === itemTypes.TITLE && item.item) embed.description = "`" + l(item.item.text, interaction) + "`\n\n" + embed.description
        }

        embeds.push(embed);
    }

    // discord has a limit of 10 embeds (9 if we count the bundle title)
    if(embeds.length > 9) {
        embeds.length = 8;
        embeds.push(basicEmbed(s(interaction).info.MORE_ITEMS.f({n: items.length - 8})));
    }

    return embeds;
}

const bundleItemEmbed = async (item, interaction, VPemojiString) => {
    switch(item.type) {
        case itemTypes.SKIN: return skinEmbed(item.uuid, item.price, interaction, VPemojiString);
        case itemTypes.BUDDY: return buddyEmbed(item.uuid, item.price, interaction, VPemojiString);
        case itemTypes.CARD: return cardEmbed(item.uuid, item.price, interaction, VPemojiString);
        case itemTypes.SPRAY: return sprayEmbed(item.uuid, item.price, interaction, VPemojiString);
        case itemTypes.TITLE: return titleEmbed(item.uuid, item.price, interaction, VPemojiString);
        case itemTypes.FLEX: return flexEmbed(item.uuid, item.price, interaction, VPemojiString);
        default: return basicEmbed(s(interaction).error.UNKNOWN_ITEM_TYPE.f({t: item.type}));
    }
}

export const skinEmbed = async (uuid, price, interactionOrId, VPemojiString, channel = null) => {
    const skin = await getSkin(uuid) || unknownItem(interactionOrId, uuid);
    const colorMap = {
      '0cebb8be-46d7-c12a-d306-e9907bfc5a25': 0x009984,
      'e046854e-406c-37f4-6607-19a9ba8426fc': 0xf99358,
      '60bca009-4182-7998-dee7-b8a2558dc369': 0xd1538c,
      '12683d76-48d7-84a3-4e09-6985794f0445': 0x5a9fe1,
      '411e4a55-4e59-7757-41f0-86a53f101bb5': 0xf9d563
    };

    const color = colorMap[skin.rarity] || 0x000000; // default to black
    return {
        title: await skinNameAndEmoji(skin, interactionOrId.channel || channel, interactionOrId),
        url: config.linkItemImage ? skin.icon : null,
        description: priceDescription(VPemojiString, price),
        color: color,
        thumbnail: image(skin.icon)
    };
}

const buddyEmbed = async (uuid, price, locale, emojiString) => {
    const buddy = await getBuddy(uuid) || unknownItem(locale, uuid);
    return {
        title: l(buddy.names, locale),
        url: config.linkItemImage ? buddy.icon : null,
        description: priceDescription(emojiString, price),
        color: VAL_COLOR_2,
        thumbnail: image(buddy.icon)
    }
}

const cardEmbed = async (uuid, price, locale, emojiString) => {
    const card = await getCard(uuid) || unknownItem(locale, uuid);
    return {
        title: l(card.names, locale),
        url: config.linkItemImage ? card.icons.large : null,
        description: priceDescription(emojiString, price),
        color: VAL_COLOR_2,
        thumbnail: image(card.icons.large)
    }
}

const sprayEmbed = async (uuid, price, locale, emojiString) => {
    const spray = await getSpray(uuid) || unknownItem(locale, uuid);
    return {
        title: l(spray.names, locale),
        url: config.linkItemImage ? spray.icon : null,
        description: priceDescription(emojiString, price),
        color: VAL_COLOR_2,
        thumbnail: image(spray.icon)
    }
}

const titleEmbed = async (uuid, price, locale, emojiString) => {
    const title = await getTitle(uuid) || unknownItem(locale, uuid);
    return {
        title: l(title.names, locale),
        description: (title.text ? "`" + l(title.text, locale) + "`\n\n" : "") + (priceDescription(emojiString, price) || ""),
        color: VAL_COLOR_2,
    }
}

const flexEmbed = async (uuid, price, locale, emojiString) => {
    const flex = await getFlex(uuid) || unknownItem(locale, uuid);
    return {
        title: l(flex.names, locale),
        url: config.linkItemImage ? flex.icon : null,
        description: priceDescription(emojiString, price),
        color: VAL_COLOR_2,
        thumbnail: image(flex.icon)
    }
}

const weaponName = (weapon, interaction) => weapon ? l(weapon.names, interaction) : s(interaction).info.UNKNOWN_ITEM;

const priceOrReason = async (skin, interaction, emoji) => {
    if(skin.price) return `${emoji} ${skin.price}`;
    if(!config.fetchSkinPrices) return s(interaction).info.SKIN_PRICES_HIDDEN;
    return skin.uuid && await isNeverSold(skin) ? s(interaction).info.SKIN_NOT_FOR_SALE : s(interaction).info.SKIN_PRICE_UNKNOWN;
}

export const skinCollectionSingleEmbed = async (interaction, id, user, {loadout, favorites}) => {
    const someoneElseUsedCommand = interaction.message ?
        interaction.message.interactionMetadata && interaction.message.interactionMetadata.user.id !== user.id :
        interaction.user.id !== user.id;

    let totalValue = 0, unknownPrices = 0;
    const skinsUuid = [];
    const createField = async (weaponUuid, inline=true) => {
        const weapon = await getWeapon(weaponUuid);
        const skinUuid = loadout.Guns.find(gun => gun.ID === weaponUuid)?.SkinID
        if(!skinUuid) return {
            name: weaponName(weapon, interaction),
            value: s(interaction).info.NO_EQUIPPED_SKIN,
            inline: inline
        }
        const skin = await getSkinFromSkinUuid(skinUuid) || unknownItem(interaction);
        if(skin.uuid) skinsUuid.push(skin.uuid);
        if(skin.price) totalValue += skin.price;
        else if(!skin.uuid || !await isNeverSold(skin)) unknownPrices++;

        const starEmoji = favorites.FavoritedContent[skin.skinUuid] ? "⭐ " : "";
        return {
            name: weaponName(weapon, interaction),
            value: `${starEmoji}${await skinNameAndEmoji(skin, interaction.channel, interaction)}`,
            inline: inline
        }
    }

    const emptyField = {
        name: "\u200b",
        value: "\u200b",
        inline: true
    }

    const fields = [
        await createField(WeaponTypeUuid.Vandal),
        await createField(WeaponTypeUuid.Phantom),
        await createField(WeaponTypeUuid.Operator),

        await createField(WeaponTypeUuid.Knife),
        await createField(WeaponTypeUuid.Sheriff),
        await createField(WeaponTypeUuid.Spectre),

        await createField(WeaponTypeUuid.Classic),
        await createField(WeaponTypeUuid.Ghost),
        await createField(WeaponTypeUuid.Frenzy),

        await createField(WeaponTypeUuid.Bulldog),
        await createField(WeaponTypeUuid.Guardian),
        await createField(WeaponTypeUuid.Marshal),

        await createField(WeaponTypeUuid.Outlaw),

        await createField(WeaponTypeUuid.Stinger),
        await createField(WeaponTypeUuid.Ares),
        await createField(WeaponTypeUuid.Odin),

        await createField(WeaponTypeUuid.Shorty),
        await createField(WeaponTypeUuid.Bucky),
        await createField(WeaponTypeUuid.Judge),

        await createField(WeaponTypeUuid.Bandit),
        await createField(WeaponTypeUuid.Warden),
    ]

    const emoji = await VPEmoji(interaction);
    fields.push(emptyField, {
        name: s(interaction).info.COLLECTION_VALUE,
        value: `${emoji} ${totalValue}` + (unknownPrices ? `\n*${s(interaction).info.COLLECTION_UNKNOWN_PRICES.f({n: unknownPrices})}*` : ""),
        inline: true
    }, emptyField);

    let usernameText;
    if(someoneElseUsedCommand) {
        usernameText = `<@${id}>`;

        const json = readUserJson(id);
        if(json.accounts.length > 1) usernameText += ' ' + s(interaction).info.SWITCH_ACCOUNT_BUTTON.f({n: json.currentAccount});
    }
    else usernameText = user.username;


    const embed = {
        description: s(interaction).info.COLLECTION_HEADER.f({u: usernameText}, id),
        color: VAL_COLOR_1,
        fields: fields
    }

    const components = [new ActionRowBuilder().addComponents(collectionSwitchEmbedButton(interaction, true, id)),]
    if(!someoneElseUsedCommand) components.push(...switchAccountButtons(interaction, "cl", false, false, id))
    
    const levels = await getSkinLevels(skinsUuid, interaction);
    if(levels) components.unshift(levels);

    return {
        embeds: [embed],
        components: components
    }
}

export const skinCollectionPageEmbed = async (interaction, id, user, {loadout, favorites}, pageIndex=0) => {
    const someoneElseUsedCommand = interaction.message ?
        interaction.message.interactionMetadata && interaction.message.interactionMetadata.user.id !== user.id :
        interaction.user.id !== user.id;

    const emoji = await VPEmoji(interaction);

    const createEmbed = async (weaponUuid) => {
        const weapon = await getWeapon(weaponUuid);
        const skinUuid = loadout.Guns.find(gun => gun.ID === weaponUuid)?.SkinID
        if(!skinUuid) return {
            title: weaponName(weapon, interaction),
            description: s(interaction).info.NO_EQUIPPED_SKIN,
            color: VAL_COLOR_1,
        }
        const skin = await getSkinFromSkinUuid(skinUuid) || unknownItem(interaction);

        const starEmoji = favorites.FavoritedContent[skin.skinUuid] ? " ⭐" : "";
        return {
            title: weaponName(weapon, interaction),
            description: `**${await skinNameAndEmoji(skin, interaction.channel, interaction)}**${starEmoji}\n${await priceOrReason(skin, interaction, emoji)}`,
            color: VAL_COLOR_2,
            thumbnail: image(skin.icon)
        }
    }

    const pages = [
        [WeaponTypeUuid.Vandal, WeaponTypeUuid.Phantom, WeaponTypeUuid.Operator, WeaponTypeUuid.Outlaw, WeaponTypeUuid.Knife],
        [WeaponTypeUuid.Classic, WeaponTypeUuid.Sheriff, WeaponTypeUuid.Spectre, WeaponTypeUuid.Marshal],
        [WeaponTypeUuid.Frenzy, WeaponTypeUuid.Ghost, WeaponTypeUuid.Bandit, WeaponTypeUuid.Bulldog, WeaponTypeUuid.Guardian],
        [WeaponTypeUuid.Shorty, WeaponTypeUuid.Bucky, WeaponTypeUuid.Judge],
        [WeaponTypeUuid.Stinger, WeaponTypeUuid.Ares, WeaponTypeUuid.Odin, WeaponTypeUuid.Warden],
    ];

    if(pageIndex < 0) pageIndex = pages.length - 1;
    if(pageIndex >= pages.length) pageIndex = 0;

    let usernameText;
    if(someoneElseUsedCommand) {
        usernameText = `<@${id}>`;

        const json = readUserJson(id);
        if(json.accounts.length > 1) usernameText += ' ' + s(interaction).info.SWITCH_ACCOUNT_BUTTON.f({n: json.currentAccount});
    }
    else usernameText = user.username;

    const embeds = [basicEmbed(s(interaction).info.COLLECTION_HEADER.f({u: usernameText}, id))];
    for(const weapon of pages[pageIndex]) {
        embeds.push(await createEmbed(weapon));
    }

    const firstRowButtons = [collectionSwitchEmbedButton(interaction, false, id)];
    firstRowButtons.push(...(pageButtons("clpage", id, pageIndex, pages.length).components))

    const components = [new ActionRowBuilder().setComponents(...firstRowButtons)]
    if(!someoneElseUsedCommand) components.push(...switchAccountButtons(interaction, "cl", false, false, id));

    return {embeds, components}
}

const collectionSwitchEmbedButton = (interaction, switchToPage, id) => {
    const label = s(interaction).info[switchToPage ? "COLLECTION_VIEW_IMAGES" : "COLLECTION_VIEW_ALL"];
    const customId = `clswitch/${switchToPage ? "p" : "s"}/${id}`;
    return new ButtonBuilder().setEmoji('🔍').setLabel(label).setStyle(ButtonStyle.Primary).setCustomId(customId);
}

export const collectionOfWeaponEmbed = async (interaction, id, user, weaponTypeUuid, skins, pageIndex=0) => {
    const someoneElseUsedCommand = interaction.message ?
        interaction.message.interactionMetadata && interaction.message.interactionMetadata.user.id !== user.id :
        interaction.user.id !== user.id;

    const emoji = await VPEmoji(interaction);

    let usernameText;
    if(someoneElseUsedCommand) {
        usernameText = `<@${id}>`;

        const json = readUserJson(id);
        if(json.accounts.length > 1) usernameText += ' ' + s(interaction).info.SWITCH_ACCOUNT_BUTTON.f({n: json.currentAccount});
    }
    else usernameText = user.username;

    // note: some of these are null for some reason
    const skinsData = await Promise.all(skins.map(skinUuid => getSkin(skinUuid, false)));
    const filteredSkins = skinsData.filter(skin => skin?.weapon === weaponTypeUuid);
    filteredSkins.sort((a, b) => { // sort by price, then rarity
        const priceDiff = (b.price || 0) - (a.price || 0);
        if(priceDiff !== 0) return priceDiff;

        const rarityOrder = [
            "12683d76-48d7-84a3-4e09-6985794f0445", // select
            "0cebb8be-46d7-c12a-d306-e9907bfc5a25", // deluxe
            "60bca009-4182-7998-dee7-b8a2558dc369", // premium
            "411e4a55-4e59-7757-41f0-86a53f101bb5", // ultra
            "e046854e-406c-37f4-6607-19a9ba8426fc", // exclusive
        ];
        return rarityOrder.indexOf(b.rarity) - rarityOrder.indexOf(a.rarity);
    });

    const embedsPerPage = 5;
    const maxPages = Math.max(1, Math.ceil(filteredSkins.length / embedsPerPage));

    if(pageIndex < 0) pageIndex = maxPages - 1;
    if(pageIndex >= maxPages) pageIndex = 0;

    const weapon = await getWeapon(weaponTypeUuid);
    const embeds = [basicEmbed(s(interaction).info.COLLECTION_WEAPON_HEADER.f({u: usernameText, w: weaponName(weapon, interaction), p: pageIndex + 1, t: maxPages}, id))];
    const skinEmbed = async (skin) => ({
        title: await skinNameAndEmoji(skin, interaction.channel, interaction),
        description: `${await priceOrReason(skin, interaction, emoji)}`,
        color: VAL_COLOR_2,
        thumbnail: image(skin.icon)
    })
    if(filteredSkins.length === 0) {
        embeds.push(secondaryEmbed(s(interaction).info.NO_SKINS_FOR_WEAPON));
        const skin = weapon && await getSkinFromSkinUuid(weapon.defaultSkinUuid);
        if(skin) embeds.push(await skinEmbed(skin));
    }
    else for(const skin of filteredSkins.slice(pageIndex * embedsPerPage, (pageIndex + 1) * embedsPerPage)) {
        embeds.push(await skinEmbed(skin));
    }

    const weaponTypeIndex = Object.values(WeaponTypeUuid).indexOf(weaponTypeUuid);

    const actionRows = [];
    if(maxPages > 1) actionRows.push(pageButtons(`clwpage/${weaponTypeIndex}`, id, pageIndex, maxPages));
    if(!someoneElseUsedCommand) actionRows.push(...switchAccountButtons(interaction, `clw-${weaponTypeIndex}`, false, false, id));

    const levels = await getSkinLevels(filteredSkins.slice(pageIndex * embedsPerPage, (pageIndex + 1) * embedsPerPage).map(item=>item.uuid), interaction);
    if(levels) actionRows.unshift(levels);

    return {embeds, components: actionRows}
}

export const botInfoEmbed = (interaction, client, guildCount, userCount, registeredUserCount, ownerString, status) => {
    const fields = [
        {
            name: s(interaction).info.INFO_SERVERS,
            value: guildCount.toString(),
            inline: true
        },
        {
            name: s(interaction).info.INFO_MEMBERS,
            value: userCount.toString(),
            inline: true
        },
        {
            name: s(interaction).info.INFO_REGISTERED,
            value: registeredUserCount.toString(),
            inline: true
        },
        {
            name: ":dog2:",
            value: s(interaction).info.INFO_WOOF,
            inline: true
        },
        {
            name: s(interaction).info.INFO_SOURCE,
            value: `[FeliPrado31/SkinPeek](https://github.com/FeliPrado31/SkinPeek)\n${s(interaction).info.INFO_BASED_ON} [SkinPeek](https://github.com/giorgi-o/SkinPeek) · [Giorgio](https://github.com/giorgi-o)`,
            inline: true
        },
        {
            name: s(interaction).info.INFO_PRIVACY,
            value: "[PRIVACY.md](https://github.com/FeliPrado31/SkinPeek/blob/master/PRIVACY.md)",
            inline: true
        }
    ];
    if(ownerString) fields.push({
        name: s(interaction).info.INFO_OWNER,
        value: ownerString || "Giorgio#0609",
        inline: true
    });
    if(interaction.client.shard) fields.push({
        name: "Shard",
        value: interaction.client.shard.ids.join(' ') || "No shard id...?",
        inline: true
    });
    if(status) fields.push({
        name: s(interaction).info.INFO_STATUS,
        value: status === defaultConfig.status ? s(interaction).info.INFO_STATUS_OK : status,
        inline: true
    });

    const readyTimestamp = Math.round(client.readyTimestamp / 1000);

    return {
        embeds: [{
            title: s(interaction).info.INFO_HEADER,
            description: s(interaction).info.INFO_RUNNING.f({t1: readyTimestamp, t2: readyTimestamp}),
            color: VAL_COLOR_1,
            fields: fields
        }]
    }
}
const competitiveMatchEmbed = (interaction, matchData) => {
    const embedTitle = `${s(interaction).match.COMPETITIVE}┊${matchData.metadata.map}・<t:${matchData.metadata.game_start+matchData.metadata.game_length}:R>`;
    const roundDesc = `[**${matchData.metadata.pt_round_won}** : **${matchData.metadata.et_round_won}**]`;
    const hsPercentDesc = `**${s(interaction).match.PERCENT.f({v:matchData.player.hs_percent})}** ${s(interaction).match.HS_PERCENT}`;
    const adsDesc = `**${matchData.player.average_damage_round}** ${s(interaction).match.AVERAGE_DAMAGE_ROUND}`;
    const acsDesc = `**${matchData.player.average_combat_score}** ${s(interaction).match.AVERAGE_COMBAT_SCORE}`;
    const colors = {
        red: 13195866,
        grey: 9145227,
        green: 7654512
    }
    let embedColor;
    if (matchData.teams.red?.has_won === true) {
        if (matchData.player.team === "Red") {
            embedColor = colors.green;
        } else embedColor = colors.red;
    } else if (matchData.teams.blue?.has_won === true) {
        if (matchData.player.team === "Blue") {
            embedColor = colors.green;
        } else embedColor = colors.red;
    } else {
        embedColor = colors.grey;
    }

    const mmr = matchData.player.mmr;
    const embedDescription = `${mmr === undefined ? "" : `**\`${mmr} ${s(interaction).match.RANKED_RATING}\`**・`}${roundDesc}・${hsPercentDesc}・${adsDesc}・${acsDesc}`;
    const embed = {
        "title": embedTitle,
        "description": embedDescription,
        "color": embedColor,
        "author": {
            "name": `${matchData.player.agent.name}・${matchData.player.kills} / ${matchData.player.deaths} / ${matchData.player.assists}・${matchData.player.kd} KD┊${matchData.player.position}`,
            "icon_url": matchData.player.agent.iconUrl
        }/*,
        "thumbnail": {
            "url": matchData.player.currentTierImageUrl
        }*/
    }

    return embed
}

const careerFailureMessage = (interaction, {error, retryAt, empty}, components) => {
    const strings = s(interaction).error;
    if(empty) return {embeds: [basicEmbed(strings.NO_MATCH_DATA)], components};
    if(!retryAt) console.error(`HenrikDev's API failed: ${error}`);
    return {embeds: [basicEmbed(retryAt ? strings.PROFILE_RATELIMIT.f({t: Math.ceil(retryAt / 1000)}) : strings.PROFILE_UNAVAILABLE)], components};
}

const careerHeaderEmbed = (interaction, {account, mmr}, targetId) => {
    const {currenttierpatched: rank, ranking_in_tier: rr, images} = mmr.current_data || {};
    const {UNRANKED, PROFILE_PEAK_RANK} = s(interaction).info;
    return {
        title: hideUsername({u: `${account.name}\`#${account.tag}\``}, targetId).u + (account.account_level ? ` • ${s(interaction).info.PROFILE_LEVEL.f({n: account.account_level})}` : ""),
        description: `${PROFILE_PEAK_RANK} ┊ **${mmr.highest_rank?.patched_tier || UNRANKED}**`,
        color: 16632621, //TODO color according to account level
        author: {
            name: rank && typeof rr === "number" ? `${rank} • ${rr} ${s(interaction).match.RANKED_RATING}` : rank || UNRANKED,
            icon_url: images?.large || undefined
        },
        thumbnail: image(account.card?.small)
    };
}

export const renderCompetitiveMatchHistory = async (interaction, accountData, matchHistoryData, targetId=interaction.user.id) => { //will be edited in the future
    const rows = [returnToProfileRow(interaction, targetId), ...switchAccountButtons(interaction, "comphistory", true, false, targetId)];
    if(!accountData.success) return careerFailureMessage(interaction, accountData, rows);
    if(!matchHistoryData.success) return careerFailureMessage(interaction, matchHistoryData, rows);

    const embeds = [
        careerHeaderEmbed(interaction, accountData.data, targetId),
        ...matchHistoryData.data.slice(0, 9).map(match => competitiveMatchEmbed(interaction, match)) // discord allows 10 embeds
    ];
    return {embeds, components: rows};
}

export const renderProfile = async (interaction, data, targetId=interaction.user.id) => { //will be edited in the future
    if(!data.success) return careerFailureMessage(interaction, data);

    const embeds = [careerHeaderEmbed(interaction, data.data, targetId)];
    addNotice(embeds, getUser(targetId));

    return {
        embeds,
        components: [...profileButtons(interaction, targetId), ...switchAccountButtons(interaction, "profile", true, false, targetId)]
    };
}

const returnToProfileRow = (interaction, id) => new ActionRowBuilder().setComponents(new ButtonBuilder()
    .setStyle(ButtonStyle.Primary)
    .setLabel(s(interaction).info.RETURN_BUTTON)
    .setEmoji("↩️")
    .setCustomId(`account/profile/${id}/c`));

const profileButtons = (interaction, id) => {
    const shopButton = new ButtonBuilder()
        .setStyle(ButtonStyle.Primary)
        .setLabel(s(interaction).info.DAILY_SHOP_SWITCH_BUTTON)
        .setEmoji("🛒")
        .setCustomId(`account/shop/${id}/daily`);

    const nightMarketButton = new ButtonBuilder()
        .setStyle(ButtonStyle.Danger)
        .setLabel(s(interaction).info.NIGHT_MARKET_BUTTON)
        .setEmoji("🌑")
        .setDisabled(!isThereANM())
        .setCustomId(`account/nm/${id}/c`);

    const battlepassButton = new ButtonBuilder()
        .setStyle(ButtonStyle.Secondary)
        .setLabel(s(interaction).info.BATTLEPASS_BUTTON)
        .setEmoji("🗓️")
        .setCustomId(`account/bp/${id}/c`);

    const collectionButton = new ButtonBuilder()
        .setStyle(ButtonStyle.Primary)
        .setLabel(s(interaction).info.COLLECTION_BUTTON)
        .setEmoji("🔫")
        .setCustomId(`account/cl/${id}/c`);

    const competitiveHistoryButton = new ButtonBuilder()
        .setStyle(ButtonStyle.Primary)
        .setLabel(s(interaction).info.COMPETITIVE_HISTORY_BUTTON)
        .setEmoji("⚔️")
        .setCustomId(`account/comphistory/${id}/c`);

    const row1 = new ActionRowBuilder().setComponents(shopButton, nightMarketButton, battlepassButton, collectionButton, competitiveHistoryButton);
    const rows = [row1]

    return rows;
}

export const ownerMessageEmbed = (messageContent, author) => {
    return {
        title: "Message from bot owner:",
        description: messageContent,
        color: VAL_COLOR_3,
        footer: {
            text: "By " + author.username,
            icon_url: author.displayAvatarURL()
        }
    }
}

// discord doesn't accept an image without a url
export const image = (url) => url ? {url} : undefined;

export const priceDescription = (VPemojiString, price) => {
    if(price) return `${VPemojiString} ${price}`;
}

export const pageButtons = (pageId, userId, current, max) => {
    const leftButton = new ButtonBuilder().setStyle(ButtonStyle.Secondary).setEmoji("◀").setCustomId(`${pageId}/${userId}/${current - 1}`);
    const rightButton = new ButtonBuilder().setStyle(ButtonStyle.Secondary).setEmoji("▶").setCustomId(`${pageId}/${userId}/${current + 1}`);
    const goToPageButton = new ButtonBuilder().setStyle(ButtonStyle.Secondary).setEmoji("🔍").setCustomId(`gotopage/${pageId}/${userId}/${max}`);

    if(current === 0) leftButton.setEmoji("⏪");
    if(current === max - 1) rightButton.setEmoji("⏩");

    return new ActionRowBuilder().setComponents(leftButton, rightButton, goToPageButton);
}

export const switchAccountButtons = (interaction, customId, oneAccountButton=false, accessory = false, id=interaction?.user?.id || interaction) => {
    const json = removeDupeAccounts(id);
    if(!json || json.accounts.length === 1 && !oneAccountButton) return [];
    const accountNumbers = [...Array(json.accounts.length).keys()].map(n => n + 1).slice(0, config.maxAccountsPerUser <= 10 ? config.maxAccountsPerUser : 10);
    const hideIgn = getSetting(id, "hideIgn");

    const rows = []; // action rows
    const buttons = []; // account switch buttons, row 1
    const buttons2 = []; // account switch buttons, row 2

    for(const number of accountNumbers) {
        const username = json.accounts[number - 1].username || s(interaction).info.NO_USERNAME;
        const label = hideIgn ? s(interaction).info.SWITCH_ACCOUNT_BUTTON.f({n: number.toString()}) : username;

        const button = new ButtonBuilder().setStyle(ButtonStyle.Secondary).setLabel(label).setCustomId(`account/${customId}/${id}/${accountKey(id, json.accounts[number - 1].puuid)}`);
        button.setDisabled(number === json.currentAccount);

        number > 5 ? buttons2.push(button) : buttons.push(button);
    }

    // accessory/shop buttons
    // the "accessory" parameter represents the current page of the embed.
    // it can be either "daily" for the skin shop, "accessory" for the accessory shop.
    // it can also be "false" to not render this row.
    if(accessory !== false) {
        const skinShopButton = new ButtonBuilder().setStyle(ButtonStyle.Primary)
                                    .setLabel(s(interaction).info.DAILY_SHOP_SWITCH_BUTTON)
                                    .setEmoji("🛒")
                                    .setCustomId(`account/shop/${id}/daily`);
        const accessoryShopButton = new ButtonBuilder().setStyle(ButtonStyle.Primary)
                                    .setLabel(s(interaction).info.ACCESSORY_SHOP_SWITCH_BUTTON)
                                    .setEmoji("🎩")
                                    .setCustomId(`account/accessoryshop/${id}/accessory`);

        if(accessory === "daily") skinShopButton.setDisabled(true);
        else if(accessory === "accessory") accessoryShopButton.setDisabled(true);

        const row = new ActionRowBuilder().setComponents(skinShopButton, accessoryShopButton);
        rows.push(row);
    }

    rows.push(new ActionRowBuilder().setComponents(...buttons))
    if(buttons2.length) rows.push(new ActionRowBuilder().setComponents(...buttons2))
    return rows
}

const alertFieldDescription = async (interaction, channel_id, emojiString, skin) => {
    if(channel_id === interaction.channelId) {
        if(skin.type) return s(interaction).info.ALERT_SKINS_COUNT.f({n: skin.sold.size});
        return await priceOrReason(skin, interaction, emojiString);
    } else {
        const channel = await fetchChannel(channel_id);
        if(channel && !channel.guild) return s(interaction).info.ALERT_IN_DM_CHANNEL;
        return s(interaction).info.ALERT_IN_CHANNEL.f({c: channel_id})
    }
}

const whyUnknown = (interaction, fields) => {
    const {SKIN_PRICE_UNKNOWN, PRICE_UNKNOWN_WHY} = s(interaction).info;
    return fields.includes(SKIN_PRICE_UNKNOWN) ? `*${SKIN_PRICE_UNKNOWN}: ${PRICE_UNKNOWN_WHY}*` : undefined;
}

export const alertsPageEmbed = async (interaction, alerts, pageIndex, emojiString) => {
    const puuid = getUser(interaction.user.id)?.puuid;

    alerts = alerts.filter(alert => alert.uuid);

    if(alerts.length === 0) {
        return {
            embeds: [basicEmbed(s(interaction).error.NO_ALERTS)],
            components: switchAccountButtons(interaction, "alerts")
        }
    }

    if(alerts.length === 1) {
        const alert = alerts[0];

        const skin = await getAlertItem(alert.uuid) || unknownItem(interaction, alert.uuid);
        const field = await alertFieldDescription(interaction, alert.channel_id, emojiString, skin);

        return {
            embeds: [{
                title: s(interaction).info.ONE_ALERT,
                color: VAL_COLOR_1,
                description: [`**${await alertItemName(skin, interaction.channel, interaction)}**`, field, whyUnknown(interaction, [field])].filter(Boolean).join("\n"),
                thumbnail: image(skin.icon)
            }],
            components: [removeAlertActionRow(interaction.user.id, alert.uuid, s(interaction).info.REMOVE_ALERT_BUTTON, puuid)].concat(switchAccountButtons(interaction, "alerts")),
            flags: MessageFlags.Ephemeral
        }
    }

    const maxPages = Math.ceil(alerts.length / config.alertsPerPage);

    if(pageIndex < 0) pageIndex = maxPages - 1;
    if(pageIndex >= maxPages) pageIndex = 0;

    const embed = { // todo switch this to a "one embed per alert" message, kinda like /shop
        title: s(interaction).info.MULTIPLE_ALERTS,
        color: VAL_COLOR_1,
        footer: {
            text: s(interaction).info.REMOVE_ALERTS_FOOTER
        },
        fields: []
    }
    const buttons = [];

    let n = pageIndex * config.alertsPerPage;
    const alertsToRender = alerts.slice(n, n + config.alertsPerPage);
    for(const alert of alertsToRender) {
        const skin = await getAlertItem(alert.uuid) || unknownItem(interaction, alert.uuid);
        embed.fields.push({
            name: `**${n+1}.** ${await alertItemName(skin, interaction.channel, interaction)}`,
            value: await alertFieldDescription(interaction, alert.channel_id, emojiString, skin),
            inline: alerts.length > 5
        });
        buttons.push(removeAlertButton(interaction.user.id, alert.uuid, `${n+1}.`, puuid));
        n++;
    }

    embed.description = whyUnknown(interaction, embed.fields.map(field => field.value));

    const actionRows = [];
    for(let i = 0; i < alertsToRender.length; i += 5) {
        const actionRow = new ActionRowBuilder();
        for(let j = i; j < i + 5 && j < alertsToRender.length; j++) {
            actionRow.addComponents(buttons[j]);
        }
        actionRows.push(actionRow);
    }
    if(maxPages > 1) actionRows.push(pageButtons("changealertspage", interaction.user.id, pageIndex, maxPages));

    if(actionRows.length < 5) actionRows.push(...switchAccountButtons(interaction, "alerts")); // after waiting, because the accounts or their privacy may have changed

    return {
        embeds: [embed],
        components: actionRows
    }
}

export const allStatsEmbed = async (interaction, stats, pageIndex=0) => {
    if(!config.trackStoreStats) return {embeds: [basicEmbed(s(interaction).error.STATS_DISABLED)]};

    const skinCount = Object.keys(stats.items).length;
    if(skinCount === 0) return {embeds: [basicEmbed(s(interaction).error.EMPTY_STATS)]};

    const maxPages = Math.ceil(skinCount / config.statsPerPage);

    if(pageIndex < 0) pageIndex = maxPages - 1;
    if(pageIndex >= maxPages) pageIndex = 0;

    const skinsToDisplay = Object.keys(stats.items).slice(pageIndex * config.statsPerPage, pageIndex * config.statsPerPage + config.statsPerPage);
    const embeds = [basicEmbed(s(interaction).info.STATS_HEADER.f({c: stats.shopsIncluded, p: pageIndex + 1, t: maxPages}))];
    for(const uuid of skinsToDisplay) {
        const skin = await getSkin(uuid) || unknownItem(interaction, uuid);
        const statsForSkin = getStatsFor(uuid);
        embeds.push(await statsForSkinEmbed(skin, statsForSkin, interaction));
    }

    return {
        embeds: embeds,
        components: [pageButtons("changestatspage", interaction.user.id, pageIndex, maxPages)]
    }
}

export const statsForSkinEmbed = async (skin, stats, interaction) => {
    let description;
    if(!config.trackStoreStats) description = s(interaction).error.STATS_DISABLED;
    else if(stats.count === 0) description = s(interaction).error.NO_STATS_FOR_SKIN.f({d: config.statsExpirationDays || '∞'});
    else {
        const percentage = Math.round(stats.count / stats.shopsIncluded * 100 * 100) / 100;
        const crownEmoji = stats.rank[0] === 1 || stats.rank[0] === stats.rank[1] ? ':crown: ' : '';
        description = s(interaction).info.STATS_DESCRIPTION.f({c: crownEmoji, r: stats.rank[0], t: stats.rank[1], p: percentage});
    }

    return {
        title: await skinNameAndEmoji(skin, interaction.channel, interaction),
        description: description,
        color: VAL_COLOR_2,
        thumbnail: image(skin.icon)
    }
}

export const accountsListEmbed = (interaction, userJson) => {
    const fields = [];
    for(const [i, account] of Object.entries(userJson.accounts)) {
        let fieldValue;
        if(!account.username) fieldValue = s(interaction).info.NO_USERNAME;
        else fieldValue = account.username;
        if(!account.auth) fieldValue += `\n${s(interaction).info.ACCOUNT_SIGNED_OUT}`;

        fields.push({
            name: `${parseInt(i) + 1}. ${userJson.currentAccount === parseInt(i) + 1 ? s(interaction).info.ACCOUNT_CURRENTLY_SELECTED : ''}`,
            value: fieldValue,
            inline: true
        });
    }

    const hideIgn = getSetting(interaction.user.id, "hideIgn");

    return {
        embeds: [{
            title: s(interaction).info.ACCOUNTS_HEADER,
            fields: fields,
            color: VAL_COLOR_1
        }],
        ...(hideIgn && {flags: MessageFlags.Ephemeral})
    }
}

export const settingsEmbed = (userSettings, interaction) => {
    const embed = {
        title: s(interaction).settings.VIEW_HEADER,
        description: s(interaction).settings.VIEW_DESCRIPTION,
        color: VAL_COLOR_1,
        fields: []
    }

    for(const [setting, value] of Object.entries(userSettings)) {
        if(!settingIsVisible(setting)) continue;

        let displayValue = humanifyValue(
            setting === "locale" && !userSettings.localeForced ? "Automatic" : value,
            setting, interaction, true
        );

        embed.fields.push({
            name: settingName(setting, interaction),
            value: displayValue,
            inline: true
        });
    }

    return {
        embeds: [embed]
    }
}

export const valMaintenancesEmbeds = (interaction, {maintenances, incidents, id: regionName}) => {
    const embeds = [];
    for(const maintenance of maintenances) {
        embeds.push(valMaintenanceEmbed(interaction, maintenance, false, regionName));
    }
    for(const incident of incidents) {
        embeds.push(valMaintenanceEmbed(interaction, incident, true, regionName));
    }

    if(!embeds.length) {
        embeds.push(basicEmbed(s(interaction).info.NO_MAINTENANCES.f({r: regionName})));
    }

    return {
        embeds: embeds
    }
}

export const valMaintenanceEmbed = (interaction, target, isIncident, regionName) => {
    const update = target.updates[0] || {};
    const strings = update.translations?.length ? update.translations : target.titles || [];
    const inLanguage = (language) => strings.find(string => string.locale.replace('_', '-') === language);
    const string = (inLanguage(valorantLanguage(interaction)) || inLanguage(DEFAULT_VALORANT_LANG) || strings[0])?.content || "-";
    const lastUpdate = Math.round(new Date(update.created_at || target.created_at) / 1000);
    const targetType = isIncident ? s(interaction).info.INCIDENT_TYPE : s(interaction).info.MAINTENANCE_TYPE;

    return {
        title: s(interaction).info.MAINTENANCE_HEADER.f({t: targetType, r: regionName}),
        description: `> ${string}\n*${s(interaction).info.LAST_UPDATED.f({t: lastUpdate})}*`,
    }
}

export const basicEmbed = (content) => {
    return {
        description: content,
        color: VAL_COLOR_1
    }
}

export const headerEmbed = (content) => {
  return {
    description: content,
    color: 0x202225,
  };
};

export const secondaryEmbed = (content) => {
    return {
        description: content,
        color: VAL_COLOR_2
    }
}

const createProgressBar = (totalxp, currentxp, level) => {
    const totalBars = 14; // Total number of bars and circles
    const filledBars = totalxp > 0 ? Math.min(totalBars, Math.floor((currentxp / totalxp) * totalBars)) : 0;
    const emptyBars = totalBars - filledBars;

    const line = '▬';
    const circle = '⬤';

    const bar = line.repeat(filledBars) + circle + line.repeat(emptyBars);

    return level + '┃' + bar + '┃' + (parseInt(level) + 1);
}
