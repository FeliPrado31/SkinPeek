import {getSkin, getSkinGroupData, isNeverSold} from "./cache.js";
import {skinNameAndEmoji, WeaponTypeUuid} from "../misc/util.js";
import {DEFAULT_VALORANT_LANG, l, s, valorantLanguage} from "../misc/languages.js";

/* An alert can also be for all the skins of a weapon or of a collection. Instead of the uuid of a skin it has
 * "weapon:<uuid>" or "theme:<uuid>", so a skin that is added later to the group is also in the alert.
 * Group: {
 *     uuid: the one above
 *     type: "weapon" or "theme"
 *     names, icon
 *     skins: a Set with the uuids of its skins
 *     sold: a Set with the ones that can be in a shop
 * }
 */
const GROUP = /^(weapon|theme):/;
export const isGroup = (uuid) => GROUP.test(uuid);

let cached = {};

// returns null if the lists couldn't be downloaded
const getGroups = async () => {
    const data = await getSkinGroupData();
    if(!data) return null;
    if(Object.keys(data).every(key => cached.data?.[key] === data[key])) return cached.groups;

    const groups = new Map(), byUuid = new Map();
    const addSkin = async (key, uuid, item, skin) => {
        if(!groups.has(key)) groups.set(key, {uuid, type: uuid.split(":")[0], names: item.names, icon: null, skins: new Set(), sold: new Set()});
        const group = groups.get(key);
        byUuid.set(uuid, group);
        group.skins.add(skin.uuid);
        if(await isNeverSold(skin)) return;
        group.sold.add(skin.uuid);
        group.icon ||= skin.icon;
    }

    const isItem = (item) => item && typeof item === "object";
    // several collections are split in parts with the same name. the first uuid is always the same, whatever the order of the list
    const themes = Object.fromEntries(Object.values(data.themes).filter(theme => isItem(theme) && theme.names?.[DEFAULT_VALORANT_LANG]).sort((a, b) => a.uuid < b.uuid ? -1 : 1).map(theme => [theme.uuid, theme]));
    const skins = Object.values(data.skins).filter(isItem);
    for(const theme of Object.values(themes)) for(const skin of skins) {
        if(skin.themeUuid === theme.uuid) await addSkin(theme.names[DEFAULT_VALORANT_LANG].trim().toLowerCase(), `theme:${theme.uuid}`, theme, skin);
    }
    for(const skin of skins) if(data.weapons[skin.weapon]) await addSkin(`weapon:${skin.weapon}`, `weapon:${skin.weapon}`, data.weapons[skin.weapon], skin);

    cached = {data, groups: byUuid};
    return byUuid;
}

export const getSkinGroup = async (uuid) => isGroup(uuid) ? (await getGroups())?.get(uuid) || null : null;

// whether the weapon and the collection of all these skins are known. an old list, if the new one can't be downloaded, doesn't have the new skins
export const areSkinsKnown = async (uuids) => {
    const data = await getSkinGroupData();
    return Boolean(data) && uuids.every(uuid => data.skins[uuid] && (!data.skins[uuid].themeUuid || data.themes[data.skins[uuid].themeUuid]));
}

const isKnife = (group) => group.uuid === `weapon:${WeaponTypeUuid.Knife}`;

const namesOf = (group, interaction) => {
    if(isKnife(group)) return [s(interaction).info.KNIVES, s().info.KNIVES]; // Valorant calls them "Melee"
    return [l(group.names, interaction), group.names[DEFAULT_VALORANT_LANG]].map(name => name.trim());
}

// only the name of the weapon or the collection
export const groupShortName = (group, interaction) => namesOf(group, interaction)[0];

// the name in the language of the user. withEnglish: and the one in English if it's another
export const groupName = (group, interaction, withEnglish = false) => {
    const [name, english] = namesOf(group, interaction);
    const shown = withEnglish && name !== english ? `${name} / ${english}` : name;
    const {ALERT_ALL_OF_WEAPON, ALERT_ALL_OF_COLLECTION} = s(interaction).info;
    return group.type === "weapon" ? ALERT_ALL_OF_WEAPON.f({w: shown}) : ALERT_ALL_OF_COLLECTION.f({c: shown});
}

const simplify = (text) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
const SUGGESTED = ["Vandal", "Phantom", "Knife", "Operator", "Sheriff"];

// the groups with words that start with everything that was typed, or some of the weapons if nothing was typed
export const searchGroups = async (query, interaction, limit) => {
    const groups = [...new Set((await getGroups())?.values())].filter(group => group.sold.size);
    const words = simplify(query).split(/\s+/).filter(Boolean);
    if(!words.length) return SUGGESTED.map(weapon => groups.find(group => group.uuid === `weapon:${WeaponTypeUuid[weapon]}`)).filter(Boolean).slice(0, limit);

    return groups.map(group => {
        // like the search of skins, this also looks at the language of the user if the bot only shows the names in English
        const names = [...namesOf(group, interaction), group.names[valorantLanguage(interaction)], group.names[DEFAULT_VALORANT_LANG]].filter(Boolean).map(simplify);
        const nameWords = names.flatMap(name => name.split(/[\s/]+/));
        // some languages don't separate words
        const found = words.every(word => nameWords.some(name => name.startsWith(word) || /[^\p{Script=Latin}\p{Script=Cyrillic}\d]/u.test(word) && name.includes(word)));
        return found && {group, rank: [!names.includes(words.join(" ")), group.type !== "weapon", names[0].length].map(Number)};
    }).filter(Boolean).sort((a, b) => a.rank[0] - b.rank[0] || a.rank[1] - b.rank[1] || a.rank[2] - b.rank[2]).slice(0, limit).map(({group}) => group);
}

// what an alert is for: a skin or a group. null if it isn't known
export const getAlertItem = async (uuid) => isGroup(uuid) ? await getSkinGroup(uuid) : await getSkin(uuid);

export const alertItemName = async (item, channel, interaction) => item?.type
    ? groupName(item, interaction)
    : await skinNameAndEmoji(item, channel, interaction);
