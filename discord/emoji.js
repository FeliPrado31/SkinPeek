import {asyncReadFile, emojiToString} from "../misc/util.js";
import {client} from "./bot.js";
import {s} from "../misc/languages.js";

const VPEmojiName = "ValPointsIcon";
const VPEmojiFilename = "assets/vp.png"; // https://media.valorant-api.com/currencies/85ad13f7-3d1b-5128-9eb2-7cd8ee0b5741/largeicon.png

const RadEmojiName = "RadianiteIcon";
const RadEmojiFilename = "assets/rad.png"; // https://media.valorant-api.com/currencies/e59aa87c-4cbf-517a-5983-6e81511be9b7/displayicon.png

const KCEmojiName = "KingdomCreditIcon";
const KCEmojiFilename = "assets/kc.png"; // https://media.valorant-api.com/currencies/85ca954a-41f2-ce94-9b45-8ca3dd39a00d/displayicon.png

// after failing to get an emoji, wait before trying again
const retryDelay = 5 * 60 * 1000;

// the emojis belong to the bot itself, so they work in every channel and don't need any permission
// maps the emoji name to a promise, so that an emoji needed several times at once is only uploaded once
const emojiCache = {};
let fetchedEmojis = null;

export const VPEmoji = async (interaction) => emojiToString(await getOrCreateEmoji(VPEmojiName, VPEmojiFilename)) || s(interaction).info.PRICE;
export const RadEmoji = async () => emojiToString(await getOrCreateEmoji(RadEmojiName, RadEmojiFilename));
export const KCEmoji = async () => emojiToString(await getOrCreateEmoji(KCEmojiName, KCEmojiFilename));

export const rarityEmoji = async (name, icon) => emojiToString(await getOrCreateEmoji(`${name}Rarity`, icon));

const getOrCreateEmoji = async (name, filenameOrUrl) => {
    if(!name || !filenameOrUrl) return;

    if(!emojiCache[name]) emojiCache[name] = findOrCreateEmoji(name, filenameOrUrl).catch(e => {
        console.error(`Could not get the ${name} emoji!`);
        console.error(e);
        setTimeout(() => delete emojiCache[name], retryDelay).unref();
    });

    return await emojiCache[name];
}

const findOrCreateEmoji = async (name, filenameOrUrl) => {
    if(!fetchedEmojis) fetchedEmojis = client.application.emojis.fetch().catch(e => {
        fetchedEmojis = null;
        throw e;
    });

    const existing = findEmoji(await fetchedEmojis, name);
    if(existing) return existing;

    console.log(`Uploading emoji ${name}...`);
    try {
        const attachment = filenameOrUrl.startsWith("http") ? filenameOrUrl : await asyncReadFile(filenameOrUrl);
        return await client.application.emojis.create({name, attachment});
    } catch(e) {
        // another shard might have uploaded it in the meantime
        const uploaded = findEmoji(await client.application.emojis.fetch(), name);
        if(uploaded) return uploaded;
        throw e;
    }
}

const findEmoji = (emojis, name) => emojis.find(emoji => emoji.name === name);
