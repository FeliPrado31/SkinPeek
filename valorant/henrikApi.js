import config from "../misc/config.js";

/* Client for HenrikDev's unofficial Valorant API, which /profile uses. Needs a key (HDevToken in config.json).
 * Docs: https://docs.henrikdev.xyz
 */
const baseUrl = "https://api.henrikdev.xyz/valorant";

export const getAccountByPUUID = async (puuid) => await request(`/v1/by-puuid/account/${puuid}?force=true`);
export const getMMRByPUUID = async (region, puuid) => await request(`/v2/by-puuid/mmr/${region}/${puuid}`);
export const getMMRHistoryByPUUID = async (region, puuid) => await request(`/v1/by-puuid/mmr-history/${region}/${puuid}`);
export const getMatchesByPUUID = async (region, puuid, mode) => await request(`/v3/by-puuid/matches/${region}/${puuid}?filter=${mode}`);

// returns {data, error, ratelimits}, where error is null or a list like [{message}]
const request = async (path) => {
    const headers = {"User-Agent": "SkinPeek"};
    if(config.HDevToken) headers.Authorization = config.HDevToken;

    // not our own fetch() from util.js: that one is tuned for Riot's servers
    const resp = await globalThis.fetch(baseUrl + path, {headers, signal: AbortSignal.timeout(30_000)});
    const json = await resp.json().catch(() => null); // errors aren't always JSON

    const failed = !resp.ok || !json;
    const errors = Array.isArray(json?.errors) && json.errors.length ? json.errors : [{message: `HTTP ${resp.status}`}];
    return {
        data: failed ? null : json.data,
        error: failed ? errors : null,
        ratelimits: {
            remaining: Number(resp.headers.get("x-ratelimit-remaining")),
            reset: Number(resp.headers.get("x-ratelimit-reset"))
        }
    };
}
