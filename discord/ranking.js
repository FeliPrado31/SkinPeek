import {basicEmbed, VAL_COLOR_1} from "./embed.js";
import config from "../misc/config.js";
import {s} from "../misc/languages.js";
import {getRecentStats} from "../misc/stats.js";
import {nextShopChange, skinNameAndEmoji, unknownItem} from "../misc/util.js";
import {getSkin} from "../valorant/cache.js";

const DAYS = 7, PLACES = 10;

// the ones with the same count share the place: [{place, uuid, count}]
export const topOf = (counts, places = PLACES) => {
    const sorted = Object.entries(counts).sort(([a, n], [b, m]) => m - n || (a < b ? -1 : 1));
    return sorted.slice(0, places).map(([uuid, count]) => ({place: sorted.findIndex(([, n]) => n === count) + 1, uuid, count}));
}

const medals = {1: "🥇", 2: "🥈", 3: "🥉"};

export const renderRanking = async (interaction) => {
    const {info, error} = s(interaction);
    const list = async (counts) => {
        const top = topOf(counts), all = Object.values(counts), last = top.at(-1).count;
        const tied = all.length > 1 && all.every(count => count === last); // nobody won yet
        const lines = await Promise.all(top.map(async ({place, uuid, count}) => {
            const item = await getSkin(uuid) || unknownItem(interaction, uuid);
            const name = await skinNameAndEmoji(item, interaction.channel, interaction);
            return `${tied ? "▫️" : medals[place] || `**${place}.**`} ${name} · ${info.RANKING_SHOPS.f({n: count})}`;
        }));

        if(tied) lines.unshift(`${info.RANKING_TIED}\n`);
        const more = all.filter(count => count === last).length - top.filter(({count}) => count === last).length;
        if(more) lines.push(`-# ${info.RANKING_MORE.f({n: more})}`);
        return lines.join("\n");
    }

    const {shopsIncluded, items} = getRecentStats(DAYS);
    const seen = !config.trackStoreStats ? error.STATS_DISABLED
        : !shopsIncluded ? `${error.EMPTY_STATS.f({t: nextShopChange()})}\n-# ${info.STATS_HIDDEN}`
        : `${info.RANKING_SEEN_INFO.f({d: DAYS, n: shopsIncluded})}\n-# ${info.STATS_HIDDEN}\n\n${await list(items)}`;

    return {embeds: [
        basicEmbed(info.RANKING_EVERYONE),
        {title: info.RANKING_SEEN, description: seen, color: VAL_COLOR_1}
    ]};
}
