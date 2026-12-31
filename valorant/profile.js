import config from "../misc/config.js";
import {getAccountByPUUID, getMatchesByPUUID, getMMRByPUUID, getMMRHistoryByPUUID} from "./henrikApi.js";
import { ordinalSuffix } from "../misc/util.js";
import {s} from "../misc/languages.js"

const cache = new Map(); // "type/puuid" -> {result, timestamp}, where result is a promise of {data, error}

// people who ask for the same thing at the same time share one request, and errors aren't kept
const cached = async (type, user, load) => {
    const now = Date.now();
    for(const [key, {timestamp}] of cache) if(timestamp + config.careerCacheExpiration <= now) cache.delete(key);

    const key = `${type}/${user.puuid}`;
    if(!cache.has(key)) cache.set(key, {result: load(), timestamp: now});
    const entry = cache.get(key);

    let result;
    try {
        return result = await entry.result;
    } finally {
        if((!result || result.error) && cache.get(key) === entry) cache.delete(key);
    }
}

const failure = ({message, retryAt}) => ({success: false, error: message, retryAt});

// makes 2 calls to HenrikDev
export const getAccountInfo = async (user) => {
    const account = await cached("account", user, () => getAccountByPUUID(user.puuid));
    if(account.error) return failure(account.error);
    const mmr = await cached("mmr", user, () => getMMRByPUUID(user.region, user.puuid));
    if(mmr.error) return failure(mmr.error);

    return {success: true, data: {account: account.data, mmr: {current_data: mmr.data.current_data, highest_rank: mmr.data.highest_rank}}};
}

// makes 2 calls to HenrikDev
export const fetchMatchHistory = async (interaction, user, mode="competitive") => {
    const mmrHistory = await cached("mmrHistory", user, () => getMMRHistoryByPUUID(user.region, user.puuid));
    if(mmrHistory.error) return failure(mmrHistory.error);

    const matches = await cached(`matches-${mode}`, user, async () => {
        const {data, error} = await getMatchesByPUUID(user.region, user.puuid, mode);
        return {data: error ? null : summarizeMatches(data, mmrHistory.data, user), error}; // the full answer is too large to keep
    });
    if(matches.error) return failure(matches.error);
    if(matches.data.length === 0) return {success: false, error: s(interaction).error.NO_MATCH_DATA.f({m: mode})};
    return {success: true, data: matches.data};
}

const summarizeMatches = (matchHistory, mmrHistory, user) => {
    const matches = []

    for (let i = 0; i < matchHistory.length; i++) {
        const match = matchHistory[i];
        const data = {metadata: {}, player: {}, teams: {}};
        const matchMMR = mmrHistory.find(item => item.match_id === match.metadata.matchid);
        const player = match.players.all_players.find(player => player.puuid === user.puuid);
        const playerPosition = match.players.all_players.slice().sort((a, b) => b.stats.score - a.stats.score).findIndex(player => player.puuid === user.puuid)+1

        data.player.hs_percent = Math.ceil(player.stats.headshots/(player.stats.headshots+player.stats.bodyshots+player.stats.legshots)*100);
        data.player.average_damage_round = (player.damage_made/match.metadata.rounds_played).toFixed(1);
        data.player.average_combat_score = (player.stats.score/match.metadata.rounds_played).toFixed(1);
        data.player.agent = {name: player.character, iconUrl: player.assets.agent.small};
        data.player.kills = player.stats.kills;
        data.player.deaths = player.stats.deaths;
        data.player.assists = player.stats.assists; //I know it looks horrible
        data.player.kd = (player.stats.kills/player.stats.deaths).toFixed(1);
        data.player.position = `${playerPosition}${ordinalSuffix(playerPosition)}`
        data.player.team = player.team
        data.metadata.map = match.metadata.map;
        data.metadata.game_start = match.metadata.game_start;
        data.metadata.game_length = match.metadata.game_length;
        data.metadata.pt_round_won = match.teams[player.team.toLowerCase()].rounds_won;
        data.metadata.et_round_won = match.teams[player.team.toLowerCase()].rounds_lost;
        data.teams = match.teams

        if(matchMMR){
            data.player.mmr = matchMMR.mmr_change_to_last_game;
            if(data.player.mmr > 0) data.player.mmr = `+${data.player.mmr}`
            data.player.currentTierImageUrl = matchMMR.images.large;
        }
        matches.push(data);
    }
    return matches;
}
