import {basicEmbed, VAL_COLOR_1} from "./embed.js";
import config from "../misc/config.js";
import {s} from "../misc/languages.js";
import {getRecentStats} from "../misc/stats.js";
import {nextShopChange, unknownItem} from "../misc/util.js";
import {readUserJson} from "../valorant/accountSwitcher.js";
import {getUserList} from "../valorant/auth.js";
import {alertItemName, getAlertItem} from "../valorant/skinGroups.js";

const DAYS = 7, PLACES = 10;

/* Everyone sees what people have alerts for, so nobody must be able to work out whose they are, also when few people use the bot:
 * - an alert is only there if at least this many people have it, and as many don't. if everyone had it, it would be known that each one does
 * - how many people have it isn't shown, and the list only changes once a day, so that adding or removing one alert isn't noticed
 */
export const MIN_PEOPLE = 5;

// how many people have an alert for each skin or group. each person counts once, whatever accounts they have
export const countAlerts = () => {
    const counts = {};
    let people = 0;
    for(const id of getUserList()) {
        people++;
        const uuids = new Set((readUserJson(id)?.accounts || []).flatMap(account => account.alerts.map(alert => alert.uuid)));
        for(const uuid of uuids) if(uuid) counts[uuid] = (counts[uuid] || 0) + 1;
    }
    return Object.fromEntries(Object.entries(counts).filter(([, count]) => count >= MIN_PEOPLE && people - count >= MIN_PEOPLE));
}

let wanted = {};
const countAlertsOnceADay = () => {
    const until = nextShopChange();
    if(wanted.until !== until) wanted = {until, counts: countAlerts()};
    return wanted.counts;
}

// the ones with the same count share the place: [{place, uuid, count}]
export const topOf = (counts, places = PLACES) => {
    const sorted = Object.entries(counts).sort(([a, n], [b, m]) => m - n || (a < b ? -1 : 1));
    return sorted.slice(0, places).map(([uuid, count]) => ({place: sorted.findIndex(([, n]) => n === count) + 1, uuid, count}));
}

const medals = {1: "🥇", 2: "🥈", 3: "🥉"};

export const renderRanking = async (interaction) => {
    const {info, error} = s(interaction);
    const list = async (counts, unit) => {
        const top = topOf(counts), all = Object.values(counts), last = top.at(-1).count;
        const tied = all.length > 1 && all.every(count => count === last); // nobody won yet
        const lines = await Promise.all(top.map(async ({place, uuid, count}) => {
            const item = await getAlertItem(uuid) || unknownItem(interaction, uuid);
            const name = await alertItemName(item, interaction.channel, interaction);
            return `${tied ? "▫️" : medals[place] || `**${place}.**`} ${name}${unit ? ` · ${unit.f({n: count})}` : ""}`;
        }));

        if(tied) lines.unshift(`${info.RANKING_TIED}\n`);
        const more = all.filter(count => count === last).length - top.filter(({count}) => count === last).length;
        if(more) lines.push(`-# ${info.RANKING_MORE.f({n: more})}`);
        return lines.join("\n");
    }

    const {shopsIncluded, items} = getRecentStats(DAYS), wanted = countAlertsOnceADay();
    const wantedInfo = `-# ${info.RANKING_WANTED_INFO.f({n: MIN_PEOPLE})}`;
    const seen = !config.trackStoreStats ? error.STATS_DISABLED
        : !shopsIncluded ? `${error.EMPTY_STATS.f({t: nextShopChange()})}\n-# ${info.STATS_HIDDEN}`
        : `${info.RANKING_SEEN_INFO.f({d: DAYS, n: shopsIncluded})}\n-# ${info.STATS_HIDDEN}\n\n${await list(items, info.RANKING_SHOPS)}`;

    return {embeds: [
        basicEmbed(info.RANKING_EVERYONE),
        {title: info.RANKING_SEEN, description: seen, color: VAL_COLOR_1},
        {
            title: info.RANKING_WANTED, color: VAL_COLOR_1,
            description: Object.keys(wanted).length ? `${wantedInfo}\n\n${await list(wanted)}` : `${info.RANKING_NO_WANTED}\n${wantedInfo}`
        }
    ]};
}
