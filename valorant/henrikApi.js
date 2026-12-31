import config from "../misc/config.js";

/* Client for HenrikDev's unofficial Valorant API, which /profile uses. Needs a key (SKINPEEK_HENRIKDEV_KEY).
 * Docs: https://docs.henrikdev.xyz
 *
 * The key allows a number of requests per minute for the whole bot. One call can use up several of them, because
 * HenrikDev also counts the requests it makes to Riot to answer it. So its headers decide when to wait, not our own count.
 */
const baseUrl = "https://api.henrikdev.xyz/valorant";

export const getAccountByPUUID = async (puuid) => await request(`/v1/by-puuid/account/${puuid}`);
export const getMMRByPUUID = async (region, puuid) => await request(`/v2/by-puuid/mmr/${region}/${puuid}`);
export const getMMRHistoryByPUUID = async (region, puuid) => await request(`/v1/by-puuid/mmr-history/${region}/${puuid}`);
export const getMatchesByPUUID = async (region, puuid, mode) => await request(`/v3/by-puuid/matches/${region}/${puuid}?filter=${mode}`);

const MINUTE = 60 * 1000;
let sent = []; // when we made each call in the last minute, in case the headers are missing
let inProgress = 0;
let left = {requests: Infinity, until: 0}; // what the last answer said
let pausedUntil = 0;

export const resetHenrikLimit = () => { // for tests
    sent = [];
    inProgress = pausedUntil = 0;
    left = {requests: Infinity, until: 0};
}

// returns when we can make a call, or null if it's now
const waitUntil = (now) => {
    if(pausedUntil > now) return pausedUntil;
    if(left.until > now && left.requests - inProgress <= 0) return left.until;

    sent = sent.filter(time => time > now - MINUTE);
    const max = config.HDevRequestsPerMinute;
    return max > 0 && sent.length >= max ? sent.at(-max) + MINUTE : null;
}

const readHeader = (resp, name) => resp.headers.has(name) ? Number(resp.headers.get(name)) : NaN;

// returns {data, error}, where error is null or {message, retryAt}. retryAt is only there if we have to wait for the limit
const request = async (path) => {
    const limitedUntil = waitUntil(Date.now());
    if(limitedUntil) return {data: null, error: {message: "Rate limited", retryAt: limitedUntil}};

    const headers = {"User-Agent": "SkinPeek"};
    if(config.HDevToken) headers.Authorization = config.HDevToken;

    sent.push(Date.now());
    inProgress++;
    let resp, json;
    try {
        // not our own fetch() from util.js: that one is tuned for Riot's servers
        resp = await globalThis.fetch(baseUrl + path, {headers, signal: AbortSignal.timeout(30_000)});
        json = await resp.json().catch(() => null); // errors aren't always JSON
    } finally {
        inProgress--;
    }

    const now = Date.now();
    const remaining = readHeader(resp, "x-ratelimit-remaining"), reset = readHeader(resp, "x-ratelimit-reset");
    const inOneMinute = (seconds) => now + (seconds > 0 ? Math.min(seconds * 1000, MINUTE) : MINUTE);
    if(!isNaN(remaining)) left = {requests: remaining, until: inOneMinute(reset)};
    console.log(`HenrikDev answered ${resp.status} to ${path.split("/").slice(1, 4).join("/")} (cache: ${resp.headers.get("x-cache-status")}), ${remaining} requests left, resets in ${reset}s`);

    if(resp.status === 429) {
        pausedUntil = inOneMinute(readHeader(resp, "retry-after") || reset);
        console.warn(`HenrikDev rate limited us until ${new Date(pausedUntil).toISOString()}`);
        return {data: null, error: {message: "Rate limited", retryAt: pausedUntil}};
    }

    if(resp.ok && json) return {data: json.data, error: null};
    return {data: null, error: {message: json?.errors?.[0]?.message || `HTTP ${resp.status}`, notFound: resp.status === 404}};
}
