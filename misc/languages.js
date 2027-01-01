import fs from "fs";
import {BaseInteraction} from "discord.js";
import {getSetting} from "./settings.js";
import {getUser, User} from "../valorant/auth.js";
import config from "./config.js";

// languages valorant doesn't have:
// danish, croatian, lithuanian, hungarian, dutch, norwegian, romanian, finnish, swedish, czech, greek, bulgarian, ukranian, hindi
// languages discord doesn't have:
// arabic
export const discToValLang = {
    'de'   : 'de-DE',
    'en-GB': 'en-US', // :(
    'en-US': 'en-US',
    'es-419': 'es-MX',
    'fr'   : 'fr-FR',
    'id'   : 'id-ID',
    'it'   : 'it-IT',
    'pl'   : 'pl-PL',
    'pt-BR': 'pt-BR',
    'vi'   : 'vi-VN',
    'tr'   : 'tr-TR',
    'ru'   : 'ru-RU',
    'th'   : 'th-TH',
    'zh-CN': 'zh-CN',
    'ja'   : 'ja-JP',
    'zh-TW': 'zh-TW',
    'ko'   : 'ko-KR',

    // valorant languages, that discord doesn't support
    'ar-AE': 'ar-AE'
}

export const discLanguageNames = {
    'de'   : '🇩🇪 Deutsch',
    'en-GB': '🇬🇧 English (UK)',
    'en-US': '🇺🇸 English (US)',
    'es-419': '🌎 Español',
    'fr'   : '🇫🇷 Français',
    'id'   : '🇮🇩 Bahasa Indonesia',
    'it'   : '🇮🇹 Italiano',
    'pl'   : '🇵🇱 Polski',
    'pt-BR': '🇧🇷 Português (Brasil)',
    'vi'   : '🇻🇳 Tiếng Việt',
    'tr'   : '🇹🇷 Türkçe',
    'ru'   : '🇷🇺 Русский',
    'th'   : '🇹🇭 ไทย',
    'zh-CN': '🇨🇳 简体中文',
    'ja'   : '🇯🇵 日本語',
    'zh-TW': '🇹🇼 繁體中文',
    'ko'   : '🇰🇷 한국어',

    // valorant languages, that discord doesn't support
    'ar-AE': '🇸🇦 العربية',

    // languages that neither discord nor valorant support
    'tl-PH': '🇵🇭 Tagalog',
}

export const DEFAULT_LANG = 'en-GB';
export const DEFAULT_VALORANT_LANG = 'en-US';

// other codes for the same languages, from discord or from settings saved long ago
const languageAliases = {
    'es-ES': 'es-419',
    'es-MX': 'es-419',
    'id-ID': 'id'
}
export const sameLanguage = (language) => languageAliases[language] || language;

// the languages of discord that have a file in the languages folder. en-US is not here because it's what discord shows by default
export const discordLanguages = ['de', 'es-419', 'es-ES', 'fr', 'id', 'it', 'ja', 'ko', 'pl', 'pt-BR', 'ro', 'ru', 'th', 'tr', 'vi', 'zh-CN', 'zh-TW'];

const languages = {};

// in Arabic, the / of a command would be shown after it
const keepCodeLeftToRight = (strings) => Object.fromEntries(Object.entries(strings).map(([name, text]) =>
    [name, text.replace(/`([^`\n]+)`/g, "`\u200e$1\u200e`").replace(/<\/[^>]+>/g, "\u200e$&\u200e")]));

const importLanguage = (language) => {
    let languageStrings;
    try {
        languageStrings = JSON.parse(fs.readFileSync(`./languages/${language}.json`, 'utf-8'));
    } catch (e) {
        if(language === DEFAULT_LANG) console.error(`Couldn't load ${DEFAULT_LANG}.json! Things will break.`);
        return;
    }

    if(language === DEFAULT_LANG) {
        languages[language] = languageStrings;
        return;
    }

    const languageHandler = {};
    for(const category in languageStrings) {
        if(typeof languageStrings[category] !== 'object') continue;
        if(language === 'ar-AE') languageStrings[category] = keepCodeLeftToRight(languageStrings[category]);
        languageHandler[category] = new Proxy(languageStrings[category], {
            get: (target, prop) => {
                if(prop in target) return target[prop];
                return languages[DEFAULT_LANG][category][prop] || prop;
            }
        });
    }

    for(const category in languages[DEFAULT_LANG]) {
        if(!languageHandler[category]) languageHandler[category] = languages[DEFAULT_LANG][category];
    }

    languages[language] = languageHandler;
}
importLanguage(DEFAULT_LANG);

// format a string
String.prototype.f = function(args, interactionOrId=null, hideName=true) {
    args = hideUsername(args, interactionOrId, hideName);
    let str = this;
    for(let i in args)
        str = str.replace(`{${i}}`, () => args[i]); // a function, because $ has a meaning in the text
    return str;
}

// get the strings for a language
export const s = (input) => {
    let discLang = config.localiseText ? resolveDiscordLanguage(input) : DEFAULT_LANG;
    if(discLang === 'en-US') discLang = DEFAULT_LANG;

    if(!languages[discLang]) importLanguage(discLang);
    return languages[discLang] || languages[DEFAULT_LANG];
}

// get the skin/bundle name in a language
export const l = (names, input) => {
    let discLocale = config.localiseSkinNames ? resolveDiscordLanguage(input) : DEFAULT_LANG;
    let valLocale = discToValLang[discLocale];
    return names[valLocale] || names[DEFAULT_VALORANT_LANG];
}

// the language that valorant uses for skins, for the same input as below
export const valorantLanguage = (input) => discToValLang[resolveDiscordLanguage(input)] || DEFAULT_VALORANT_LANG;

// input can be a valorant user, an interaction, a discord id, a language code, or null
const resolveDiscordLanguage = (input) => {
    let discLang;

    if(!input) discLang = DEFAULT_LANG;
    if(typeof input === 'string') {
        const user = getUser(input);
        if(user) input = user;
        else discLang = input;
    }
    if(input instanceof User) discLang = getSetting(input.id, 'locale');
    if(input instanceof BaseInteraction) discLang = getSetting(input.user.id, 'locale');

    if(discLang === "Automatic") discLang = input.locale;
    return sameLanguage(discLang || DEFAULT_LANG);
}

export const hideUsername = (args, interactionOrId, hideName = true) => {
    if(!args.u) return {...args, u: s(interactionOrId).info.NO_USERNAME};
    if(!interactionOrId) return args;

    const id = typeof interactionOrId === 'string' ? interactionOrId : interactionOrId.user.id;
    const hide = hideName ? getSetting(id, 'hideIgn') : false;
    if(!hide) return args;

    return {...args, u: `||*${s(interactionOrId).info.HIDDEN_USERNAME}*||`};
}
