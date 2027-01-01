import {
    Client,
    GatewayIntentBits,
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    Events,
    MessageFlags,
    Partials,
    ApplicationCommandType,
    ApplicationIntegrationType,
    InteractionContextType,
    LabelBuilder,
    StringSelectMenuBuilder,
    StringSelectMenuOptionBuilder,
    ApplicationCommandOptionType,
    ActivityType,
    ModalBuilder,
    TextInputBuilder,
    TextInputStyle
} from "discord.js";
import cron from "node-cron";

import {
    authFailureMessage,
    basicEmbed,
    renderBundle,
    secondaryEmbed,
    skinChosenEmbed,
    VAL_COLOR_1,
    botInfoEmbed,
    ownerMessageEmbed,
    alertsPageEmbed,
    MAX_FOUND,
    statsForSkinEmbed,
    allStatsEmbed,
    accountsListEmbed,
    switchAccountButtons,
    skinCollectionPageEmbed,
    skinCollectionSingleEmbed,
    valMaintenancesEmbeds,
    collectionOfWeaponEmbed,
    renderProfile,
    renderCompetitiveMatchHistory
} from "./embed.js";
import { authUser, getUser, getUserList, getRegion, getUserInfo } from "../valorant/auth.js";
import { getBalance, getShopCache } from "../valorant/shop.js";
import { getSkin, fetchData, searchSkin, searchBundle, getBundle, clearCache } from "../valorant/cache.js";
import { alertItemName, getAlertItem, groupName, isGroup, searchGroups } from "../valorant/skinGroups.js";
import {
    addAlert,
    alertExists,
    alertsAuthFailure,
    alertsPerChannelPerGuild,
    canFindAll,
    checkAlerts,
    fetchAlerts,
    filteredAlertsForUser,
    findOnSale,
    rememberAnswer,
    removeAlert,
    tellUndelivered,
    testAlerts
} from "./alerts.js";
import { deleteHistoryConfirmation, historyAccountName, isTooSoon, renderHistory, skinsInHistory } from "./history.js";
import { renderRanking } from "./ranking.js";
import { clearShopHistory, deleteOldShops } from "../misc/shopHistory.js";
import { RadEmoji, VPEmoji, KCEmoji } from "./emoji.js";
import { editButton, loadingButton, matchLayout, mediaMessage, replyWithComponents } from "./components.js";
import { queueCookiesLogin, startAuthQueue, } from "../valorant/authQueue.js";
import { waitForAuthQueueResponse } from "./authManager.js";
import { renderBattlepassProgress } from "../valorant/battlepass.js";
import { getOverallStats, getStatsFor, loadStats } from "../misc/stats.js";
import {
    answer,
    canSendMessages,
    defer,
    fetchChannel, fetchMaintenances, getProxyManager, initProxyManager,
    removeAlertActionRow,
    unknownItem,
    WeaponTypeUuid,
    WeaponType,
    calcLength,
    fetchRiotVersionData,
    looksLikeSsid,
    parseCookieInput,
} from "../misc/util.js";
import { checkAbuse, interactionKind } from "../misc/abuse.js";
import config, { defaultConfig, envName, isFromEnv, loadConfig, saveConfig, secretSettings } from "../misc/config.js";
import { flushUserStore, isUserSaved } from "../misc/userStore.js";
import { localError, localLog, sendConsoleOutput } from "../misc/logger.js";
import { discordLanguages, DEFAULT_VALORANT_LANG, l, s, valorantLanguage } from "../misc/languages.js";
import {
    logoutUser,
    deleteUser,
    deleteWholeUser, findTargetAccountIndex,
    getNumberOfAccounts,
    accountKey,
    deletionMark,
    getAccountOfButton,
    getAccountWithPuuid,
    readUserJson,
    switchAccount,
    updateAccount
} from "../valorant/accountSwitcher.js";
import { areAllShardsReady, sendShardMessage } from "../misc/shardMessage.js";
import { fetchBundles, fetchNightMarket, fetchShop } from "../valorant/shopManager.js";
import {
    getSetting,
    handleSettingDropdown,
    handleSettingsSetCommand,
    handleSettingsViewCommand, registerInteractionLocale, settingIsVisible, settingName, settings
} from "../misc/settings.js";
import fuzzysort from "fuzzysort";
import { renderCollection, getSkins } from "../valorant/inventory.js";
import { getLoadout } from "../valorant/inventory.js";
import { getAccountInfo, fetchMatchHistory } from "../valorant/profile.js";
import { spawn } from "child_process";
import * as fs from "fs";
import { createHash } from "crypto";

export const client = new Client({
    allowedMentions: { parse: [], repliedUser: false },
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.GuildExpressions],
    partials: [Partials.Channel], // required to receive DMs
    //shards: "auto" // uncomment this to use internal sharding instead of sharding.js
});
const cronTasks = [];

client.on(Events.Error, error => console.error(error));
client.on(Events.ShardError, (error, id) => console.error(`Shard ${id} error`, error));
client.on(Events.ShardDisconnect, async (event, id) => {
    console.error(`Shard ${id} disconnected with code ${event.code}`);
    if (client.shard) return;
    await flushUserStore();
    process.exit(1);
});

client.once(Events.ClientReady, async () => {
    console.log(`Logged in as ${client.user.tag}!`);

    console.log("Loading skins...");
    fetchData(null, true)
        .then(() => console.log("Skins loaded!"))
        .catch(e => console.error("Could not load the skins!", e))
        .then(() => { if (config.refreshSkins) return checkAlerts(); }); // in case the bot was off when the shops changed
    initProxyManager().then(() => {
        if (getProxyManager().enabled) {
            console.log(`Proxy manager loaded ${getProxyManager().allProxies.length} proxies!`);
            // getProxyManager().loadForHostname("auth.riotgames.com").then(() => console.log("Loaded proxies for auth.riotgames.com!"));
        }
    });

    scheduleTasks();

    await client.user.setActivity("your store!", { type: ActivityType.Watching });

    // deploy commands if different
    if (config.autoDeployCommands && (!client.shard || client.shard.ids[0] === 0)) {
        await deployCommands();
    }

    // tell sharding manager that we're ready (workaround in case of shard respawn)
    if (client.shard) client.shard.send("shardReady");
});

const accountGone = (interaction) => ({
    embeds: [basicEmbed(getUser(interaction.user.id) ? s(interaction).error.ACCOUNT_NOT_FOUND : s(interaction).error.NOT_REGISTERED)]
});

const deployCommands = async () => {
    try {
        const currentCommands = await client.application.commands.fetch({ withLocalizations: true });

        let shouldDeploy = currentCommands.size !== commands.length;
        if (!shouldDeploy) for (const command of commands) {
            try {
                const correspondingCommand = currentCommands.find(c => c.equals(command));
                if (!correspondingCommand) shouldDeploy = true;
            } catch (e) {
                shouldDeploy = true;
            }
            if (shouldDeploy) break;
        }

        if (shouldDeploy) {
            console.log("Slash commands are different! Deploying the new ones globally...");
            await client.application.commands.set(commands);
            console.log("Slash commands deployed!");
        }
    } catch (e) {
        console.error("Could not deploy the slash commands, trying again in 5 minutes!", e);
        setTimeout(deployCommands, 5 * 60 * 1000).unref();
    }
}

const updateRiotVersion = () => fetchRiotVersionData().catch(e => console.error("Could not fetch the latest Riot version!", e));

const scheduleSettings = ["refreshSkins", "retryAlerts", "checkGameVersion", "updateUserAgent", "logFrequency"];

const schedule = (setting, task, options) => {
    if (!config[setting]) return;

    let time = config[setting];
    if (!cron.validate(time)) {
        console.error(`${setting} is not a valid schedule, using ${defaultConfig[setting]} instead!`);
        time = defaultConfig[setting];
    }
    cronTasks.push(cron.schedule(time, task, options));
}

export const scheduleTasks = () => {
    console.log("Scheduling tasks...");

    // stats only keep the ids of the accounts for a day
    loadStats();
    schedule("refreshSkins", () => loadStats(), { timezone: "GMT" });

    schedule("refreshSkins", () => deleteOldShops(), { timezone: "GMT" });

    // check alerts every day at 00:00:10 GMT
    schedule("refreshSkins", () => checkAlerts(), { timezone: "GMT" });

    // check the shops that couldn't be checked before, every 15mins
    if (config.refreshSkins) schedule("retryAlerts", () => checkAlerts(), { timezone: "GMT" });

    // check for new valorant version every 15mins
    schedule("checkGameVersion", () => fetchData(null, true));

    // if login queue is enabled, process an item every 3 seconds
    if (config.useLoginQueue && config.loginQueueInterval) startAuthQueue();

    // if send console to discord channel is enabled, send console output every 10 seconds
    if (config.logToChannel) schedule("logFrequency", sendConsoleOutput);

    // check for a new riot client version (new user agent) every 15mins
    schedule("updateUserAgent", updateRiotVersion);
}

export const destroyTasks = () => {
    console.log("Destroying scheduled tasks...");
    for (const task of cronTasks)
        task.stop();
    cronTasks.length = 0;
}

const settingsChoices = [];
setTimeout(() => {
    for (const setting of Object.keys(settings).filter(settingIsVisible)) {
        settingsChoices.push({
            name: settingName(setting),
            value: setting,
            nameLocalizations: inEveryLanguage(strings => strings.settings[setting])
        });
    }

    commands.forEach((command, i) => {
        translateCommand(command);
        for (const key of ["description", "descriptionLocalizations", "nameLocalizations"]) if (command[key]) guildCommands[i][key] = command[key];
    });
});

// what discord shows to people who use it in another language
const inEveryLanguage = (getText) => config.localiseText ? Object.fromEntries(discordLanguages.map(language => [language, getText(s(language))])) : null;

const translateCommand = (command, path = command.name) => {
    const texts = inEveryLanguage(strings => strings.commands[path]);
    if (command.type === ApplicationCommandType.User) command.nameLocalizations = texts;
    else {
        command.description = s().commands[path];
        command.descriptionLocalizations = texts;
    }
    for (const option of command.options || []) translateCommand(option, `${path}.${option.name}`);
}

// their descriptions are in the "commands" part of the language files, e.g. "settings.set.setting"
const commands = [
    {
        name: "shop",
        options: [{
            type: ApplicationCommandOptionType.User,
            name: "user",
            required: false
        }]
    },
    {
        name: "bundles",
    },
    {
        name: "bundle",
        options: [{
            type: ApplicationCommandOptionType.String,
            name: "bundle",
            required: true,
            autocomplete: true
        }]
    },
    {
        name: "nightmarket",
    },
    {
        name: "balance",
    },
    {
        name: "alert",
        options: [{
            type: ApplicationCommandOptionType.String,
            name: "skin",
            required: true,
            autocomplete: true
        }]
    },
    {
        name: "alerts",
    },
    {
        name: "testalerts",
    },
    {
        name: "update",
    },
    {
        name: "cookies",
        options: [{
            type: ApplicationCommandOptionType.String,
            name: "cookies",
            required: false
        }]
    },
    {
        name: "settings",
        options: [{
            name: "view",
            type: ApplicationCommandOptionType.Subcommand,
        },
        {
            name: "set",
            type: ApplicationCommandOptionType.Subcommand,
            options: [{
                name: "setting",
                type: ApplicationCommandOptionType.String,
                required: true,
                choices: settingsChoices
            }]
        }
        ]
    },
    {
        name: "logout",
        options: [{
            type: ApplicationCommandOptionType.String,
            name: "account",
            required: false,
            autocomplete: true
        }]
    },
    {
        name: "forget",
        options: [{
            type: ApplicationCommandOptionType.String,
            name: "account",
            required: false,
            autocomplete: true
        }]
    },
    {
        name: "collection",
        options: [{
            type: ApplicationCommandOptionType.String,
            name: "weapon",
            required: false,
            choices: Object.values(WeaponType).map(weaponName => ({
                name: weaponName,
                value: weaponName,
            })),
        },
        {
            type: ApplicationCommandOptionType.User,
            name: "user",
            required: false
        }]
    },
    {
        name: "battlepass",
        options: [{
            type: ApplicationCommandOptionType.Integer,
            name: "maxlevel",
            required: false,
            minValue: 2,
            maxValue: 55
        }]
    },
    {
        name: "stats",
        options: [{
            type: ApplicationCommandOptionType.String,
            name: "skin",
            required: false,
            autocomplete: true
        }]
    },
    {
        name: "history",
        options: [{
            type: ApplicationCommandOptionType.String,
            name: "skin",
            required: false,
            autocomplete: true
        }]
    },
    {
        name: "ranking"
    },
    {
        name: "account",
        options: [{
            type: ApplicationCommandOptionType.String,
            name: "account",
            required: true,
            autocomplete: true
        }]
    },
    {
        name: "accounts",
    },
    {
        name: "valstatus",
    },
    {
        name: "info",
    },
    {
        name: "profile",
        options: [{
            type: ApplicationCommandOptionType.User,
            name: "user",
            required: false
        }]
    },

    // these appear when right-clicking on a user, under "Apps"
    {
        name: "View shop",
        type: ApplicationCommandType.User
    },
    {
        name: "View collection",
        type: ApplicationCommandType.User
    }
];

// which slash command each right-click command runs. The user that was clicked is passed as the "user" option
const userContextCommands = {
    "View shop": "shop",
    "View collection": "collection"
};

// only global commands can choose where they are available
const guildCommands = commands.map(command => ({ ...command }));
for (const command of commands) {
    // discord fills these in if they're missing, and then the deployed commands would always look different from ours
    command.integrationTypes = [ApplicationIntegrationType.GuildInstall];
    command.contexts = [InteractionContextType.Guild, InteractionContextType.BotDM];
}

client.on(Events.MessageCreate, async (message) => {
    try {
        let isAdmin = false;
        if (!config.ownerId) return; // no owner configured, so nobody is an admin
        for (const id of config.ownerId.split(/, ?/)) {
            if (message.author.id === id || message.guildId === id) {
                isAdmin = true;
                break;
            }

            if (message.member && message.member.roles.resolve(id)) {
                isAdmin = true;
                break;
            }
        }
        if (!isAdmin) return;

        const content = message.content.replace(new RegExp(`<@!?${client.user.id}+> ?`), ""); // remove @bot mention
        if (!content.startsWith('!')) return;

        const [command, setting] = content.split(/\s+/);
        console.log(`${message.author.tag} sent admin command ${command}`); // only the name, the rest could have a secret
        const secret = command === "!config" && secretSettings.find(name => name.toLowerCase() === setting?.toLowerCase());
        if (secret) {
            await message.reply(`Secrets can't be changed from Discord! Set \`${envName(secret)}\` where the bot runs, and restart it. If you just sent a secret here, delete your message and replace the secret with a new one.`);
            return;
        }

        if (content === "!deploy guild") {
            if (!message.guild) return;

            console.log("Deploying commands in guild...");

            await message.guild.commands.set(guildCommands).then(() => console.log(`Commands deployed in guild ${message.guild.name}!`));

            await message.reply("Deployed in guild!");
        } else if (content === "!deploy global") {
            console.log("Deploying commands...");

            await client.application.commands.set(commands).then(() => console.log("Commands deployed globally!"));

            await message.reply("Deployed globally!");
        } else if (content.startsWith("!undeploy")) {
            console.log("Undeploying commands...");

            if (content === "!undeploy guild") {
                if (!message.guild) return;
                await message.guild.commands.set([]).then(() => console.log(`Commands undeployed in guild ${message.guild.name}!`));
                await message.reply("Undeployed in guild!");
            }
            else if (content === "!undeploy global" || !message.guild) {
                await client.application.commands.set([]).then(() => console.log("Commands undeployed globally!"));
                await message.reply("Undeployed globally!");
            }
            else {
                await client.application.commands.set([]).then(() => console.log("Commands undeployed globally!"));

                const guild = client.guilds.cache.get(message.guild.id);
                await guild.commands.set([]).then(() => console.log(`Commands undeployed in guild ${message.guild.name}!`));

                await message.reply("Undeployed in guild and globally!");
            }
        } else if (content.startsWith("!config")) {
            const splits = content.split(' ');
            if (splits[1] === "reload") {
                const oldToken = config.token;

                destroyTasks();
                saveConfig();
                scheduleTasks();

                if (client.shard) sendShardMessage({ type: "configReload" });

                let s = "Successfully reloaded the config!";
                if (config.token !== oldToken)
                    s += "\nI noticed you changed the token. You'll have to restart the bot for that to happen."
                await message.reply(s);
            } else if (splits[1] === "load") {
                const oldToken = config.token;

                if (!loadConfig()) return await message.reply("Could not load the config, so nothing changed! Check the console for more info.");
                destroyTasks();
                scheduleTasks();

                if (client.shard) sendShardMessage({ type: "configReload" });

                let s = "Successfully reloaded the config from disk!";
                if (config.token !== oldToken)
                    s += "\nI noticed you changed the token. You'll have to restart the bot for that to happen."
                await message.reply(s);
            } else if (splits[1] === "read") {
                const hideSecrets = (name, value) => secretSettings.includes(name) && value ? "[redacted]" : value;
                const lines = JSON.stringify(config, hideSecrets, 2);
                try { // it has personal data, like the ID of the owner
                    for (let start = 0; start < lines.length; start += 1900) await message.author.send("```json\n" + lines.slice(start, start + 1900) + "```");
                } catch (e) {
                    console.error("Could not send the config in a DM!", e);
                    return await message.reply("I couldn't send you the config, because your DMs are closed.");
                }
                await message.reply("I sent you the config in a DM!");
            } else if (splits[1] === "clearcache") {
                await message.channel.send("Deleting all files in data/shopCache...");
                fs.rmSync("data/shopCache", { force: true, recursive: true });
                fs.mkdirSync("data/shopCache", { recursive: true });

                // delete skins.json and reset skin cache
                await message.channel.send("Deleting skins.json and resetting skin cache...");
                fs.rmSync("data/skins.json", { force: true });
                clearCache();
                await fetchData();

                await message.reply("Successfully cleared shop and skin cache!");
            } else {
                const target = splits[1];
                const value = splits.slice(2).join(' ');

                const configType = typeof config[target];
                if (!Object.hasOwn(defaultConfig, target)) return await message.reply("There is no setting with that name! Use `!config read` to see them all.");
                if (splits.length < 3) return await message.reply(`Write the new value after the name, e.g. \`!config ${target} ${JSON.stringify(defaultConfig[target])}\`. To empty a text setting, use \`""\`.`);
                if (configType === "number" && !Number.isFinite(Number(value))) return await message.reply(`\`${target}\` has to be a number!`);
                if (configType === "boolean" && !["true", "false"].includes(value.toLowerCase())) return await message.reply(`\`${target}\` has to be \`true\` or \`false\`!`);
                if (scheduleSettings.includes(target) && value !== '""' && !cron.validate(value)) return await message.reply(`That's not a valid schedule! The normal one is \`${defaultConfig[target]}\`.`);

                switch (configType) {
                    case 'string':
                        config[target] = value === '""' ? "" : value;
                        break;
                    case 'number':
                        config[target] = Number(value);
                        break;
                    case 'boolean':
                        config[target] = value.toLowerCase() === "true";
                        break;
                    default:
                        return await message.reply("[Error] I don't know what type the config is in, so I can't convert it!");
                }

                let s;
                if (typeof config[target] === 'string') s = `Set the config value \`${target}\` to \`"${config[target]}"\`!`;
                else s = `Set the config value \`${target}\` to \`${config[target]}\`!`;
                s += "\nDon't forget to `!config reload` to apply your changes!";
                if (isFromEnv(target)) s += `\n**Note:** This only lasts until the bot restarts, because \`${envName(target)}\` is set where the bot runs. Change it there too.`;
                await message.reply(s);
            }
        } else if (content.startsWith("!message ")) {
            const messageContent = content.substring(9);
            const messageEmbed = ownerMessageEmbed(messageContent, message.author);

            const guilds = await alertsPerChannelPerGuild();

            await message.reply(`Sending message to ${Object.keys(guilds).length} guilds with alerts set up...`);

            for (const guildId in guilds) {
                const guild = client.guilds.cache.get(guildId);
                if (!guild) continue;

                try {
                    const alertsPerChannel = guilds[guildId];
                    let channelWithMostAlerts = [null, 0];
                    for (const channelId in alertsPerChannel) {
                        if (alertsPerChannel[channelId] > channelWithMostAlerts[1]) {
                            channelWithMostAlerts = [channelId, alertsPerChannel[channelId]];
                        }
                    }
                    if (channelWithMostAlerts[0] === null) continue;

                    const channel = await fetchChannel(channelWithMostAlerts[0]);
                    if (!channel) continue;

                    console.log(`Channel with most alerts: #${channel.name} (${channelWithMostAlerts[1]} alerts)`);
                    await channel.send({
                        embeds: [messageEmbed]
                    });
                } catch (e) {
                    if (e.code === 50013 || e.code === 50001) {
                        console.error(`Don't have perms to send !message to ${guild.name}!`)
                    } else {
                        console.error(`Error while sending !message to guild ${guild.name}!`);
                        console.error(e);
                    }
                }
            }

            await message.reply(`Finished sending the message!`);
        } else if (content.startsWith("!status")) {
            config.status = content.substring(8, 8 + 1023);
            saveConfig();
            await message.reply("Set the status to `" + config.status + "`!");
        } else if (content === "!forcealerts") {
            if (!client.shard || client.shard.ids.includes(0)) {
                await checkAlerts({ force: true });
                await message.reply("Checked alerts!");
            }
            else {
                await sendShardMessage({ type: "checkAlerts" });
                await message.reply("Told shard 0 to start checking alerts!");
            }
        } else if (content === "!stop skinpeek") {
            return client.destroy();
        } else if (content === "!update") {
            console.log("Starting git pull...")
            await message.reply("Starting `git pull`... (note that this will only work if you `git clone`d the repo, not if you downloaded a zip)");

            const git = spawn("git", ["pull"]);
            git.stdout.pipe(process.stdout);
            git.stderr.pipe(process.stderr);

            // store stdout in string
            let stdout = "";
            git.stdout.on('data', (data) => stdout += data);


            git.on('close', async (code) => {
                await message.reply('```\n' + stdout + '\n```');

                if (code !== 0) {
                    localError(`git pull failed with exit code ${code}!`);
                    await message.channel.send("`git pull` failed! Check the console for more info.");
                    return;
                }

                if (stdout === "Already up to date.\n") {
                    localLog("Bot is already up to date!");
                    await message.channel.send("Bot is already up to date!");
                }
                else {
                    localLog("Git pull succeded! Stopping the bot...");
                    await message.channel.send("`git pull` succeded! Stopping the bot...");

                    await sendShardMessage({ type: "processExit" });

                    await flushUserStore();
                    client.destroy();
                    client.destroyed = true;

                    process.exit(0);
                }
            });
        }
    } catch (e) {
        console.error("Error while processing message!");
        console.error(e);
    }
});

// returns true if the interaction should go no further
const stopAbuse = async (interaction) => {
    const kind = interactionKind(interaction);
    const abuse = checkAbuse(interaction.user.id, kind);
    if (!abuse) return false;
    if (abuse.reason === "ignored") return true;

    console.warn(`Stopped a ${kind} from ${interaction.user.tag} (${interaction.user.id}), reason: ${abuse.reason}, until ${new Date(abuse.until).toISOString()}`);

    const { TOO_FAST, TOO_MANY_LOGINS, TOO_FAST_TIMEOUT, LOGIN_RATELIMIT_UNTIL } = s(interaction).error;
    const text = { speed: TOO_FAST, logins: TOO_MANY_LOGINS, timeout: TOO_FAST_TIMEOUT, busy: LOGIN_RATELIMIT_UNTIL }[abuse.reason];
    await interaction.reply({
        embeds: [basicEmbed(text.f({ t: Math.ceil(abuse.until / 1000) }))],
        flags: MessageFlags.Ephemeral
    }).catch(e => console.error("Could not tell a user to slow down!", e));
    return true;
}

client.on(Events.InteractionCreate, async (interaction) => {
    if (await stopAbuse(interaction)) return;

    let valorantUser;
    try {
        let maintenanceMessage;
        if (config.maintenanceMode) maintenanceMessage = config.status && config.status !== defaultConfig.status ? config.status : s(interaction).info.BOT_MAINTENANCE;
        else if (!areAllShardsReady()) maintenanceMessage = s(interaction).info.SHARDS_LOADING;
        if (maintenanceMessage) {
            if (interaction.isAutocomplete()) return await interaction.respond([]);
            return await interaction.reply({ content: maintenanceMessage, flags: MessageFlags.Ephemeral });
        }

        registerInteractionLocale(interaction);

        valorantUser = getUser(interaction.user.id);
    } catch (e) {
        console.error(e);
        return;
    }

    if (interaction.isCommand()) {
        let openedForm = false;
        try {
            console.log(`${interaction.user.tag} used /${interaction.commandName}`);
            switch (userContextCommands[interaction.commandName] || interaction.commandName) {
                case "shop": {
                    let targetUser = interaction.user;

                    const otherUser = interaction.options.getUser("user");
                    if (otherUser && otherUser.id !== interaction.user.id) {
                        const otherValorantUser = getUser(otherUser.id);
                        if (!otherValorantUser) return await interaction.reply({
                            embeds: [basicEmbed(s(interaction).error.NOT_REGISTERED_OTHER)]
                        });

                        if (!getSetting(otherUser.id, "othersCanViewShop")) return await interaction.reply({
                            embeds: [basicEmbed(s(interaction).error.OTHER_SHOP_DISABLED.f({ u: `<@${otherUser.id}>` }))]
                        });

                        targetUser = otherUser;
                    }
                    else if (!valorantUser) return await interaction.reply({
                        embeds: [basicEmbed(s(interaction).error.NOT_REGISTERED)],
                        flags: MessageFlags.Ephemeral
                    });

                    await defer(interaction);

                    const message = await ifStillAllowed(interaction, "shop", targetUser.id, () => fetchShop(interaction, getUser(targetUser.id), targetUser.id));
                    await replyWithComponents(interaction, message);

                    console.log(`Sent ${targetUser.tag}'s shop!`); // also logged if maintenance/login failed

                    break;
                }
                case "bundles": {
                    if (!valorantUser) return await interaction.reply({
                        embeds: [basicEmbed(s(interaction).error.NOT_REGISTERED)],
                        flags: MessageFlags.Ephemeral
                    });

                    await defer(interaction);

                    const message = await fetchBundles(interaction);
                    await replyWithComponents(interaction, message);

                    console.log(`Sent ${interaction.user.tag}'s bundle(s)!`);

                    break;
                }
                case "bundle": {
                    await defer(interaction);

                    const emoji = await VPEmoji(interaction);

                    // a suggestion has the uuid, because several bundles can have the same name
                    const chosenBundle = await getBundle(interaction.options.get("bundle").value);
                    if (chosenBundle?.uuid) return await replyWithComponents(interaction, await renderBundle(chosenBundle, interaction, emoji));

                    const searchQuery = interaction.options.get("bundle").value.replace(/collection|bundle/gi, "").trim();
                    const searchResults = withWords(await searchBundle(searchQuery, interaction, 25), searchQuery, interaction);

                    // if the name matches exactly, and there is only one with that name
                    const exactMatches = searchResults.filter(r => hasName(r.obj, searchQuery, interaction));

                    if (searchResults.length === 0) {
                        return await answer(interaction, {
                            embeds: [basicEmbed(s(interaction).error.BUNDLE_NOT_FOUND)],
                            flags: MessageFlags.Ephemeral
                        });
                    } else if (searchResults.length === 1 || exactMatches.length === 1) {
                        const bundle = (exactMatches[0] || searchResults[0]).obj;
                        const message = await renderBundle(bundle, interaction, emoji)

                        return await replyWithComponents(interaction, message);
                    } else {
                        const row = new ActionRowBuilder();

                        const options = bundleNames(onSaleFirst(searchResults), interaction).map(({ uuid, name, details, mark }) => ({
                            label: withMark(name, mark),
                            value: `bundle-${uuid}`,
                            ...(details && { description: details.slice(0, 100) })
                        }));

                        row.addComponents(new StringSelectMenuBuilder().setCustomId("bundle-select").setPlaceholder(s(interaction).info.BUNDLE_CHOICE_PLACEHOLDER).addOptions(options));

                        await replyWithComponents(interaction, {
                            embeds: [secondaryEmbed(s(interaction).info.BUNDLE_CHOICE)],
                            components: [row]
                        });
                    }

                    break;
                }
                case "nightmarket": {
                    if (!valorantUser) return await interaction.reply({
                        embeds: [basicEmbed(s(interaction).error.NOT_REGISTERED)],
                        flags: MessageFlags.Ephemeral
                    });

                    await defer(interaction);

                    const message = await ifStillAllowed(interaction, "nm", interaction.user.id, () => fetchNightMarket(interaction));
                    await replyWithComponents(interaction, message);

                    console.log(`Sent ${interaction.user.tag}'s night market!`);

                    break;
                }
                case "balance": {
                    if (!valorantUser) return await interaction.reply({
                        embeds: [basicEmbed(s(interaction).error.NOT_REGISTERED)],
                        flags: MessageFlags.Ephemeral
                    });

                    await defer(interaction);

                    const emojiPromises = [VPEmoji(interaction), RadEmoji(), KCEmoji()];
                    const message = await ifStillAllowed(interaction, "balance", interaction.user.id, async () => {
                        const { username } = getUser(interaction.user.id);
                        const balance = await getBalance(interaction.user.id);
                        if (!balance.success) return authFailureMessage(interaction, balance, s(interaction).error.AUTH_ERROR_BALANCE);

                        const [theVPEmoji, theRadEmoji, theKCEmoji] = await Promise.all(emojiPromises);
                        return {
                            embeds: [{ // move this to embed.js?
                                title: s(interaction).info.WALLET_HEADER.f({ u: username }, interaction),
                                color: VAL_COLOR_1,
                                fields: [
                                    { name: s(interaction).info.VPOINTS, value: `${theVPEmoji} ${balance.vp}`, inline: true },
                                    { name: s(interaction).info.RADIANITE, value: `${theRadEmoji || ""} ${balance.rad}`, inline: true },
                                    { name: s(interaction).info.KCREDIT, value: `${theKCEmoji || ""} ${balance.kc}`, inline: true }
                                ]
                            }]
                        };
                    });
                    await answer(interaction, message);
                    console.log(`Sent ${interaction.user.tag}'s balance!`);

                    break;
                }
                case "alert": {
                    if (!valorantUser) return await interaction.reply({
                        embeds: [basicEmbed(s(interaction).error.NOT_REGISTERED)],
                        flags: MessageFlags.Ephemeral
                    });

                    const channel = interaction.channel || await fetchChannel(interaction.channelId);
                    if (!canSendMessages(channel)) return await interaction.reply({
                        embeds: [basicEmbed(s(interaction).error.ALERT_NO_PERMS)]
                    });

                    await defer(interaction);

                    const failure = await alertsAuthFailure(interaction);
                    if (failure) return await answer(interaction, failure);

                    const searchQuery = interaction.options.get("skin").value
                    // a suggestion for a weapon or a collection has its uuid
                    const chosenGroup = isGroup(searchQuery) && await getAlertItem(searchQuery);
                    const found = !chosenGroup && await searchAlertItems(searchQuery, interaction, 5);
                    const searchResults = chosenGroup ? [{ obj: chosenGroup }] : [...found.groups.map(obj => ({ obj })), ...found.skins].slice(0, 25);

                    // filter out results for which the user already has an alert set up
                    const filteredResults = searchResults.filter(result => !alertExists(interaction.user.id, result.obj.uuid, valorantUser.puuid));
                    const exactMatch = chosenGroup ? searchResults[0] : searchResults.find(({ obj }) => !obj.type && hasName(obj, searchQuery, interaction));

                    if (filteredResults.length === 0 || exactMatch && !filteredResults.includes(exactMatch)) {
                        if (searchResults.length === 0) return await answer(interaction, {
                            embeds: [basicEmbed(s(interaction).error.SKIN_NOT_FOUND)]
                        });

                        const skin = (exactMatch || searchResults[0]).obj;
                        const otherAlert = alertExists(interaction.user.id, skin.uuid, valorantUser.puuid);
                        return await answer(interaction, {
                            embeds: [basicEmbed(s(interaction).error.DUPLICATE_ALERT.f({ s: await alertItemName(skin, interaction.channel, interaction), c: otherAlert.channel_id }))],
                            components: [removeAlertActionRow(interaction.user.id, skin.uuid, s(interaction).info.REMOVE_ALERT_BUTTON, valorantUser?.puuid)],
                            flags: MessageFlags.Ephemeral
                        });
                    } else if (filteredResults.length === 1 || exactMatch) {
                        const skin = (exactMatch || filteredResults[0]).obj;

                        const added = await createAlert(interaction, skin, valorantUser.puuid, message => answer(interaction, message));
                        if (!added) return await answer(interaction, accountGone(interaction));

                        return await warnIfNotSaved(interaction);
                    } else {
                        const row = new ActionRowBuilder();
                        const options = filteredResults.splice(0, 25).map(result => {
                            return {
                                label: (result.obj.type ? groupName(result.obj, interaction, true) : bothNames(result.obj.names, interaction)).slice(0, 100),
                                value: result.obj.type ? result.obj.uuid : `skin-${result.obj.uuid}`
                            }
                        });
                        row.addComponents(new StringSelectMenuBuilder().setCustomId(`skin-select/${accountKey(interaction.user.id, valorantUser.puuid)}`).setPlaceholder(s(interaction).info.ALERT_CHOICE_PLACEHOLDER).addOptions(options));

                        await answer(interaction, {
                            embeds: [secondaryEmbed(s(interaction).info.ALERT_CHOICE)],
                            components: [row]
                        });
                    }

                    break;
                }
                case "alerts": {
                    if (!valorantUser) return await interaction.reply({
                        embeds: [basicEmbed(s(interaction).error.NOT_REGISTERED)],
                        flags: MessageFlags.Ephemeral
                    });

                    await defer(interaction);

                    const message = await ifStillAllowed(interaction, "alerts", interaction.user.id, () => fetchAlerts(interaction));
                    await answer(interaction, message);

                    break;
                }
                case "update": {
                    if (!valorantUser) return await interaction.reply({
                        embeds: [basicEmbed(s(interaction).error.NOT_REGISTERED)],
                        flags: MessageFlags.Ephemeral,
                    });

                    const id = interaction.user.id;
                    await defer(interaction);
                    const authSuccess = await authUser(id);
                    if (!authSuccess.success) return await answer(interaction, authFailureMessage(interaction, authSuccess, s(interaction).error.AUTH_ERROR_GENERIC));

                    const user = getUser(id);
                    console.log(`Refreshing username & region for ${user.username}...`);

                    const [userInfo, region] = await Promise.all([
                        getUserInfo(user),
                        getRegion(user)
                    ]).catch(e => {
                        console.error("Could not refresh a username & region!", e);
                        return [];
                    });
                    if (!userInfo || !region) return await answer(interaction, authFailureMessage(interaction, { temporary: true }));

                    const updated = updateAccount(id, user.puuid, account => {
                        account.username = userInfo.username;
                        account.region = region;
                        account.lastFetchedData = Date.now();
                    });
                    if (!updated) return await answer(interaction, { embeds: [basicEmbed(s(interaction).error.NOT_REGISTERED)] }); // forgotten in the meantime

                    await answer(interaction, {
                        embeds: [basicEmbed(s(interaction).info.ACCOUNT_UPDATED.f({ u: updated.username }, interaction))],
                    });
                    await warnIfNotSaved(interaction);
                    break;
                }
                case "testalerts": {
                    if (!valorantUser) return await interaction.reply({
                        embeds: [basicEmbed(s(interaction).error.NOT_REGISTERED)],
                        flags: MessageFlags.Ephemeral
                    });

                    await defer(interaction);

                    const failure = await alertsAuthFailure(interaction);
                    if (failure) return await answer(interaction, failure);

                    const success = await testAlerts(interaction);

                    const embed = success ? secondaryEmbed(s(interaction).info.ALERT_TEST_SUCCESSFUL) : basicEmbed(s(interaction).error.ALERT_NO_PERMS);
                    await answer(interaction, { embeds: [embed] });

                    break;
                }
                case "cookies": {
                    const cookies = interaction.options.get("cookies")?.value;
                    openedForm = !cookies;
                    if (openedForm) return await interaction.showModal(cookiesModal(interaction));

                    await loginWithCookies(interaction, cookies);

                    break;
                }
                case "logout":
                case "forget": {
                    const accountCount = getNumberOfAccounts(interaction.user.id);
                    if (accountCount === 0) {
                        if (interaction.commandName === "forget") deleteWholeUser(interaction.user.id); // there may be damaged copies
                        return await interaction.reply({
                            embeds: [basicEmbed(s(interaction).error.NOT_REGISTERED)],
                            flags: MessageFlags.Ephemeral
                        });
                    }

                    const targetAccount = interaction.options.get("account")?.value;
                    let targetIndex;
                    if (targetAccount !== undefined) {
                        targetIndex = findTargetAccountIndex(interaction.user.id, targetAccount);

                        if (targetIndex === null) return await interaction.reply({
                            embeds: [basicEmbed(s(interaction).error.ACCOUNT_NOT_FOUND)],
                            flags: MessageFlags.Ephemeral
                        });

                        if (targetIndex > accountCount) return await interaction.reply({
                            embeds: [basicEmbed(s(interaction).error.ACCOUNT_NUMBER_TOO_HIGH.f({ n: accountCount }))],
                            flags: MessageFlags.Ephemeral
                        });
                    }

                    if (interaction.commandName === "logout") {
                        const username = logoutUser(interaction.user.id, targetIndex);
                        await interaction.reply({
                            embeds: [basicEmbed(s(interaction).info.LOGGED_OUT.f({ u: username }, interaction))],
                            flags: MessageFlags.Ephemeral
                        });
                    } else if (targetIndex) {
                        return await interaction.reply({ ...forgetAccountConfirmation(interaction, targetIndex), flags: MessageFlags.Ephemeral });
                    } else {
                        return await interaction.reply({ ...forgetConfirmation(interaction), flags: MessageFlags.Ephemeral });
                    }

                    await warnIfNotSaved(interaction);
                    break;
                }
                case "collection": {
                    let targetUser = interaction.user;

                    const otherUser = interaction.options.getUser("user");
                    if (otherUser && otherUser.id !== interaction.user.id) {
                        const otherValorantUser = getUser(otherUser.id);
                        if (!otherValorantUser) return await interaction.reply({
                            embeds: [basicEmbed(s(interaction).error.NOT_REGISTERED_OTHER)]
                        });

                        if (!getSetting(otherUser.id, "othersCanViewColl")) return await interaction.reply({
                            embeds: [basicEmbed(s(interaction).error.OTHER_COLLECTION_DISABLED.f({ u: `<@${otherUser.id}>` }))]
                        });

                        targetUser = otherUser;
                    }
                    else if (!valorantUser) return await interaction.reply({
                        embeds: [basicEmbed(s(interaction).error.NOT_REGISTERED)],
                        flags: MessageFlags.Ephemeral
                    });

                    await defer(interaction);

                    const weaponName = interaction.options.getString("weapon");
                    const message = await ifStillAllowed(interaction, "cl", targetUser.id, () => renderCollection(interaction, targetUser.id, weaponName));
                    await answer(interaction, message);

                    console.log(`Sent ${targetUser.tag}'s collection!`);

                    break;
                }
                case "battlepass": {
                    if (!valorantUser) return await interaction.reply({
                        embeds: [basicEmbed(s(interaction).error.NOT_REGISTERED)],
                        flags: MessageFlags.Ephemeral
                    });

                    await defer(interaction);

                    const message = await ifStillAllowed(interaction, "bp", interaction.user.id, () => renderBattlepassProgress(interaction));
                    await answer(interaction, message);

                    console.log(`Sent ${interaction.user.tag}'s battlepass!`);

                    break;
                }
                case "history": {
                    if (!valorantUser) return await interaction.reply({
                        embeds: [basicEmbed(s(interaction).error.NOT_REGISTERED)],
                        flags: MessageFlags.Ephemeral
                    });

                    await defer(interaction, true);
                    const query = interaction.options.get("skin")?.value.trim();
                    const matches = query ? withWords(await searchSkin(query, interaction, 100), query, interaction) : [];
                    const exact = matches.filter(({ obj }) => hasName(obj, query, interaction));
                    const uuids = (exact.length ? exact : matches).map(({ obj }) => obj.uuid);
                    const shown = exact.length ? l(exact[0].obj.names, interaction) : query || null; // a suggestion has the name in English
                    await answer(interaction, await ifStillAllowed(interaction, "history", interaction.user.id, () => renderHistory(interaction, 0, shown, uuids)));

                    break;
                }
                case "ranking": {
                    await defer(interaction);
                    await answer(interaction, await renderRanking(interaction));

                    break;
                }
                case "stats": {
                    await defer(interaction);

                    const skinName = (interaction.options.get("skin") || {}).value;

                    if (skinName) {
                        if (!config.trackStoreStats) return await answer(interaction, { embeds: [basicEmbed(s(interaction).error.STATS_DISABLED)] });

                        const skins = await searchSkin(skinName, interaction, 25);

                        if (skins.length === 0) {
                            return await answer(interaction, {
                                embeds: [basicEmbed(s(interaction).error.SKIN_NOT_FOUND)]
                            });
                        } else if (skins.length === 1 || skins.some(result => hasName(result.obj, skinName, interaction))) {
                            const skin = (skins.find(result => hasName(result.obj, skinName, interaction)) || skins[0]).obj;

                            const stats = getStatsFor(skin.uuid);

                            return await answer(interaction, {
                                embeds: [await statsForSkinEmbed(skin, stats, interaction)]
                            });
                        } else {
                            const row = new ActionRowBuilder();
                            const options = skins.map(result => {
                                return {
                                    label: l(result.obj.names, interaction).slice(0, 100),
                                    value: `skin-${result.obj.uuid}`
                                }
                            });
                            row.addComponents(new StringSelectMenuBuilder().setCustomId("skin-select-stats").setPlaceholder(s(interaction).info.ALERT_CHOICE_PLACEHOLDER).addOptions(options));

                            await answer(interaction, {
                                embeds: [secondaryEmbed(s(interaction).info.STATS_CHOICE)],
                                components: [row]
                            });
                        }

                    } else {
                        await answer(interaction, await allStatsEmbed(interaction, getOverallStats()));
                    }

                    break;
                }
                case "account": {
                    const userJson = readUserJson(interaction.user.id);

                    const accountCount = getNumberOfAccounts(interaction.user.id);
                    if (accountCount === 0) return await interaction.reply({
                        embeds: [basicEmbed(s(interaction).error.NOT_REGISTERED)],
                        flags: MessageFlags.Ephemeral
                    });

                    const targetAccount = interaction.options.get("account").value;
                    const targetIndex = findTargetAccountIndex(interaction.user.id, targetAccount);

                    if (targetIndex === null) return await interaction.reply({
                        embeds: [basicEmbed(s(interaction).error.ACCOUNT_NOT_FOUND)],
                        flags: MessageFlags.Ephemeral
                    });

                    if (targetIndex > accountCount) return await interaction.reply({
                        embeds: [basicEmbed(s(interaction).error.ACCOUNT_NUMBER_TOO_HIGH.f({ n: accountCount }))],
                        flags: MessageFlags.Ephemeral
                    });

                    const selected = switchAccount(interaction.user.id, targetIndex);
                    if (targetIndex === userJson.currentAccount) {
                        await interaction.reply({
                            embeds: [basicEmbed(s(interaction).info.ACCOUNT_ALREADY_SELECTED.f({ u: selected.username }, interaction, false))],
                            flags: MessageFlags.Ephemeral
                        });
                        return await warnIfNotSaved(interaction); // it may be selected, but not saved yet
                    }

                    await interaction.reply({
                        embeds: [basicEmbed(s(interaction).info.ACCOUNT_SWITCHED.f({ n: targetIndex, u: selected.username }, interaction))],
                    });
                    await warnIfNotSaved(interaction);
                    break;
                }
                case "accounts": {
                    const userJson = readUserJson(interaction.user.id);
                    if (!userJson) return await interaction.reply({
                        embeds: [basicEmbed(s(interaction).error.NOT_REGISTERED)],
                        flags: MessageFlags.Ephemeral
                    });

                    await interaction.reply(accountsListEmbed(interaction, userJson));

                    break;
                }
                case "settings": {
                    switch (interaction.options.getSubcommand()) {
                        case "view": return await handleSettingsViewCommand(interaction);
                        case "set": return await handleSettingsSetCommand(interaction);
                    }

                    break;
                }
                case "valstatus": {
                    if (!valorantUser) return await interaction.reply({
                        embeds: [basicEmbed(s(interaction).error.NOT_REGISTERED)],
                        flags: MessageFlags.Ephemeral
                    });
                    await defer(interaction);

                    const status = await fetchMaintenances(valorantUser.region).catch(e => console.error("Could not fetch the status of Valorant!", e));
                    await answer(interaction, status ? valMaintenancesEmbeds(interaction, status) : authFailureMessage(interaction, { temporary: true }));

                    break;
                }
                case "info": {
                    let guildCount, userCount;
                    if (client.shard) {
                        const guildCounts = await client.shard.fetchClientValues('guilds.cache.size');
                        guildCount = guildCounts.reduce((acc, guildCount) => acc + guildCount, 0);

                        const userCounts = await client.shard.broadcastEval(c => c.guilds.cache.reduce((acc, guild) => acc + guild.memberCount, 0));
                        userCount = userCounts.reduce((acc, guildCount) => acc + guildCount, 0);
                    } else {
                        guildCount = client.guilds.cache.size;

                        userCount = 0;
                        for (const guild of client.guilds.cache.values())
                            userCount += guild.memberCount;
                    }

                    const registeredUserCount = getUserList().length;

                    await interaction.reply(botInfoEmbed(interaction, client, guildCount, userCount, registeredUserCount, config.ownerName, config.status));

                    break;
                }
                case "profile": {
                    let targetUser = interaction.user;

                    const otherUser = interaction.options.getUser("user");
                    if (otherUser && otherUser.id !== interaction.user.id) {
                        const otherValorantUser = getUser(otherUser.id);
                        if (!otherValorantUser) return await interaction.reply({
                            embeds: [basicEmbed(s(interaction).error.NOT_REGISTERED_OTHER)]
                        });

                        if (!getSetting(otherUser.id, "othersCanViewProfile")) return await interaction.reply({
                            embeds: [basicEmbed(s(interaction).error.OTHER_PROFILE_DISABLED.f({ u: `<@${otherUser.id}>` }))]
                        });

                        targetUser = otherUser;
                    }
                    else if (!valorantUser) return await interaction.reply({
                        embeds: [basicEmbed(s(interaction).error.NOT_REGISTERED)],
                        flags: MessageFlags.Ephemeral
                    });

                    await defer(interaction);
                    const message = await ifStillAllowed(interaction, "profile", targetUser.id, async () => renderProfile(interaction, await getAccountInfo(getUser(targetUser.id)), targetUser.id));

                    await answer(interaction, message);

                    console.log(`Sent ${targetUser.tag}'s profile!`); // also logged if maintenance/login failed

                    break;
                }
                default: {
                    await interaction.reply({ content: s(interaction).info.UNHANDLED_COMMAND, flags: MessageFlags.Ephemeral });
                    break;
                }
            }
        } catch (e) {
            await handleError(e, interaction);
        } finally {
            if (!openedForm) await tellUndelivered(interaction); // there is no answer to follow
        }
    } else if (interaction.isStringSelectMenu()) {
        try {
            console.log(`${interaction.user.tag} selected an option from the dropdown with id ${interaction.customId}`);
            // menus for a new alert also have the account they were opened with
            let [selectType, menuAccount] = interaction.customId.startsWith("skin-select/") ? interaction.customId.split('/') : [interaction.customId];
            if (interaction.values[0].startsWith("levels") || interaction.values[0].startsWith("chromas")) selectType = "get-level-video"
            switch (selectType) {
                case "skin-select": {
                    if (interaction.message.interactionMetadata.user.id !== interaction.user.id) {
                        return await interaction.reply({
                            embeds: [basicEmbed(s(interaction).error.NOT_UR_MESSAGE_ALERT)],
                            flags: MessageFlags.Ephemeral
                        });
                    }

                    const chosenSkin = interaction.values[0].replace(/^skin-/, "");
                    const skin = await getAlertItem(chosenSkin);
                    if (!skin) return await interaction.reply({ embeds: [basicEmbed(s(interaction).error.SKIN_NOT_FOUND)], flags: MessageFlags.Ephemeral });

                    const puuid = menuAccount ? getAccountOfButton(interaction.user.id, menuAccount)?.puuid || menuAccount : valorantUser?.puuid;
                    const otherAlert = alertExists(interaction.user.id, chosenSkin, puuid);
                    if (otherAlert) return await interaction.reply({
                        embeds: [basicEmbed(s(interaction).error.DUPLICATE_ALERT.f({ s: await alertItemName(skin, interaction.channel, interaction), c: otherAlert.channel_id }))],
                        components: [removeAlertActionRow(interaction.user.id, otherAlert.uuid, s(interaction).info.REMOVE_ALERT_BUTTON, puuid)],
                        flags: MessageFlags.Ephemeral
                    });

                    const added = await createAlert(interaction, skin, puuid, message => interaction.update(message));
                    if (!added) return await interaction.reply({ ...accountGone(interaction), flags: MessageFlags.Ephemeral });

                    await warnIfNotSaved(interaction);

                    break;
                }
                case "skin-select-stats": {
                    if (interaction.message.interactionMetadata.user.id !== interaction.user.id) {
                        return await interaction.reply({
                            embeds: [basicEmbed(s(interaction).error.NOT_UR_MESSAGE_STATS)],
                            flags: MessageFlags.Ephemeral
                        });
                    }

                    const chosenSkin = interaction.values[0].substr(5);
                    const skin = await getSkin(chosenSkin) || unknownItem(interaction, chosenSkin);
                    const stats = getStatsFor(chosenSkin);

                    await interaction.update({
                        embeds: [await statsForSkinEmbed(skin, stats, interaction)],
                        components: []
                    });

                    break;
                }
                case "bundle-select": {
                    if (interaction.message.interactionMetadata.user.id !== interaction.user.id) {
                        return await interaction.reply({
                            embeds: [basicEmbed(s(interaction).error.NOT_UR_MESSAGE_BUNDLE)],
                            flags: MessageFlags.Ephemeral
                        });
                    }

                    const chosenBundle = interaction.values[0].substring(7);
                    const bundle = await getBundle(chosenBundle);
                    if (!bundle) return await interaction.reply({ embeds: [basicEmbed(s(interaction).error.BUNDLE_NOT_FOUND)], flags: MessageFlags.Ephemeral });

                    const emoji = await VPEmoji(interaction);
                    const message = await renderBundle(bundle, interaction, emoji);

                    await interaction.update(matchLayout(interaction.message, message));

                    break;
                }
                case "set-setting": {
                    await handleSettingDropdown(interaction);
                    await warnIfNotSaved(interaction);
                    break;
                }
                case "select-skin-with-level": {
                    const skinUuid = interaction.values[0];
                    const skin = await getSkin(skinUuid);
                    if (!skin) return await interaction.reply({ embeds: [basicEmbed(s(interaction).error.SKIN_NOT_FOUND)], flags: MessageFlags.Ephemeral });

                    const levelSelector = new StringSelectMenuBuilder()
                        .setCustomId(`select-skin-level`)
                        .setPlaceholder(s(interaction).info.SELECT_LEVEL_OF_SKIN)

                    for (let i = 0; i < skin.levels.length; i++) {
                        const level = skin.levels[i];
                        if (level.streamedVideo) {
                            let skinName = l(level.displayName, interaction);
                            if (skinName.length > 100) skinName = skinName.slice(0, 96) + " ...";
                            levelSelector.addOptions(
                                new StringSelectMenuOptionBuilder()
                                    .setLabel(`${skinName}`)
                                    .setValue(`levels/${level.uuid}/${skinUuid}`))
                        }
                    }

                    for (let i = 1; i < skin.chromas.length; i++) { // this change skips the default version of the skin because it is the same as level 1 (may work incorrectly, let me know if so)
                        const chromas = skin.chromas[i]
                        let chromaName = l(chromas.displayName, interaction);
                        if (chromaName.length > 100) chromaName = chromaName.slice(0, 96) + " ...";
                        levelSelector.addOptions(
                            new StringSelectMenuOptionBuilder()
                                .setLabel(`${chromaName}`)
                                .setValue(`chromas/${chromas.uuid}/${skinUuid}`))
                    }

                    await interaction.reply({ components: [new ActionRowBuilder().addComponents(levelSelector)], flags: MessageFlags.Ephemeral })
                    break;
                }
                case "get-level-video": {
                    const [type, uuid, skinUuid] = interaction.values[0].split('/');
                    const rawSkin = await getSkin(skinUuid);
                    const version = rawSkin?.[type]?.find(x => x.uuid === uuid);
                    const link = version && (version.streamedVideo || version.displayIcon || version.fullRender || rawSkin.icon);
                    if (!link) return await interaction.reply({ embeds: [basicEmbed(s(interaction).error.SKIN_NOT_FOUND)], flags: MessageFlags.Ephemeral });

                    const name = l(version.displayName, interaction);
                    await interaction.reply(mediaMessage(name, link));
                }
            }
        } catch (e) {
            await handleError(e, interaction);
        }
    } else if (interaction.isButton()) {
        try {
            console.log(`${interaction.user.tag} clicked ${interaction.customId}`);
            if (interaction.customId.startsWith("removealert/")) {
                const [, uuid, id, prefix] = interaction.customId.split('/');

                if (id !== interaction.user.id) return await interaction.reply({
                    embeds: [basicEmbed(s(interaction).error.NOT_UR_ALERT)],
                    flags: MessageFlags.Ephemeral
                });

                await defer(interaction, true);

                const success = removeAlert(id, uuid, prefix);
                if (success) {
                    const skin = await getAlertItem(uuid);

                    const channel = interaction.channel || await fetchChannel(interaction.channelId);
                    await answer(interaction, {
                        embeds: [basicEmbed(s(interaction).info.ALERT_REMOVED.f({ s: await alertItemName(skin, channel, interaction) }))],
                        flags: MessageFlags.Ephemeral
                    });
                    await warnIfNotSaved(interaction);

                    if (interaction.message.flags.has(MessageFlags.Ephemeral)) return; // message is ephemeral

                    // "interaction" is deprecated, but its replacement doesn't have the command name
                    if (interaction.message.interaction?.commandName === "alert") { // if the message is the response to /alert
                        await interaction.message.delete().catch(() => { });
                    } else if (interaction.message.interaction?.commandName === "alerts" && getUser(id)?.puuid.startsWith(prefix)) { // the list, if its account is still selected
                        const firstNumber = interaction.message.embeds[0]?.fields[0]?.name.match(/\d+/)?.[0] || 1;
                        const page = await ifStillAllowed(interaction, "alerts", id, async () => {
                            const alerts = await filteredAlertsForUser(interaction);
                            const lastPage = Math.max(0, Math.ceil(alerts.length / config.alertsPerPage) - 1);
                            return await alertsPageEmbed(interaction, alerts, Math.min(Math.floor((firstNumber - 1) / config.alertsPerPage), lastPage), await VPEmoji(interaction));
                        });
                        await interaction.message.edit(matchLayout(interaction.message, page)).catch(() => { });
                    } else if (interaction.message.interaction?.commandName === "alerts" || !interaction.message.interactionMetadata) { // or the message is an automatic alert
                        const components = editButton(interaction.message, interaction.customId, { label: s(interaction).info.ALERT_REMOVED_BUTTON, disabled: true });
                        await interaction.message.edit({ components }).catch(() => { });
                    }
                } else {
                    await answer(interaction, { embeds: [basicEmbed(s(interaction).error.GHOST_ALERT)], flags: MessageFlags.Ephemeral });
                }
            } else if (interaction.customId.startsWith("signin/")) {
                const [, id] = interaction.customId.split('/');
                if (id !== interaction.user.id) return await interaction.reply({
                    embeds: [basicEmbed(s(interaction).error.NOT_UR_MESSAGE_GENERIC)],
                    flags: MessageFlags.Ephemeral
                });

                await interaction.showModal(cookiesModal(interaction));
            } else if (interaction.customId.startsWith("forget-account/")) { // also ephemeral
                const puuid = getAccountOfButton(interaction.user.id, interaction.customId.split('/')[1])?.puuid;
                const number = puuid && findTargetAccountIndex(interaction.user.id, puuid);
                const text = number ? s(interaction).info.SPECIFIC_ACCOUNT_DELETED.f({ n: number, u: deleteUser(interaction.user.id, number) }) : s(interaction).error.ACCOUNT_NOT_FOUND;

                await interaction.update({ embeds: [basicEmbed(text)], components: [] });
                await warnIfNotSaved(interaction);
            } else if (interaction.customId.startsWith("forget")) { // the message is ephemeral, so nobody else can press it
                // they added or deleted accounts after seeing the message, so ask again
                if (getNumberOfAccounts(interaction.user.id) && interaction.customId !== forgetButtonId(interaction.user.id)) {
                    return await interaction.update(forgetConfirmation(interaction));
                }

                deleteWholeUser(interaction.user.id);
                console.log(`${interaction.user.tag} deleted their account`);

                await interaction.update({
                    embeds: [basicEmbed(s(interaction).info.ACCOUNT_DELETED)],
                    components: []
                });
                await warnIfNotSaved(interaction);
            } else if (interaction.customId.startsWith("changealertspage")) {
                const [, id, pageIndex] = interaction.customId.split('/');

                if (id !== interaction.user.id) return await interaction.reply({
                    embeds: [basicEmbed(s(interaction).error.NOT_UR_ALERT)],
                    flags: MessageFlags.Ephemeral
                });

                await updateAlertsPage(interaction, parseInt(pageIndex));
            } else if (interaction.customId.startsWith("changehistorypage/")) { // these messages are ephemeral, so nobody else can press them
                await updateHistoryPage(interaction, parseInt(interaction.customId.split('/')[2]));
            } else if (interaction.customId.startsWith("deletehistory/")) {
                const [, step, key] = interaction.customId.split('/');
                const account = getAccountOfButton(interaction.user.id, key);
                if (!account) return await interaction.reply({ ...accountGone(interaction), flags: MessageFlags.Ephemeral });
                if (step === "ask") return await interaction.reply({ ...deleteHistoryConfirmation(interaction, account), flags: MessageFlags.Ephemeral });
                if (step !== "yes") return await interaction.update({ embeds: [basicEmbed(s(interaction).info.HISTORY_KEPT)], components: [] });
                if (isTooSoon(interaction)) return await interaction.reply({ embeds: [basicEmbed(s(interaction).info.HISTORY_DELETE_TOO_SOON)], flags: MessageFlags.Ephemeral });

                clearShopHistory(account.puuid);
                console.log(`${interaction.user.tag} deleted their past shops`);
                await interaction.update({ embeds: [basicEmbed(s(interaction).info.HISTORY_DELETED.f({ u: historyAccountName(interaction, account) }))], components: [] });
            } else if (interaction.customId.startsWith("changestatspage")) {
                const [, id, pageIndex] = interaction.customId.split('/');

                if (id !== interaction.user.id) return await interaction.reply({
                    embeds: [basicEmbed(s(interaction).error.NOT_UR_MESSAGE_STATS)],
                    flags: MessageFlags.Ephemeral
                });

                await interaction.update(await allStatsEmbed(interaction, await getOverallStats(), parseInt(pageIndex)));
            } else if (interaction.customId.startsWith("clpage/")) {
                const [, id, page] = interaction.customId.split('/');
                await updateCollection(interaction, id, Number(page));
            } else if (interaction.customId.startsWith("clswitch/")) {
                const [, mode, id] = interaction.customId.split('/');
                await updateCollection(interaction, id, 0, undefined, mode === "s");
            } else if (interaction.customId.startsWith("clwpage/")) {
                const [, weapon, id, page] = interaction.customId.split('/');
                await updateCollection(interaction, id, Number(page), weapon);
            } else if (interaction.customId.startsWith("viewbundle")) {
                const [, id, uuid] = interaction.customId.split('/');

                if (id !== interaction.user.id) return await interaction.reply({
                    embeds: [basicEmbed(s(interaction).error.NOT_UR_MESSAGE_BUNDLE)],
                    flags: MessageFlags.Ephemeral
                });

                const bundle = await getBundle(uuid);
                if (!bundle) return await interaction.reply({ embeds: [basicEmbed(s(interaction).error.BUNDLE_NOT_FOUND)], flags: MessageFlags.Ephemeral });
                const emoji = await VPEmoji(interaction);
                await interaction.update(matchLayout(interaction.message, {
                    components: [],
                    ...await renderBundle(bundle, interaction, emoji),
                }));
            } else if (interaction.customId.startsWith("account")) {

                const [, customId, id, accountIndex] = interaction.customId.split('/');

                const switching = !["accessory", "daily", "c"].includes(accountIndex);
                const page = customId.split("-")[0];
                const puuid = switching && getAccountOfButton(id, accountIndex)?.puuid;
                const refusal = accountButtonRefusal(interaction, page, id, switching)
                    || switching && !puuid && s(interaction).error.ACCOUNT_NOT_FOUND;
                if (refusal) return await interaction.reply({
                    embeds: [basicEmbed(refusal)],
                    flags: MessageFlags.Ephemeral
                });

                const original = interaction.message.components.map(component => component.toJSON());
                await interaction.update(matchLayout(interaction.message, {
                    components: editButton(interaction.message, interaction.customId, loadingButton(s(interaction).info.LOADING))
                }));

                try {
                    if (switching && !switchAccount(id, findTargetAccountIndex(id, puuid))) { // deleted right after the click
                        await interaction.editReply({ components: original });
                        return await interaction.followUp({ ...accountGone(interaction), flags: MessageFlags.Ephemeral });
                    }

                    const newMessage = await ifStillAllowed(interaction, page, id, () => accountPage(interaction, customId, id));

                    // the buttons may have been turned off while it was loading, but the message can still be seen
                    const buttonRefusal = !viewRefusal(interaction, page, id) && accountButtonRefusal(interaction, page, id, switching);
                    if (buttonRefusal) {
                        await interaction.editReply({ components: original });
                        return await interaction.followUp({ embeds: [basicEmbed(buttonRefusal)], flags: MessageFlags.Ephemeral });
                    }
                    if (!newMessage.components) newMessage.components = switchAccountButtons(interaction, customId, true, false, id);

                    await interaction.editReply(matchLayout(interaction.message, newMessage));
                    if (switching) await warnIfNotSaved(interaction);
                } catch (e) {
                    // otherwise the button would say that it's loading forever
                    await interaction.editReply({ components: original }).catch(e => console.error("Could not restore a message!", e));
                    throw e;
                }
            } else if (interaction.customId.startsWith("gotopage")) {
                let [, pageId, userId, max] = interaction.customId.split('/');
                let weaponTypeIndex
                if(pageId === 'clwpage') [, pageId, weaponTypeIndex, userId, max] = interaction.customId.split('/');

                if (userId !== interaction.user.id){
                    if (pageId === 'changestatspage'){
                        return await interaction.reply({
                            embeds: [basicEmbed(s(interaction).error.NOT_UR_MESSAGE_STATS)],
                            flags: MessageFlags.Ephemeral
                        });
                    }else if (pageId === 'changealertspage'){
                        return await interaction.reply({
                            embeds: [basicEmbed(s(interaction).error.NOT_UR_ALERT)],
                            flags: MessageFlags.Ephemeral
                        });
                    }
                }

                const modal = new ModalBuilder()
                    .setCustomId(`gotopage/${pageId}${weaponTypeIndex ? `/${weaponTypeIndex}`: ''}/${userId}/${max}`)
                    .setTitle(s(interaction).modal.PAGE_TITLE);

                const pageInput = new TextInputBuilder()
                    .setMinLength(1)
                    .setMaxLength(calcLength(max))
                    .setPlaceholder(s(interaction).modal.PAGE_INPUT_PLACEHOLDER)
                    .setRequired(true)
                    .setCustomId('pageIndex')
                    .setStyle(TextInputStyle.Short);

                modal.addLabelComponents(new LabelBuilder()
                    .setLabel(s(interaction).modal.PAGE_INPUT_LABEL.f({max: max}))
                    .setTextInputComponent(pageInput));
                await interaction.showModal(modal);
            }
        } catch (e) {
            await handleError(e, interaction);
        }
    } else if (interaction.isModalSubmit()){
        try {
            if (interaction.customId === "cookies") {
                // the text box accepts several lines, but a cookie header can't have any
                await loginWithCookies(interaction, interaction.fields.getTextInputValue("cookies").trim().replace(/\s*[\r\n]+\s*/g, " "));
            } else if (interaction.customId.startsWith("gotopage")) {
                let [, pageId, userId, max] = interaction.customId.split('/');
                let weaponTypeIndex
                if(pageId === 'clwpage') [, pageId, weaponTypeIndex, userId, max] = interaction.customId.split('/');
                const pageIndex = interaction.fields.getTextInputValue('pageIndex');

                if(isNaN(Number(pageIndex))){
                    return await interaction.reply({
                        embeds: [basicEmbed(s(interaction).error.NOT_A_NUMBER)],
                        flags: MessageFlags.Ephemeral
                    });
                }else if(Number(pageIndex) > max || Number(pageIndex) <= 0){
                    return await interaction.reply({
                        embeds: [basicEmbed(s(interaction).error.INVALID_PAGE_NUMBER.f({max: max}))],
                        flags: MessageFlags.Ephemeral
                    });
                }

                switch (pageId) {
                    case "clpage":
                    case "clwpage":
                        await updateCollection(interaction, userId, Number(pageIndex) - 1, weaponTypeIndex);
                        break;
                    case "changealertspage": await updateAlertsPage(interaction, pageIndex - 1); break;
                    case "changehistorypage": await updateHistoryPage(interaction, pageIndex - 1); break;
                    case "changestatspage": await interaction.update(await allStatsEmbed(interaction, await getOverallStats(), parseInt(pageIndex-1)));break;
                }
            }
        } catch (e) {
            await handleError(e, interaction);
        }
    } else if (interaction.isAutocomplete()) {
        try {
            // console.log("Received autocomplete interaction from " + interaction.user.tag);
            if (interaction.commandName === "alert") {
                const focusedValue = interaction.options.getFocused();
                const { groups, skins } = await searchAlertItems(focusedValue, interaction, focusedValue ? 3 : 5);

                await interaction.respond([
                    ...groups.map(group => ({ name: groupName(group, interaction, true).slice(0, 100), value: group.uuid })),
                    ...nameChoices(skins, interaction)
                ]);
            } else if (interaction.commandName === "history") {
                // the skins of their saved shops go first, because the others have nothing to show
                const focusedValue = interaction.options.getFocused(), saved = skinsInHistory(interaction.user.id);
                const searchResults = focusedValue.trim() ? withWords(await searchSkin(focusedValue, interaction, 100), focusedValue, interaction)
                    : (await Promise.all(saved.slice(0, 20).map(uuid => getSkin(uuid)))).filter(Boolean).map(obj => ({ obj }));
                const isSaved = ({ obj }) => saved.includes(obj.uuid);

                await interaction.respond(nameChoices([...searchResults.filter(isSaved), ...searchResults.filter(result => !isSaved(result))], interaction));
            } else if (interaction.commandName === "stats") {
                const focusedValue = interaction.options.getFocused();
                const searchResults = await searchSkin(focusedValue, interaction, 25);

                await interaction.respond(nameChoices(withWords(searchResults, focusedValue, interaction), interaction));
            } else if (interaction.commandName === "bundle") {

                const focusedValue = interaction.options.getFocused();
                const searchResults = await searchBundle(focusedValue, interaction, 25);

                await interaction.respond(bundleNames(onSaleFirst(withWords(searchResults, focusedValue, interaction)).slice(0, 10), interaction).map(({ uuid, name, details, repeated, mark }) =>
                    ({ name: withMark(repeated && details ? `${name} - ${details}` : name, mark), value: uuid })));
            } else if (["account", "forget", "logout"].includes(interaction.commandName)) {
                const focusedValue = interaction.options.getFocused();

                const userJson = readUserJson(interaction.user.id);
                if (!userJson) return await interaction.respond([]);

                const values = [];
                for (const [index, account] of userJson.accounts.entries()) {
                    let name = account.username || s(interaction).info.NO_USERNAME;
                    if (values.find(a => a.name === name)) name += ` (${index + 1})`;

                    // not its number, which changes if another account is deleted
                    values.push({ name, value: account.puuid });
                }

                const filteredValues = fuzzysort.go(focusedValue, values, {
                    key: "name",
                    threshold: 0.5,
                    all: true, // show them before anything is typed
                    limit: config.maxAccountsPerUser <= 10 ? config.maxAccountsPerUser : 10
                });

                await interaction.respond(filteredValues.map(value => value.obj));
            }
        } catch (e) {
            console.error(e);
            // await handleError(e, interaction); // unknown interaction happens quite often
        }
    }
});

// what someone can have an alert for. if only the name of a weapon or a collection has those words, the skins that look a bit like them aren't offered
const searchAlertItems = async (query, interaction, maxGroups) => {
    const groups = await searchGroups(query, interaction, maxGroups);
    const results = await searchSkin(query, interaction, 25), skins = withWords(results, query, interaction);
    return { groups, skins: groups.length && query.trim() && skins === results ? [] : skins };
}

// saves an alert for a skin or a group of skins, and sends the answer. returns false if the account was deleted in the meantime
const createAlert = async (interaction, item, puuid, send) => {
    const id = interaction.user.id;
    const alert = { uuid: item.uuid, channel_id: interaction.channelId };
    const shop = getAccountWithPuuid(id, puuid)?.auth && getShopCache(puuid);
    const onSale = shop && { ...shop.offers, nightMarket: shop.night_market, bundles: shop.bundles };
    const finds = shop ? await findOnSale([alert], onSale) : [];
    const toldAll = shop && await canFindAll([alert], onSale);
    if (!addAlert(id, alert, puuid)) return false;

    await send({
        embeds: [await skinChosenEmbed(interaction, item, finds)],
        components: [removeAlertActionRow(id, item.uuid, s(interaction).info.REMOVE_ALERT_BUTTON, puuid)]
    });
    // only now, so that a check still tells them if they didn't get the answer. it also tells about what didn't fit
    rememberAnswer(id, alert, puuid, finds.slice(0, MAX_FOUND), toldAll && shop.offers.expires);
    return true;
}

// whether that is the name of a skin or a bundle, in English or in the language of the user
const hasName = ({ names }, name, interaction) => [l(names, interaction), names[DEFAULT_VALORANT_LANG]]
    .some(n => n?.toLowerCase() === name.trim().toLowerCase());

// the name in the language of the user, and the one in English if it's another, because that's how players call it
const bothNames = (names, interaction) => {
    const name = l(names, interaction), english = names[DEFAULT_VALORANT_LANG];
    return name === english ? name : `${name} (${english})`;
}

// the results with words that start with everything that was typed ("oni" isn't in "Dracónico"), or that have it anywhere,
// or all of them if none does. some languages don't separate words, so this only looks at the letters of those that do
export const withWords = (results, query, interaction) => {
    const simplify = (text) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
    const words = simplify(query).trim().split(/\s+/);
    const starts = words.map(word => new RegExp(`(?<![\\p{Script=Latin}\\p{Script=Cyrillic}])${word.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")}`, "u"));
    // like the search, this also looks at the language of the user if the bot only shows the names in English
    const languages = [valorantLanguage(interaction), DEFAULT_VALORANT_LANG];
    const named = results.map(result => ({ result, name: simplify(languages.map(language => result.obj.names[language]).join(" ")) }));

    for (const matches of [name => starts.every(start => start.test(name)), name => words.every(word => name.includes(word))]) {
        const found = named.filter(({ name }) => matches(name));
        if (found.length) return found.map(({ result }) => result);
    }
    return results;
}

// suggestions while typing
const nameChoices = (results, interaction) => {
    const names = new Map(results.map(({ obj }) => [obj.names[DEFAULT_VALORANT_LANG], bothNames(obj.names, interaction)]));
    return [...names].slice(0, 5).map(([value, name]) => ({ name: name.slice(0, 100), value: value.slice(0, 100) }));
}

const isOnSale = (bundle) => bundle.expires > Date.now() / 1000;
const onSaleFirst = (results) => [...results].sort((a, b) => isOnSale(b.obj) - isOnSale(a.obj));

// Discord allows 100 characters, and the mark has to fit
const withMark = (name, mark) => name.slice(0, 100 - mark.length) + mark;

// some bundles have the same name (e.g. Magepunk), so those have a number
const bundleNames = (results, interaction) => {
    const names = results.map(({ obj }) => bothNames(obj.names, interaction));
    return results.map(({ obj }, i) => {
        const { uuid, subNames, descriptions } = obj;
        const before = names.slice(0, i).filter(name => name === names[i]).length;
        return {
            uuid,
            name: before ? `${names[i].slice(0, 95)} ${before + 1}` : names[i],
            details: [subNames, descriptions].filter(Boolean).map(names => l(names, interaction)).filter(Boolean).join(" - "),
            repeated: names.filter(name => name === names[i]).length > 1,
            mark: isOnSale(obj) ? ` - ${s(interaction).info.BUNDLE_ON_SALE}` : ""
        };
    });
}

const warnIfNotSaved = async (interaction) => {
    if (!await isUserSaved(interaction.user.id)) await interaction.followUp({
        embeds: [basicEmbed(s(interaction).error.NOT_SAVED_YET)],
        flags: MessageFlags.Ephemeral
    });
}

// which setting lets other people see what each account/ button shows
const viewSettings = {
    shop: ["othersCanViewShop", "OTHER_SHOP_DISABLED"],
    accessoryshop: ["othersCanViewShop", "OTHER_SHOP_DISABLED"],
    nm: ["othersCanViewShop", "OTHER_SHOP_DISABLED"],
    cl: ["othersCanViewColl", "OTHER_COLLECTION_DISABLED"],
    clw: ["othersCanViewColl", "OTHER_COLLECTION_DISABLED"],
    profile: ["othersCanViewProfile", "OTHER_PROFILE_DISABLED"],
    comphistory: ["othersCanViewProfile", "OTHER_PROFILE_DISABLED"],
    bp: ["othersCanViewProfile", "OTHER_PROFILE_DISABLED"]
};

// returns why someone can't see a page of this user, or null if they can
const viewRefusal = (interaction, page, id) => {
    const { error } = s(interaction), isOwner = id === interaction.user.id;
    if (!getUser(id)) return isOwner ? error.NOT_REGISTERED : error.NOT_REGISTERED_OTHER;
    if (isOwner) return null;

    const [setting, disabledText] = viewSettings[page] || [];
    if (!setting) return error.NOT_UR_MESSAGE_GENERIC;
    return getSetting(id, setting) ? null : error[disabledText].f({ u: `<@${id}>` });
}

// returns why someone can't press an account/ button, or null if they can
const accountButtonRefusal = (interaction, page, id, switching) => {
    // the selected account is saved, so only its owner can change it
    if (id !== interaction.user.id && getUser(id) && (switching || !getSetting(id, "othersCanUseAccountButtons"))) return s(interaction).error.NOT_UR_MESSAGE_GENERIC;
    return viewRefusal(interaction, page, id);
}

// they may have changed their settings, or deleted their account, while we waited for Riot
const ifStillAllowed = async (interaction, page, id, render) => {
    const puuid = getUser(id)?.puuid;
    let message, failure;
    try {
        message = await render();
    } catch (e) {
        failure = e;
    }

    const refusal = viewRefusal(interaction, page, id);
    if (refusal) return { embeds: [basicEmbed(refusal)], components: [] };
    if (!getAccountWithPuuid(id, puuid)) return await ifStillAllowed(interaction, page, id, render); // show the account that is selected now
    if (failure) throw failure;
    return message;
}

const forgetButtonId = (id) => "forget/" + createHash("sha256").update(readUserJson(id).accounts.map(a => a.puuid).join()).digest("hex").slice(0, 32);

const forgetConfirmation = (interaction) => ({
    embeds: [basicEmbed(s(interaction).info.FORGET_CONFIRM)],
    components: [new ActionRowBuilder().addComponents(new ButtonBuilder()
        .setCustomId(forgetButtonId(interaction.user.id))
        .setStyle(ButtonStyle.Danger)
        .setLabel(s(interaction).info.FORGET_BUTTON))]
});

const forgetAccountConfirmation = (interaction, number) => {
    const { puuid, username } = readUserJson(interaction.user.id).accounts[number - 1];
    return {
        embeds: [basicEmbed(s(interaction).info.FORGET_ACCOUNT_CONFIRM.f({ u: `${number}. ${username || s(interaction).info.NO_USERNAME}` }))],
        components: [new ActionRowBuilder().addComponents(new ButtonBuilder()
            .setCustomId(`forget-account/${accountKey(interaction.user.id, puuid)}`)
            .setStyle(ButtonStyle.Danger)
            .setLabel(s(interaction).info.FORGET_ACCOUNT_BUTTON))]
    };
}

const accountPage = async (interaction, customId, id) => {
    switch (customId) {
        case "shop": return await fetchShop(interaction, getUser(id), id, "daily");
        case "accessoryshop": return await fetchShop(interaction, getUser(id), id, "accessory");
        case "nm": return await fetchNightMarket(interaction, id);
        case "bp": return await renderBattlepassProgress(interaction, id);
        case "alerts": return await fetchAlerts(interaction);
        case "history": return await renderHistory(interaction);
        case "cl": return await renderCollection(interaction, id);
        case "profile": return await renderProfile(interaction, await getAccountInfo(getUser(id)), id);
        case "comphistory": {
            const user = getUser(id);
            return await renderCompetitiveMatchHistory(interaction, await getAccountInfo(user), await fetchMatchHistory(user, "competitive"), id);
        }
        default: { // clw-<number>
            const weaponName = Object.keys(WeaponTypeUuid)[parseInt(customId.split("-")[1])];
            return await renderCollection(interaction, id, weaponName);
        }
    }
}

const updateAlertsPage = async (interaction, page) => {
    const emojiString = await VPEmoji(interaction);
    const message = await ifStillAllowed(interaction, "alerts", interaction.user.id, async () => alertsPageEmbed(interaction, await filteredAlertsForUser(interaction), page, emojiString));
    await interaction.update(matchLayout(interaction.message, message));
}

const updateHistoryPage = async (interaction, page) => {
    const message = await ifStillAllowed(interaction, "history", interaction.user.id, () => renderHistory(interaction, page));
    await interaction.update(matchLayout(interaction.message, message));
}

const updateCollection = async (interaction, id, page, weaponIndex, single=false) => {
    if (id !== interaction.user.id && !getSetting(id, "othersCanViewColl")) {
        return await interaction.reply({
            embeds: [basicEmbed(s(interaction).error.OTHER_COLLECTION_DISABLED.f({ u: `<@${id}>` }))],
            flags: MessageFlags.Ephemeral
        });
    }

    await interaction.deferUpdate();
    const weaponPage = weaponIndex !== undefined;
    let failure;
    const message = await ifStillAllowed(interaction, "cl", id, async () => {
        const user = getUser(id);
        const result = await (weaponPage ? getSkins(user) : getLoadout(user));
        if (!result.success) {
            failure = result;
            return null;
        }

        if (weaponPage) {
            const weapon = Object.values(WeaponTypeUuid)[Number(weaponIndex)];
            return await collectionOfWeaponEmbed(interaction, id, user, weapon, result.skins, page);
        }
        if (single) return await skinCollectionSingleEmbed(interaction, id, user, result);
        return await skinCollectionPageEmbed(interaction, id, user, result, page);
    });
    if (!message) return await interaction.followUp(authFailureMessage(interaction, failure, s(interaction).error.AUTH_ERROR_COLLECTION, true));
    await interaction.editReply(message);
}

const cookiesModal = (interaction) => new ModalBuilder()
    .setCustomId("cookies")
    .setTitle(s(interaction).modal.COOKIES_TITLE)
    .addLabelComponents(new LabelBuilder()
        .setLabel(s(interaction).modal.COOKIES_INPUT_LABEL)
        .setDescription(s(interaction).modal.COOKIES_INPUT_DESCRIPTION)
        .setTextInputComponent(new TextInputBuilder()
            .setCustomId("cookies")
            .setStyle(TextInputStyle.Paragraph)));

const loginWithCookies = async (interaction, cookies) => {
    const since = deletionMark(interaction.user.id);
    await defer(interaction, true);

    cookies = parseCookieInput(cookies);
    if (!looksLikeSsid(cookies)) return await answer(interaction, { embeds: [basicEmbed(s(interaction).error.NOT_A_COOKIE)] });

    let success = await queueCookiesLogin(interaction.user.id, cookies, null, since);
    if (success.inQueue) success = await waitForAuthQueueResponse(success);

    const user = getUser(interaction.user.id);
    let embed;
    if (success.success && user) {
        console.log(`${interaction.user.tag} logged in as ${user.username} using cookies`)
        embed = basicEmbed(s(interaction).info.LOGGED_IN.f({ u: user.username }));

        // they may have missed today's shop while signed out
        if (config.refreshSkins) checkAlerts({ onlyId: interaction.user.id });
    } else if (success.deleted) {
        embed = basicEmbed(user ? s(interaction).error.ACCOUNT_NOT_FOUND : s(interaction).info.ACCOUNT_DELETED);
    } else if (success.tooManyAccounts) {
        embed = basicEmbed(s(interaction).error.TOO_MANY_ACCOUNTS.f({ n: config.maxAccountsPerUser }));
    } else if (success.rateLimit || success.temporary) {
        console.log(`${interaction.user.tag} could not log in, because Riot didn't answer properly`);
        embed = basicEmbed(s(interaction).error.RIOT_UNAVAILABLE);
    } else {
        console.log(`${interaction.user.tag} cookies login failed`);
        embed = basicEmbed(s(interaction).error.INVALID_COOKIES);
    }

    await answer(interaction, {
        embeds: [embed],
        flags: MessageFlags.Ephemeral
    });
    if (success.success) await warnIfNotSaved(interaction);
}

const handleError = async (e, interaction) => {
    const message = s(interaction).error.GENERIC_ERROR;
    try {
        const embed = basicEmbed(message);
        if (interaction.deferred || interaction.replied) await answer(interaction, { embeds: [embed], flags: MessageFlags.Ephemeral });
        else await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
        console.error(e);
    } catch (e2) {
        console.error("There was a problem while trying to handle an error!\nHere's the original error:");
        console.error(e);
        console.error("\nAnd here's the error while trying to handle it:");
        console.error(e2);
    }
}

// don't crash the bot, no matter what!
process.on("uncaughtException", (err) => {
    console.error("Uncaught exception!");
    console.error(err.stack || err);
});

export const startBot = () => {
    if (!config.ownerId) console.warn("No ownerId set, so admin commands (@bot !...) are disabled.");

    console.log("Logging in...");
    client.login(config.token).catch(async e => {
        console.error("Could not log in to Discord!", e);
        await flushUserStore();
        process.exit(1); // let the host restart the bot
    });
}
