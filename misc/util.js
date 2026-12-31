import {rarityEmoji} from "../discord/emoji.js";
import {ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, PermissionsBitField} from "discord.js";
import {getItem, getRarity} from "../valorant/cache.js";

import https from "https";
import http from "http";
import fs from "fs";
import {DEFAULT_LANG, l, s, valToDiscLang} from "./languages.js";
import {client} from "../discord/bot.js";
import {getUser} from "../valorant/auth.js";
import config from "./config.js";
import {checkRateLimit} from "./rateLimit.js";

const tlsCiphers = [
    'TLS_CHACHA20_POLY1305_SHA256',
    'TLS_AES_128_GCM_SHA256',
    'TLS_AES_256_GCM_SHA384',
    'ECDHE-ECDSA-CHACHA20-POLY1305',
    'ECDHE-RSA-CHACHA20-POLY1305',
    'ECDHE-ECDSA-AES128-SHA256',
    'ECDHE-RSA-AES128-SHA256',
    'ECDHE-ECDSA-AES256-GCM-SHA384',
    'ECDHE-RSA-AES256-GCM-SHA384',
    'ECDHE-ECDSA-AES128-SHA',
    'ECDHE-RSA-AES128-SHA',
    'ECDHE-ECDSA-AES256-SHA',
    'ECDHE-RSA-AES256-SHA',
    'RSA-PSK-AES128-GCM-SHA256',
    'RSA-PSK-AES256-GCM-SHA384',
    'RSA-PSK-AES128-CBC-SHA',
    'RSA-PSK-AES256-CBC-SHA',
];

const tlsSigAlgs = [
    'ecdsa_secp256r1_sha256',
    'rsa_pss_rsae_sha256',
    'rsa_pkcs1_sha256',
    'ecdsa_secp384r1_sha384',
    'rsa_pss_rsae_sha384',
    'rsa_pkcs1_sha384',
    'rsa_pss_rsae_sha512',
    'rsa_pkcs1_sha512',
    'rsa_pkcs1_sha1',
]

// all my homies hate node-fetch
export const fetch = (url, options={}) => {
    if(config.logUrls) console.log("Fetching url " + url.substring(0, 200) + (url.length > 200 ? "..." : ""));

    let timer;
    return new Promise((resolve, reject) => {
        const req = https.request(url, {
            agent: options.proxy,
            method: options.method || "GET",
            headers: {
                cookie: "dummy=cookie", // set dummy cookie, helps with cloudflare 1020
                "Accept-Language": "en-US,en;q=0.5", // same as above
                "referer": "https://github.com/giorgi-o/SkinPeek", // to help other APIs see where the traffic is coming from
                ...options.headers
            },
            ciphers: tlsCiphers.join(':'),
            sigalgs: tlsSigAlgs.join(':'),
            minVersion: "TLSv1.3",
        }, resp => {
            const res = {
                statusCode: resp.statusCode,
                headers: resp.headers
            };
            let chunks = [];
            resp.on('data', (chunk) => chunks.push(chunk));
            resp.on('end', () => {
                res.body = Buffer.concat(chunks).toString(options.encoding || "utf8");
                resolve(res);
            });
            resp.on('error', reject);
        });
        req.on('error', reject);
        timer = setTimeout(() => {
            const error = new Error(`Request to ${new URL(url).hostname} timed out`);
            error.code = "ETIMEDOUT";
            reject(error);
            req.destroy(error);
        }, config.requestTimeout ?? 20000);
        timer.unref();
        req.write(options.body || "");
        req.end();
    }).finally(() => clearTimeout(timer));
}

const ProxyType = {
    HTTPS: "https",
    // SOCKS4: "socks4", // not supported yet
    // SOCKS5: "socks5", // not supported yet
}

class Proxy {
    constructor({manager, type, host, port, username, password}) {
        this.manager = manager;
        this.type = type || ProxyType.HTTPS;
        this.host = host;
        this.port = port;
        this.username = username;
        this.password = password;

        this.publicIp = null;
    }

    createAgent(hostname) {
        if(this.type !== ProxyType.HTTPS) throw new Error("Unsupported proxy type " + this.type);

        return new Promise((resolve, reject) => {
        const headers = {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:89.0) Gecko/20100101 Firefox/89.0",
            "Host": hostname,
        };
        if(this.username && this.password) {
            headers["Proxy-Authorization"] = "Basic " + Buffer.from(this.username + ":" + this.password).toString("base64");
        }

        const req = http.request({
            host: this.host,
            port: this.port,
            method: "CONNECT",
            path: hostname + ":443",
            headers: headers,
            timeout: 10,
        });
        console.log(`Sent proxy connection request to ${this.host}:${this.port} for ${hostname}`);

        req.on("connect", (res, socket) => {
            console.log(`Proxy ${this.host}:${this.port} connected to ${hostname}!`);
            if (res.statusCode !== 200) {
                reject(`Proxy ${this.host}:${this.port} returned status code ${res.statusCode}!`);
            }

            socket.on("error", err => {
                console.error(`Proxy ${this.host}:${this.port} socket errored: ${err}`);
                this.manager.proxyIsDead(this, hostname);
            });

            const agent = new https.Agent({ socket });
            resolve(agent);
        });

        req.on("error", err => {
            reject(`Proxy ${this.host}:${this.port} errored: ${err}`);
        });

        req.end();
        });
    }

    async test() {
        const res = await fetch("https://api.ipify.org", {proxy: await this.createAgent("api.ipify.org")});

        if(res.statusCode !== 200) {
            console.error(`Proxy ${this.host}:${this.port} returned status code ${res.statusCode}!`);
            return false;
        }

        const ip = res.body.trim();
        if(!ip) {
            console.error(`Proxy ${this.host}:${this.port} returned no IP!`);
            return false;
        }

        this.publicIp = ip;
        return true;
    }
}

class ProxyManager {
    constructor() {
        this.allProxies = [];

        this.activeProxies = {
            "example.com": []
        };
        this.deadProxies = [];

        this.enabled = false;
    }

    async loadProxies() {
        const proxyFile = await asyncReadFile("data/proxies.txt").catch(_ => {});
        if(!proxyFile) return;

        let type = ProxyType.HTTPS;
        let username = null;
        let password = null;

        // for each line in proxies.txt
        for(const line of proxyFile.toString().split("\n")) {
            const trimmed = line.trim();
            if(!trimmed.length || trimmed.startsWith("#")) continue;

            // split by colons
            const parts = trimmed.split(":");
            if(parts.length < 2) continue;

            // first part is the proxy host
            const host = parts[0];
            if(!host.length) continue;

            // second part is the proxy port
            const port = parseInt(parts[1]);
            if(isNaN(port)) continue;

            // third part is the proxy type
            type = parts[2]?.toLowerCase() || ProxyType.HTTPS;
            if(type !== ProxyType.HTTPS) {
                console.error(`Unsupported proxy type ${type}!`);
                type = ProxyType.HTTPS;
                continue;
            }

            // fourth part is the proxy username
            username = parts[3] || null;

            // fifth part is the proxy password
            password = parts[4] || null;

            // create the proxy object
            const proxy = new Proxy({
                type, host, port, username, password,
                manager: this
            });

            // add it to the list of all proxies
            this.allProxies.push(proxy);
        }

        this.enabled = this.allProxies.length > 0;
    }

    async loadForHostname(hostname) {
        if(!this.enabled) return;

        // called both to load the initial set of proxies for a hostname,
        // and to repopulate the list if the current set has an invalid one

        const activeProxies = this.activeProxies[hostname] || [];
        const promises = [];

        const proxyFailed = async proxy => {
            this.deadProxies.push(proxy);
        }

        for(const proxy of this.allProxies) {
            if(!this.allProxies.length) break;
            if(activeProxies.length >= config.maxActiveProxies) break;
            if(activeProxies.includes(proxy)) continue;
            if(this.deadProxies.includes(proxy)) continue;

            /*try {
                const proxyWorks = await proxy.test();
                if(!proxyWorks) {
                    this.deadProxies.push(proxy);
                    continue;
                }

                await proxy.createAgent(hostname);
                activeProxies.push(proxy);
            } catch(err) {
                console.error(err);
                this.deadProxies.push(proxy);
            }*/

            let timedOut = false;
            const promise = proxy.test().then(proxyWorks => {
                if(!proxyWorks) return Promise.reject(`Proxy ${proxy.host}:${proxy.port} failed!`);
                if(timedOut) return Promise.reject();

                return proxy.createAgent(hostname);
            }).then((/*agent*/) => {
                if(timedOut) return;

                activeProxies.push(proxy);
            }).catch(err => {
                if(err) console.error(err);
                proxyFailed(proxy);
            });

            const promiseWithTimeout = promiseTimeout(promise, 5000).then(res => {
                if(res === null) {
                    timedOut = true;
                    console.error(`Proxy ${proxy.host}:${proxy.port} timed out!`);
                }
            });
            promises.push(promiseWithTimeout);
        }

        await Promise.all(promises);

        if(!activeProxies.length) {
            console.error(`No working proxies found!`);
            return;
        }

        console.log(`Loaded ${activeProxies.length} proxies for ${hostname}`);
        this.activeProxies[hostname] = activeProxies;

        return activeProxies;
    }

    async getProxy(hostname) {
        if(!this.enabled) return null;

        const activeProxies = await this.loadForHostname(hostname);
        if(!activeProxies?.length) return null;

        let proxy;
        do {
            proxy = activeProxies.shift();
        } while(this.deadProxies.includes(proxy));
        if(!proxy) return null;

        activeProxies.push(proxy);
        return proxy;
    }

    async getProxyForUrl(url) {
        const hostname = new URL(url).hostname;
        return this.getProxy(hostname);
    }

    async proxyIsDead(proxy, hostname) {
        this.deadProxies.push(proxy);
        await this.loadForHostname(hostname);
    }

    async fetch(url, options = {}) {
        // if(!this.enabled) return await fetch(url, options);
        if(!this.enabled) return;

        const hostname = new URL(url).hostname;
        const proxy = await this.getProxy(hostname);
        if(!proxy) return await fetch(url, options);

        const agent = await proxy.createAgent(hostname);
        const req = await fetch(url, {
            ...options,
            proxy: agent.createConnection
        });

        // test for 1020 or rate limit
        const hostnameAndProxy = `${new URL(url).hostname} proxy=${proxy.host}:${proxy.port}`
        if(req.statusCode === 403 && req.body === "error code: 1020" || checkRateLimit(req, hostnameAndProxy)) {
            console.error(`Proxy ${proxy.host}:${proxy.port} is dead!`);
            console.error(req);
            await this.proxyIsDead(proxy, hostname);
            return await this.fetch(url, options);
        }
    }
}

const proxyManager = new ProxyManager();
export const initProxyManager = async () => await proxyManager.loadProxies();
export const getProxyManager = () => proxyManager;

// file utils

export const asyncReadFile = (path) => {
    return new Promise(((resolve, reject) => {
        fs.readFile(path, (err, data) => {
            if(err) reject(err);
            else resolve(data);
        })
    }));
}

export const asyncReadJSONFile = async (path) => {
    return JSON.parse((await asyncReadFile(path)).toString());
}

// riot utils

export const WeaponType = {
    Classic: "Classic",
    Shorty: "Shorty",
    Frenzy: "Frenzy",
    Ghost: "Ghost",
    Sheriff: "Sheriff",

    Stinger: "Stinger",
    Spectre: "Spectre",
    Bucky: "Bucky",
    Judge: "Judge",

    Bulldog: "Bulldog",
    Guardian: "Guardian",
    Phantom: "Phantom",
    Vandal: "Vandal",

    Marshal: "Marshal",
    Outlaw: "Outlaw",
    Operator: "Operator",
    Ares: "Ares",
    Odin: "Odin",
    Knife: "Knife",

    Bandit: "Bandit",
    Warden: "Warden",
}

export const WeaponTypeUuid = {
    [WeaponType.Odin]: "63e6c2b6-4a8e-869c-3d4c-e38355226584",
    [WeaponType.Ares]: "55d8a0f4-4274-ca67-fe2c-06ab45efdf58",
    [WeaponType.Vandal]: "9c82e19d-4575-0200-1a81-3eacf00cf872",
    [WeaponType.Bulldog]: "ae3de142-4d85-2547-dd26-4e90bed35cf7",
    [WeaponType.Phantom]: "ee8e8d15-496b-07ac-e5f6-8fae5d4c7b1a",
    [WeaponType.Judge]: "ec845bf4-4f79-ddda-a3da-0db3774b2794",
    [WeaponType.Bucky]: "910be174-449b-c412-ab22-d0873436b21b",
    [WeaponType.Frenzy]: "44d4e95c-4157-0037-81b2-17841bf2e8e3",
    [WeaponType.Classic]: "29a0cfab-485b-f5d5-779a-b59f85e204a8",
    [WeaponType.Ghost]: "1baa85b4-4c70-1284-64bb-6481dfc3bb4e",
    [WeaponType.Sheriff]: "e336c6b8-418d-9340-d77f-7a9e4cfe0702",
    [WeaponType.Shorty]: "42da8ccc-40d5-affc-beec-15aa47b42eda",
    [WeaponType.Operator]: "a03b24d3-4319-996d-0f8c-94bbfba1dfc7",
    [WeaponType.Guardian]: "4ade7faa-4cf1-8376-95ef-39884480959b",
    [WeaponType.Marshal]: "c4883e50-4494-202c-3ec3-6b8a9284f00b",
    [WeaponType.Outlaw]: "5f0aaf7a-4289-3998-d5ff-eb9a5cf7ef5c",
    [WeaponType.Spectre]: "462080d1-4035-2937-7c09-27aa2a5c27a7",
    [WeaponType.Stinger]: "f7e1b454-4ad4-1063-ec0a-159e56b58941",
    [WeaponType.Knife]: "2f59173c-4bed-b6c3-2191-dea9b58be9c7",

    // the buttons on old messages have the position in this list, so add new weapons at the end
    [WeaponType.Bandit]: "410b2e0b-4ceb-1321-1727-20858f7f3477",
    [WeaponType.Warden]: "8db0a1bf-4a50-832a-4566-faaaa6d250ca",
}

export const itemTypes = {
    SKIN: "e7c63390-eda7-46e0-bb7a-a6abdacd2433",
    BUDDY: "dd3bf334-87f3-40bd-b043-682a57a8dc3a",
    SPRAY: "d5f120f8-ff8c-4aac-92ea-f2b5acbe9475",
    CARD: "3f296c07-64c3-494c-923b-fe692a4fa1bd",
    TITLE: "de7caa6b-adf7-4588-bbd1-143831e786c6",
    FLEX: "03a572de-4234-31ed-d344-ababa488f981"
}

// example riotVersionData: {
//     "manifestId": "C330A20409C5FDF2",
//     "branch": "release-08.09",
//     "version": "08.09.00.2521387",
//     "buildVersion": "57",
//     "engineVersion": "4.27.2.0",
//     "riotClientVersion": "release-08.09-shipping-57-2521387",
//     "riotClientBuild": "86.0.3.1523.3366",
//     "buildDate": "2024-05-13T00:00:00Z"
// }
let riotVersionData = null;
const riotVersionFile = "data/riotVersion.json"; // for when the bot starts while valorant-api.com is down

export const getRiotVersionData = () => {
    if(!riotVersionData) try {
        riotVersionData = JSON.parse(fs.readFileSync(riotVersionFile, "utf-8"));
    } catch {
        throw new Error("The version of Valorant isn't known yet");
    }

    return riotVersionData;
}

export const fetchRiotVersionData = async () => {
    console.log("Fetching latest Valorant version number...");

    // the CDN keeps each url for hours, so it's different every 15 minutes
    const req = await fetch("https://valorant-api.com/v1/version?t=" + Math.floor(Date.now() / (15 * 60 * 1000)));
    if(req.statusCode !== 200) throw new Error(`valorant-api.com answered ${req.statusCode} when asked for the version`);

    const {data} = JSON.parse(req.body);
    if(!data?.riotClientVersion || !data.manifestId) throw new Error("valorant-api.com answered without a version");

    const changed = data.riotClientVersion !== riotVersionData?.riotClientVersion;
    riotVersionData = data;
    if(changed) try {
        fs.mkdirSync("data", {recursive: true});
        writeFileAtomic(riotVersionFile, JSON.stringify(data));
    } catch(e) {
        console.error("Could not save the version of Valorant!", e);
    }

    return riotVersionData;
}

// error pages aren't always JSON
export const parseJson = (text) => {
    try {
        return JSON.parse(text) || {};
    } catch {
        return {};
    }
}

// TODO: find out what how to automatically get the latest one of these
const platformOsVersion = "10.0.19042.1.256.64bit";

export const riotClientHeaders = () => {
    const clientPlatformData = {
        platformType: "PC",
        platformOS: "Windows",
        platformOSVersion: platformOsVersion,
        platformChipset: "Unknown",
    }

    // JSON stringify prettyfied with 1 tab and \r\n, then base64 encode
    const clientPlatformDataJson = JSON.stringify(clientPlatformData, null, "\t");
    const clientPlatformDataBuffer = Buffer.from(clientPlatformDataJson.replace(/\n/g, "\r\n"));
    const clientPlatformDataBase64 = clientPlatformDataBuffer.toString("base64");

    return {
        "X-Riot-ClientPlatform": clientPlatformDataBase64,
        "X-Riot-ClientVersion": getRiotVersionData().riotClientVersion,
    }
}

export const parseSetCookie = (setCookie) => {
    const cookies = {};
    for(const cookie of setCookie || []) {
        const [pair] = cookie.trim().split(";", 1);
        const sep = pair.indexOf("=");
        if(sep <= 0) continue;
        cookies[pair.slice(0, sep).trim()] = pair.slice(sep + 1).trim();
    }
    return cookies;
}

// people paste the value of the ssid cookie, "ssid=..." or all of their cookies
export const parseCookieInput = (input) => {
    const text = input.replace(/[\s"'`“”‘’]/g, "");
    return text.includes(";") || text.startsWith("ssid=") ? text : `ssid=${text}`;
}

export const stringifyCookies = (cookies) => {
    const cookieList = [];
    for (let [key, value] of Object.entries(cookies)) {
        cookieList.push(key + "=" + value);
    }
    return cookieList.join("; ");
}

export const extractTokensFromUri = (uri) => {
    if(typeof uri !== "string") return [null, null];
    const params = new URLSearchParams(uri.split("#")[1] || uri.split("?")[1]);
    return [params.get("access_token"), params.get("id_token")];
}

export const decodeToken = (token) => {
    const encodedPayload = token.split('.')[1];
    return JSON.parse(atob(encodedPayload));
}

export const tokenExpiry = (token) => {
    return decodeToken(token).exp * 1000;
}

export const userRegion = ({region}) => {
    if(!region || region === "latam" || region === "br") return "na";
    return region;
}

export const isMaintenance = (json) => {
    return json.httpStatus === 403 && json.errorCode === "SCHEDULED_DOWNTIME";
}

export const formatBundle = async (rawBundle) => {
    const bundle = {
        uuid: rawBundle.DataAssetID,
        expires: Math.floor(Date.now() / 1000) + rawBundle.DurationRemainingInSeconds,
        items: []
    }

    let price = 0;
    let basePrice = 0;
    for(const rawItem of rawBundle.Items) {
        const item = {
            uuid: rawItem.Item.ItemID,
            type: rawItem.Item.ItemTypeID,
            item: await getItem(rawItem.Item.ItemID, rawItem.Item.ItemTypeID),
            amount: rawItem.Item.Amount,
            price: rawItem.DiscountedPrice,
            basePrice: rawItem.BasePrice,
            discount: rawItem.DiscountPercent
        }

        price += item.price;
        basePrice += item.basePrice;

        bundle.items.push(item);
    }

    bundle.price = price;
    bundle.basePrice = basePrice;

    return bundle;
}

export const fetchMaintenances = async (region) => {
    const req = await fetch(`https://valorant.secure.dyn.riotcdn.net/channels/public/x/status/${region}.json`);
    const status = parseJson(req.body);
    if(!Array.isArray(status.maintenances) || !Array.isArray(status.incidents)) throw new Error(`Riot's status page answered ${req.statusCode}`);
    return status;
}

export const formatNightMarket = (rawNightMarket) => {
    if(!rawNightMarket) return null;

    return {
        offers: rawNightMarket.BonusStoreOffers.map(offer => {return {
            uuid: offer.Offer.OfferID,
            realPrice: offer.Offer.Cost["85ad13f7-3d1b-5128-9eb2-7cd8ee0b5741"],
            nmPrice: offer.DiscountCosts["85ad13f7-3d1b-5128-9eb2-7cd8ee0b5741"],
            percent: offer.DiscountPercent
        }}),
        expires: Math.floor(Date.now() / 1000) + rawNightMarket.BonusStoreRemainingDurationInSeconds
    }
}

export const removeDupeAlerts = (alerts) => {
    const uuids = [];
    return alerts.filter(alert => {
        if(uuids.includes(alert.uuid)) return false;
        return uuids.push(alert.uuid);
    });
}

export const getPuuid = (id, account=null) => {
    return getUser(id, account).puuid;
}

export const isDefaultSkin = (skin) => skin.skinUuid === skin.defaultSkinUuid;

// discord utils

const thinking = new WeakSet();

// Riot sells some things before valorant-api.com knows about them
export const unknownItem = (interaction, uuid=null) => ({
    uuid,
    names: {"en-US": s(interaction).info.UNKNOWN_ITEM},
    icon: null,
    icons: {},
    levels: [],
    chromas: []
});

export const defer = async (interaction, ephemeral=false) => {
    // discord only sets deferred to true once the event is sent over ws, which doesn't happen immediately
    await interaction.deferReply({flags: ephemeral ? MessageFlags.Ephemeral : undefined});
    interaction.deferred = true;
    thinking.add(interaction);
}

export const answer = async (interaction, message) => {
    if(!thinking.delete(interaction) || interaction.replied) return interaction.followUp(message);

    const {flags} = message;
    if(flags === undefined) return interaction.editReply(message);
    return interaction.editReply({
        ...message,
        flags: Array.isArray(flags)
            ? flags.filter(flag => flag !== MessageFlags.Ephemeral && flag !== "Ephemeral")
            : flags & ~MessageFlags.Ephemeral
    });
}

export const skinNameAndEmoji = async (skin, channel, localeOrInteraction=DEFAULT_LANG) => {
    if(!skin) return s(localeOrInteraction).info.UNKNOWN_ITEM;

    const name = l(skin.names, localeOrInteraction);
    if(!skin.rarity) return name;

    const rarity = await getRarity(skin.rarity);
    if(!rarity) return name;

    const rarityIcon = await rarityEmoji(rarity.name, rarity.icon);
    return rarityIcon ? `${rarityIcon} ${name}` : name;
}

export const actionRow = (button) => new ActionRowBuilder().addComponents(button);

export const removeAlertButton = (id, uuid, buttonText, puuid) => {
    const suffix = puuid ? puuid.slice(0, 8) : Math.round(Math.random() * 100000);
    return new ButtonBuilder().setCustomId(`removealert/${uuid}/${id}/${suffix}`.slice(0, 100)).setStyle(ButtonStyle.Danger).setLabel(buttonText).setEmoji("✖");
}
export const removeAlertActionRow = (id, uuid, buttonText, puuid) => actionRow(removeAlertButton(id, uuid, buttonText, puuid));

export const emojiToString = (emoji) => emoji && `<:${emoji.name}:${emoji.id}>`;

export const canSendMessages = (channel) => {
    if(!channel) return false;
    try {
        const obfuscated = 1 << 17;
        if(channel.flags?.has?.(obfuscated) || ((channel.flags?.bitfield ?? channel.flags) & obfuscated)) return false;
        if(!channel.guild) return !channel.guildId;
        const permissions = channel.permissionsFor(channel.guild.members.me);
        const {ViewChannel, SendMessages, SendMessagesInThreads, EmbedLinks} = PermissionsBitField.Flags;
        return permissions.has(ViewChannel) && permissions.has(channel.isThread?.() ? SendMessagesInThreads : SendMessages) && permissions.has(EmbedLinks);
    } catch {
        return false;
    }
}

export const fetchChannel = async (channelId) => {
    try {
        return await client.channels.fetch(channelId);
    } catch(e) {
        return null;
    }
}

export const getChannelGuildId = async (channelId) => {
    if(client.shard) {
        const f = (client, {channelId}) => client.channels.cache.get(channelId)?.guildId;
        const results = await client.shard.broadcastEval(f, {context: {channelId}});
        return results.find(result => result);
    } else {
        const channel = client.channels.cache.get(channelId);
        return channel && channel.guildId;
    }
}

export const valNamesToDiscordNames = (names) => {
    const obj = {};
    for(const [valLang, name] of Object.entries(names)) {
        if(valToDiscLang[valLang]) obj[valToDiscLang[valLang]] = name;
    }
    return obj;
}

export const canEditInteraction = (interaction) => Date.now() - interaction.createdTimestamp < 14.8 * 60 * 1000;

export const discordTag = id => {
    const user = client.users.cache.get(id);
    return user ? user.tag : id;
}

// misc utils

export const wait = ms => new Promise(r => setTimeout(r, ms));

export const promiseTimeout = async (promise, ms, valueIfTimeout=null) => {
    return await Promise.race([promise, wait(ms).then(() => valueIfTimeout)]);
}

export const isToday = (timestamp) => isSameDay(timestamp, Date.now());
export const isSameDay = (t1, t2) => {
    t1 = new Date(t1); t2 = new Date(t2);
    return t1.getUTCFullYear() === t2.getUTCFullYear() && t1.getUTCMonth() === t2.getUTCMonth() && t1.getUTCDate() === t2.getUTCDate();
}

// if the computer turns off while writing, the old file is still there
export const writeFileAtomic = (filename, text) => {
    const temporary = filename + ".tmp";
    fs.writeFileSync(temporary, text);
    try {
        fs.renameSync(temporary, filename);
    } catch(e) { // another program has it open, or it's a single file mounted in a container
        fs.writeFileSync(filename, text);
        fs.rmSync(temporary, {force: true});
    }
}

export const ensureUsersFolder = () => {
    if(!fs.existsSync("data")) fs.mkdirSync("data");
    if(!fs.existsSync("data/users")) fs.mkdirSync("data/users");
}

export const findKeyOfValue = (obj, value) => Object.keys(obj).find(key => obj[key] === value);

export const calcLength = (any) => {
    if(!isNaN(any)) any = any.toString();
    return any.length;
}

export const ordinalSuffix = (number) => number % 100 >= 11 && number % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][(number % 10 < 4) ? number % 10 : 0];