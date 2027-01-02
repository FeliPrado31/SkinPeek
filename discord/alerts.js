import {
    canSendMessages,
    discordTag,
    fetchChannel,
    getChannelGuildId,
    removeDupeAlerts,
    skinNameAndEmoji,
    unknownItem,
    wait,
    removeAlertButton
} from "../misc/util.js";
import {authUser, getUser, getUserList} from "../valorant/auth.js";
import {getOffers} from "../valorant/shop.js";
import {getSkin} from "../valorant/cache.js";
import {areSkinsKnown, getAlertItem, getSkinGroup, groupShortName, isGroup} from "../valorant/skinGroups.js";
import {alertsPageEmbed, authFailureMessage, basicEmbed, image, priceDescription, renderOffers, saleText, switchAccountButtons, VAL_COLOR_1, skinEmbed} from "./embed.js";
import {client} from "./bot.js";
import config from "../misc/config.js";
import {l, s} from "../misc/languages.js";
import {readUserJson, saveUserJson, updateAccount} from "../valorant/accountSwitcher.js";
import {sendShardMessage} from "../misc/shardMessage.js";
import {VPEmoji} from "./emoji.js";
import {toComponentsV2} from "./components.js";
import {getSetting} from "../misc/settings.js";
import {ActionRowBuilder, ButtonBuilder, ButtonStyle, DiscordAPIError, MessageFlags} from "discord.js";

/* Alert format: {
 *     uuid: skin uuid, or a group of skins (see skinGroups.js)
 *     channel_id: discord text channel id the alert was sent in
 * }
 * Each user should have one alert per skin or group.
 *
 * Find format, for a skin that is on sale and has an alert: {
 *     uuid: skin uuid
 *     alert, channel_id: the uuid and the channel of its alert
 *     type: where it is: "shop", "nightMarket" or "bundle"
 *     expires: until when, in seconds
 *     price, oldPrice, percent: not in the shop, where the price of the skin is used
 *     bundle, isFreeWithBundle: uuid of the bundle, and whether the skin costs nothing for those who buy all of it
 * }
 */

// everything that is on sale in a shop now, whether it has an alert or not
const allOnSale = ({offers, expires, nightMarket, bundles}) => [
    ...offers.map(uuid => ({uuid, type: "shop", expires})),
    ...(nightMarket?.offers || []).map(({uuid, nmPrice, realPrice, percent}) =>
        ({uuid, type: "nightMarket", expires: nightMarket.expires, price: nmPrice, oldPrice: realPrice, percent})),
    ...(bundles || []).flatMap(bundle => (bundle.skins || []).map(({uuid, price, isFreeWithBundle}) => ({uuid, type: "bundle", expires: bundle.expires, price, isFreeWithBundle, bundle: bundle.uuid})))
].filter(({expires}) => expires > Date.now() / 1000);

// whether these alerts can find everything they are for. a new skin may not be in the lists yet, so nobody knows if it's in a group
export const canFindAll = async (alerts, shop) => !alerts.some(alert => isGroup(alert.uuid)) || await areSkinsKnown(allOnSale(shop).map(({uuid}) => uuid));

/** What these alerts find in a shop. An alert for a skin goes before one for a group, so that each skin is only found once per place.
 * bundles and nightMarket are as in the shop cache */
export const findOnSale = async (alerts, shop) => {
    const groups = [];
    for(const alert of alerts.filter(alert => isGroup(alert.uuid))) groups.push({alert, skins: (await getSkinGroup(alert.uuid))?.skins});

    return allOnSale(shop).flatMap(item => {
        const alert = alerts.find(alert => alert.uuid === item.uuid) || groups.find(({skins}) => skins?.has(item.uuid))?.alert;
        return alert ? [{...item, alert: alert.uuid, channel_id: alert.channel_id}] : [];
    });
}

// Night Markets and bundles last for days, so what was found there is remembered to say it only once.
// Riot can make them last longer, so it's remembered for one more day
const isRecent = (expires) => expires + DAY / 1000 > Date.now() / 1000;
const rememberTold = (checks, finds) => {
    const told = Object.entries(checks?.told || {}).filter(([, expires]) => isRecent(expires));
    const others = finds.filter(find => find.type !== "shop").map(find => [toldKey(find), find.expires]);
    return {...checks, told: Object.fromEntries([...told, ...others])};
}
const toldKey = ({type, bundle, uuid}) => [type, bundle, uuid].filter(Boolean).join("/");

// returns whether it was added, because the account may have been deleted in the meantime
export const addAlert = (id, alert, puuid=getUser(id)?.puuid) => {
    return Boolean(updateAccount(id, puuid, account => {
        account.alerts ||= [];

        // without alerts the shop isn't checked, so an old date doesn't mean that a shop was missed
        if(!account.alerts.length) account.checks = {...account.checks, shopExpires: undefined};
        account.alerts.push(alert);
    }));
}

// after the answer to /alert arrived. finds: what it said that is on sale now
// shopExpires: if it also told everything about today's shop, which doesn't need another check then
export const rememberAnswer = (id, alert, puuid, finds, shopExpires) => updateAccount(id, puuid, account => {
    account.checks = rememberTold(account.checks, finds);
    if(shopExpires && account.alerts.length === 1 && account.alerts[0].uuid === alert.uuid) account.checks.shopExpires ||= shopExpires;
});

export const alertsForUser = (id, account=null) => {
    if(account === -1) { // -1 to get all alerts for user across accounts
        const user = readUserJson(id);
        if(!user) return [];

        return user.accounts.map(account => account.alerts).flat();
    }

    const user = getUser(id, account);
    if(user) return user.alerts;
    return [];
}

export const alertExists = (id, uuid, puuid=getUser(id)?.puuid) => {
    return findAccount(id, puuid).user?.alerts.find(alert => alert.uuid === uuid) || false;
}

export const filteredAlertsForUser = async (interaction) => {
    let alerts = alertsForUser(interaction.user.id);

    // bring the alerts in this channel to the top
    const alertPriority = (alert) => {
        if(alert.channel_id === interaction.channelId) return 2;
        const channel = client.channels.cache.get(alert.channel_id)
        if(interaction.guild && channel && channel.client.channels.cache.get(alert.channel_id).guildId === interaction.guild.id) return 1;
        return 0;
    }
    alerts.sort((alert1, alert2) => alertPriority(alert2) - alertPriority(alert1));

    return alerts;
}

export const alertsPerChannelPerGuild = async () => {
    const guilds = {};
    for(const id of getUserList()) {
        const alerts = alertsForUser(id, -1);
        for(const alert of alerts) {
            const guildId = await getChannelGuildId(alert.channel_id);

            if(!(guildId in guilds)) guilds[guildId] = {};
            if(!(alert.channel_id in guilds[guildId])) guilds[guildId][alert.channel_id] = 1;
            else guilds[guildId][alert.channel_id]++;
        }
    }
    return guilds;
}

export const removeAlert = (id, uuid, prefix) => {
    // Older buttons used a random number up to 100000.
    const legacy = !prefix || /^\d{1,6}$/.test(prefix);
    const user = legacy ? getUser(id) : readUserJson(id)?.accounts.find(a => a.puuid?.startsWith(prefix));
    if(!user) return false;
    let removed = false;
    updateAccount(id, user.puuid, account => {
        const alerts = account.alerts.filter(alert => alert.uuid !== uuid);
        removed = alerts.length < account.alerts.length;
        account.alerts = alerts;
    });
    return removed;
}

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const DELAY_BEFORE_NOTICE = 6 * HOUR;

let currentCheck = null;

/* Checks the shops that weren't checked since they last changed. It runs when the shops change, but also when the bot
 * starts, every 15 minutes and when someone signs in. So if a check fails or the bot was off, the next one makes up for it.
 *  - onlyId: only check this user
 *  - force: also check the shops that were already checked
 */
export const checkAlerts = async ({onlyId=null, force=false}={}) => {
    if(client.shard && !client.shard.ids.includes(0)) return; // only run on the first shard

    if(currentCheck && !onlyId && !force) return; // it's already running, and there is another one soon
    while(currentCheck) await currentCheck;

    currentCheck = checkUsers(onlyId ? [onlyId] : getUserList(), force)
        .catch(e => console.error("There was an error while trying to send alerts!", e))
        .finally(() => currentCheck = null);
    await currentCheck;
}

const checkUsers = async (ids, force) => {
    let checked = 0, failed = 0;
    let shouldWait = false;

    for(const id of ids) {
        // the accounts can change during the check, so don't rely on their position
        const puuids = readUserJson(id)?.accounts?.map(account => account.puuid) || [];
        for(const puuid of puuids) {
            try {
                const due = whatToCheck(id, puuid, force);
                if(!due) continue;

                if(shouldWait) await wait(config.delayBetweenAlerts); // to prevent being ratelimited
                const result = await checkAccount(id, puuid, due);
                shouldWait = result.usedRiot;
                result.success ? checked++ : failed++;
            } catch(e) {
                // this shop will be checked again next time
                failed++;
                shouldWait = true; // it may have failed after asking Riot
                console.error("There was an error while trying to fetch and send alerts for user " + discordTag(id), e);
            }
        }
    }

    if(checked || failed) console.log(`Finished checking alerts! ${checked} shops checked, ${failed} not checked`);
}

const findAccount = (id, puuid) => {
    const json = readUserJson(id);
    const index = json?.accounts?.findIndex(account => account.puuid === puuid) ?? -1;
    return index === -1 ? {} : {json, number: index + 1, user: getUser(id, index + 1)};
}

const hasAlert = (user, {uuid, channel_id}) => Boolean(user?.alerts.some(alert => alert.uuid === uuid && alert.channel_id === channel_id));

// whether something of this account is still sent to that channel
const usesChannel = (id, puuid, channel_id) => {
    const {user} = findAccount(id, puuid);
    return Boolean(user) && (user.alerts.some(alert => alert.channel_id === channel_id) || getSetting(id, "dailyShop") === channel_id);
}

const whatToCheck = (id, puuid, force) => {
    const {json, number, user} = findAccount(id, puuid);
    if(!user) return null;

    const isDue = (expires) => force || !(expires > Date.now() / 1000);
    const dailyShop = number === json.currentAccount && isDue(json.dailyShopExpires) && getSetting(id, "dailyShop");
    const alerts = isDue(user.checks.shopExpires) ? removeDupeAlerts(user.alerts) : [];
    if(!dailyShop && !alerts.length) return null;

    if(!user.auth && !shouldRemind(user)) return null;
    return {alerts, dailyShop};
}

const checkAccount = async (id, puuid, {alerts, dailyShop}) => {
    let {number, user} = findAccount(id, puuid);
    if(!user) return {success: false}; // it was deleted while waiting
    console.log(`Checking user ${discordTag(id)}'s ${user.username} account for alerts...`);

    const hadSession = Boolean(user.auth);

    let offers;
    try {
        offers = hadSession ? await getOffers(id, number, true) : {success: false};
    } catch(e) {
        console.error(`Could not fetch the shop of ${user.username}!`, e);
        offers = {success: false};
    }
    // until a rate limit ends, nothing is sent to Riot
    let usedRiot = hadSession && !offers.cached && typeof offers.rateLimit !== "number";

    // if an account was deleted in the meantime, this may be the shop of another one
    const current = findAccount(id, puuid);
    if(current.number !== number) return {success: false, usedRiot};
    user = current.user;

    // they may also have added or removed alerts, or changed where the daily shop is sent
    if(alerts.length) alerts = removeDupeAlerts(user.alerts);
    if(dailyShop) dailyShop = number === current.json.currentAccount && getSetting(id, "dailyShop");
    if(!alerts.length && !dailyShop) return {success: offers.success, usedRiot};
    const channels = [...new Set([...alerts.map(alert => alert.channel_id), dailyShop].filter(Boolean))];

    if(!offers.success) {
        if(!user.auth) {
            if(shouldRemind(user)) await sendExpiredNotices(id, puuid, channels);
        } else await noteDelay(id, puuid, channels, offers);
        return {success: false, usedRiot};
    }

    // what is known is sent even if something isn't, and the rest in another check
    const complete = await canFindAll(alerts, offers);
    const finds = alerts.length ? await findOnSale(alerts, offers) : [];
    const inShop = finds.filter(find => find.type === "shop");
    const elsewhere = finds.filter(find => find.type !== "shop" && !isRecent(user.checks.told?.[toldKey(find)] || 0));
    if(inShop.length) await sendAlert(id, puuid, inShop, offers.expires);
    if(elsewhere.length) await sendAlert(id, puuid, elsewhere, offers.expires);

    if(alerts.length && complete) {
        // shops last a day, so there was at least one in between that nobody saw
        const lastExpires = user.checks.shopExpires, thisStart = offers.expires - DAY / 1000;
        if(lastExpires && thisStart - lastExpires > HOUR / 1000) {
            await sendNotice(id, channels, user, s(user).info.SHOPS_MISSED.f({f: Math.floor(lastExpires), t: Math.floor(thisStart)}));
        }
    }

    if(complete) for(const key of alertsSent) if(key.startsWith(puuid + "/")) alertsSent.delete(key);
    updateAccount(id, puuid, account => {
        account.checks = rememberTold(account.checks, finds);
        if(!complete) return;
        Object.assign(account.checks, {failingSince: 0, lastDelayNotice: 0});
        if(alerts.length) account.checks.shopExpires = offers.expires;
    });

    // after saving the above, so that a problem here doesn't stop the alerts or repeat them
    if(dailyShop) {
        usedRiot = true; // it also asks for the skins they have
        let result = null;
        while(dailyShop && (result = await sendDailyShop(id, offers, dailyShop, user)) === null) {
            dailyShop = getUser(id)?.puuid === puuid && getSetting(id, "dailyShop");
        }

        const json = readUserJson(id);
        if(json && result !== null) saveUserJson(id, {...json, dailyShopExpires: offers.expires});
    }

    if(!complete) await noteDelay(id, puuid, [...new Set(alerts.filter(alert => isGroup(alert.uuid)).map(alert => alert.channel_id))], {noSkins: true});
    return {success: complete, usedRiot};
}

// remind them on different days, and only a few times. /logout also stops the reminders
const shouldRemind = (user) => user.authFailures < config.authFailureStrikes && Date.now() - (user.checks.lastExpiredNotice || 0) >= DAY;

const sendExpiredNotices = async (id, puuid, channels) => {
    const errors = await sendToEach(channels, channel_id => sendCredentialsExpired(id, {channel_id}, puuid));
    if(errors.length === channels.length) throw errors[0]; // once is enough for them to know

    updateAccount(id, puuid, account => {
        if(account.auth) return; // signed in while the notices were being sent
        account.authFailures = (account.authFailures || 0) + 1;
        account.checks = {...account.checks, lastExpiredNotice: Date.now(), failingSince: 0};
    });
}

// the shop couldn't be checked, but the session may still work. tell the user if this goes on for hours
const noteDelay = async (id, puuid, channels, {maintenance, rateLimit, rejected, noSkins}) => {
    const reason = noSkins ? "the lists of skins aren't available" : maintenance ? "maintenance" : rateLimit === "cloudflare" ? "Riot is blocking this IP address" : rateLimit ? "rate limit" : rejected ? "session rejected" : "error";
    const user = updateAccount(id, puuid, account => {
        account.checks = {...account.checks, failingSince: account.checks?.failingSince || Date.now()};
    });
    if(!user) return;
    console.log(`Could not check the shop of ${user.username} (${reason}), trying again in the next check`);

    const {failingSince, lastDelayNotice} = user.checks;
    if(Date.now() - failingSince < DELAY_BEFORE_NOTICE || Date.now() - (lastDelayNotice || 0) < DAY) return;

    const saved = findAccount(id, puuid).user;
    await sendNotice(id, channels, saved, s(saved).info.SHOP_DELAYED.f({t: Math.floor(failingSince / 1000)}));
    updateAccount(id, puuid, account => account.checks.lastDelayNotice = Date.now());
}

const accountLine = (user) => {
    if(readUserJson(user.id)?.accounts.length === 1) return "";
    return "\n" + s(user).info.ACCOUNT_LINE.f({u: user.username}, user.id);
}

// one channel that fails doesn't stop the others
const sendToEach = async (channels, send) => {
    const errors = [];
    for(const channel of channels) await send(channel).catch(e => errors.push(e));
    return errors;
}

const sendNotice = async (id, channels, user, text) => {
    const errors = await sendToEach(channels, async channel_id => deliver(id, user.puuid, await fetchChannel(channel_id), {
        content: `<@${id}>`,
        allowedMentions: {users: [id]},
        embeds: [basicEmbed(text + accountLine(user))]
    }, () => usesChannel(id, user.puuid, channel_id)));
    if(errors.length === channels.length) throw errors[0]; // once is enough for them to know
}

const canReachUser = async (id, channel) => {
    if(!channel) return false;
    if(!canSendMessages(channel)) {
        console.error(`Skipping channel ${channel.id}: cannot send messages there`);
        return false;
    }
    if(!channel.guild) return true;

    try {
        await channel.guild.members.fetch(id);
        return true;
    } catch(e) {
        return e.code !== 10007; // Unknown Member: the user left the server
    }
}

const MAX_UNDELIVERED = 20; // messages to remember, more than enough for the skins that fit in one answer

// whether trying again later won't help, e.g. the channel was deleted. otherwise Discord or the connection is down
const isRefusal = (e) => e instanceof DiscordAPIError && e.status < 500;

// Sends a message in the channel, or in a DM if the user can't be reached there. Throws if it's worth trying again later
// stillWanted: checked right before sending. if it returns false, nothing is sent and this returns null
const deliver = async (id, puuid, channel, message, stillWanted = () => true, skins = []) => {
    let channelError;
    if(await canReachUser(id, channel)) {
        if(!stillWanted()) return null;
        try {
            await channel.send(message);
            return true;
        } catch(e) {
            channelError = e;
            console.error(`Could not send a message in channel ${channel.id}, trying a DM instead`, e);
        }
    }

    try {
        const user = await client.users.fetch(id);
        if(!stillWanted()) return null;
        await user.send(message);
        return true;
    } catch(e) {
        if(!isRefusal(e)) throw e;
        if(channelError && !isRefusal(channelError)) throw channelError; // the channel may work later
        console.error(`Could not reach user ${id} in their channel or in a DM! They'll know when they use a command:`, e.message);
        if(!stillWanted()) return null;
        updateAccount(id, puuid, account => account.checks = {...account.checks, undelivered: [...account.checks?.undelivered || [], {at: Date.now(), skins}].slice(-MAX_UNDELIVERED)});
        return false;
    }
}

// after a command, which is when they can see it. only they see it
export const tellUndelivered = async (interaction) => {
    if(!interaction.replied) return;

    // taken before sending it, so that two commands at once don't repeat it
    const id = interaction.user.id, taken = [];
    for(const {puuid, checks} of readUserJson(id)?.accounts || []) {
        if(!checks?.undelivered?.length) continue;
        taken.push({puuid, messages: checks.undelivered});
        updateAccount(id, puuid, account => { delete account.checks.undelivered; });
    }
    if(!taken.length) return;

    try {
        const {info} = s(interaction), messages = taken.flatMap(({messages}) => messages).sort((a, b) => a.at - b.at);
        const lastDates = new Map(); // each skin once, with the last time
        for(const {at, skins} of messages) for(const uuid of skins) {
            lastDates.delete(uuid);
            lastDates.set(uuid, at);
        }
        const skins = await Promise.all([...lastDates].slice(-20).map(async ([uuid, at]) =>
            `**${l((await getSkin(uuid) || unknownItem(interaction, uuid)).names, interaction)}** (<t:${Math.floor(at / 1000)}:d>)`));
        const text = info.UNDELIVERED.f({t: Math.floor(messages.at(-1).at / 1000)}) + (skins.length ? "\n" + info.UNDELIVERED_SKINS.f({s: skins.join(", ")}) : "");
        await interaction.followUp({embeds: [basicEmbed(text)], flags: MessageFlags.Ephemeral});
    } catch(e) {
        console.error("Could not tell a user about a message they didn't get!", e);
        for(const {puuid, messages} of taken) updateAccount(id, puuid, account =>
            account.checks = {...account.checks, undelivered: [...messages, ...account.checks?.undelivered || []].slice(-MAX_UNDELIVERED)});
    }
}

// the skins that were sent to a channel while something else failed, so that trying again doesn't repeat them
const alertsSent = new Set();

const SKINS_PER_MESSAGE = 5; // what fits in a row of buttons. a shop has 4

// finds: all of them in the shop, or none
export const sendAlert = async (id, puuid, alerts, expires, tryOnOtherShard=true, alertsLength=alerts.length) => {
    const valorantUser = findAccount(id, puuid).user; // its position can change while another message is sent
    if(!valorantUser) return;

    const alertsPerChannel = {};
    for(const alert of alerts) (alertsPerChannel[alert.channel_id] ||= []).push(alert);
    const messages = Object.entries(alertsPerChannel).flatMap(([channel_id, alerts]) =>
        Array.from({length: Math.ceil(alerts.length / SKINS_PER_MESSAGE)}, (_, i) => [channel_id, alerts.slice(i * SKINS_PER_MESSAGE, (i + 1) * SKINS_PER_MESSAGE)]));

    const errors = await sendToEach(messages, async ([channel_id, alertsInMessage]) => {
        const key = (find) => `${puuid}/${channel_id}/${Math.round(expires / 3600)}/${toldKey(find)}`;
        const alertsArray = alertsInMessage.filter(find => !alertsSent.has(key(find)));
        if(!alertsArray.length) return;

        const channel = await fetchChannel(channel_id);
        if(!channel && client.shard) {
            if(tryOnOtherShard) await sendShardMessage({
                type: "alert",
                alerts: alertsArray,
                id, puuid, expires, alertsLength
            });
            return;
        }

        console.log(`Sending alert for user ${discordTag(id)}...`);
        const wanted = () => alertsArray.filter(find => hasAlert(findAccount(id, puuid).user, {...find, uuid: find.alert}));
        let result = null, current;
        while(result === null) { // if they remove an alert in the meantime, make the message again
            current = wanted();
            if(!current.length) return;
            const message = await alertMessage(id, valorantUser, current, expires, alertsLength - alertsArray.length + current.length, channel);
            result = await deliver(id, puuid, channel, message, () => wanted().length === current.length, current.map(alert => alert.uuid));
        }
        for(const find of alertsArray) alertsSent.add(key(find));
        // now, because another channel may fail until the shops change
        if(current.some(find => find.type !== "shop")) updateAccount(id, puuid, account => account.checks = rememberTold(account.checks, current));
    });
    if(errors.length) throw errors[0]; // each channel has different skins, so try again
}

const alertMessage = async (id, valorantUser, alertsArray, expires, alertsLength, channel) => {
    const message = {
        content: `<@${id}>`,
        allowedMentions: {users: [id]},
        embeds: [],
        components: []
    };
    const buttons = new Map(); // one for each alert, which can have several skins if it's for a group
    const inShop = alertsArray[0].type === "shop";

    if(!inShop) message.embeds.push({
        description: s(valorantUser).info.ALERT_ON_SALE.f({u: valorantUser.username}, id),
        color: VAL_COLOR_1
    });
    else if(alertsArray.length === alertsLength && alertsLength > 1)
        message.embeds.push({
            description: s(valorantUser).info.MULTIPLE_ALERT_HAPPENED.f({i: id, u: valorantUser.username, t: expires}, id),
            color: VAL_COLOR_1
        });
    else if(alertsArray.length < alertsLength) {
        const commandId = client.application?.commands.cache.find(c => c.name === "alerts")?.id;
        message.embeds.push({
            description: s(valorantUser).info.MULTIPLE_ALERT_HAPPENED_ON_DIFF_CHANNEL.f({i: id, u: valorantUser.username, t: expires, cid: commandId || 0}, id).replace("</alerts:0>", "`/alerts`"), // the link needs the real id
            color: VAL_COLOR_1
        });
    }

    for(const alert of alertsArray) {
        const skin = await getSkin(alert.uuid) || unknownItem(id, alert.uuid);
        console.log(`User ${valorantUser.username} has the skin ${l(skin.names)} in their ${alert.type}!`); //only we see it, no need to see the skin name in another language
        const group = isGroup(alert.alert) && await getAlertItem(alert.alert);
        let label = s(valorantUser).info.REMOVE_ALERT_OF_BUTTON.f({s: group ? groupShortName(group, id) : l(skin.names, id)});
        if(inShop && alertsLength === 1) {
            const text = s(valorantUser).info.ALERT_HAPPENED.f({u: valorantUser.username, s: await skinNameAndEmoji(skin, channel, valorantUser), t: expires}, id);
            message.embeds.push({
                description: [text, priceDescription(await VPEmoji(id), skin.price)].filter(Boolean).join("\n"),
                color: VAL_COLOR_1,
                thumbnail: image(skin.icon)
            });
            if(!group) label = s(valorantUser).info.REMOVE_ALERT_BUTTON;
        } else {
            const embed = await skinEmbed(alert.uuid, skin.price, id, await VPEmoji(id), channel);
            if(!inShop) embed.description = await saleText(alert, valorantUser, await VPEmoji(id));
            message.embeds.push(embed);
        }
        if(label.length > 80) label = label.slice(0, 76) + " ...";
        buttons.set(alert.alert, removeAlertButton(id, alert.alert, label, valorantUser.puuid));
    }
    message.components.push(new ActionRowBuilder().addComponents([...buttons.values()]));
    return message;
}

export const signInButton = (id) => new ButtonBuilder().setCustomId(`signin/${id}`).setStyle(ButtonStyle.Primary).setLabel(s(id).info.SIGN_IN_BUTTON).setEmoji("🔑");

// what someone sees when their alerts don't work because they're signed out
export const signedOutMessage = (id, user) => {
    const {info} = s(id), count = user.alerts.length;
    const text = count === 0 ? info.SIGNED_OUT : count === 1 ? info.ALERTS_PAUSED_ONE : info.ALERTS_PAUSED.f({n: count});
    return {
        embeds: [basicEmbed(text + accountLine(user))],
        components: [new ActionRowBuilder().addComponents(signInButton(id))]
    }
}

export const sendCredentialsExpired = async (id, alert, puuid=getUser(id)?.puuid, tryOnOtherShard=true) => {
    const channel = await fetchChannel(alert.channel_id);
    if(!channel && client.shard) {
        if(tryOnOtherShard) await sendShardMessage({
            type: "credentialsExpired",
            id, alert, puuid
        });
        return;
    }

    const {user} = findAccount(id, puuid);
    if(!user) return;

    await deliver(id, puuid, channel, {
        content: `<@${id}>`,
        allowedMentions: {users: [id]},
        ...signedOutMessage(id, user)
    }, () => usesChannel(id, puuid, alert.channel_id));
}

// returns null if they turned it off, or chose another channel or account, before it was sent
export const sendDailyShop = async (id, shop, channelId, valorantUser, tryOnOtherShard=true) => {
    const channel = await fetchChannel(channelId);
    if(!channel && client.shard) {
        if(tryOnOtherShard) await sendShardMessage({
            type: "dailyShop",
            id, shop, channelId, valorantUser
        });
        return;
    }

    const shouldPing = getSetting(id, "pingOnAutoDailyShop");
    const content = shouldPing ? `<@${id}>` : null;
    const allowedMentions = {users: shouldPing ? [id] : []};

    const rendered = await renderOffers(shop, id, valorantUser, await VPEmoji(id));
    return await deliver(id, valorantUser.puuid, channel, toComponentsV2({content, allowedMentions, ...rendered}),
        () => getUser(id)?.puuid === valorantUser.puuid && getSetting(id, "dailyShop") === channelId);
}

export const testAlerts = async (interaction) => {
    try {
        const channel = interaction.channel || await fetchChannel(interaction.channelId);
        await channel.send({
            embeds: [basicEmbed(s(interaction).info.ALERT_TEST)]
        });
        return true;
    } catch(e) {
        console.error(`${interaction.user.tag} tried to /testalerts, but failed!`);
        if(e.code === 50013) console.error("Failed with 'Missing Access' error");
        else if(e.code === 50001) console.error("Failed with 'Missing Permissions' error");
        else console.error(e);
        return false;
    }
}

// signs the user in, and returns what to tell them if that didn't work
export const alertsAuthFailure = async (interaction) => {
    const auth = await authUser(interaction.user.id);
    if(auth.success) return null;
    if(auth.maintenance || auth.rateLimit || auth.temporary) return authFailureMessage(interaction, auth);

    const user = getUser(interaction.user.id);
    if(!user) return {embeds: [basicEmbed(s(interaction).error.NOT_REGISTERED)]}; // /forget was used in the meantime
    return signedOutMessage(interaction.user.id, user);
}

export const fetchAlerts = async (interaction) => {
    const failure = await alertsAuthFailure(interaction);
    if(failure) return {...failure, components: [...(failure.components || []), ...switchAccountButtons(interaction, "alerts")]};

    const emojiString = await VPEmoji(interaction);

    return await alertsPageEmbed(interaction, await filteredAlertsForUser(interaction), 0, emojiString);
}
