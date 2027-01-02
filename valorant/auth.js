import {
    fetch,
    parseSetCookie,
    stringifyCookies,
    extractTokensFromUri,
    tokenExpiry,
    decodeToken,
} from "../misc/util.js";
import {writeFileAtomic} from "../misc/files.js";
import {flushUserStore, isUserSaved, listUsersInStore} from "../misc/userStore.js";
import config from "../misc/config.js";
import {randomUUID} from "crypto";
import fs from "fs";
import {client} from "../discord/bot.js";
import {addUser, deletionMark, getAccountWithPuuid, getNumberOfAccounts, getUserJson, readUserJson, saveUser, saveUserJson, updateAccount, wasDeletedSince} from "./accountSwitcher.js";
import {checkRateLimit, isRateLimited} from "../misc/rateLimit.js";
import {queueCookiesLogin} from "./authQueue.js";
import {waitForAuthQueueResponse} from "../discord/authManager.js";

// Riot sometimes rejects a session that still works, so it only counts as closed after several rejections in a row
const MAX_REJECTIONS = 3;
const REJECTION_GAP = 10 * 60 * 1000; // rejections closer together than this count as one

/* User.checks: {
 *     shopExpires: when the last shop that was checked for alerts expires, in seconds
 *     signedInAt: when the user last signed in
 *     rejections, lastRejection: how many times in a row Riot rejected the session, and when it last did
 *     failingSince, lastDelayNotice: since when the shop can't be checked, and when the user was last told
 *     lastExpiredNotice: when the user was last told that their session is closed
 *     told: {"nightMarket/<skin uuid>" or "bundle/<bundle uuid>/<skin uuid>": until when it is there, in seconds}, so that it's only said once
 *     undelivered: [{at, skins}], the messages that the user didn't get, and hasn't been told about
 * } (timestamps are in milliseconds unless noted)
 */
export class User {
    constructor({id, puuid, auth, alerts=[], username, region, authFailures, lastFetchedData, lastNoticeSeen, lastSawEasterEgg, checks}) {
        this.id = id;
        this.puuid = puuid;
        this.auth = auth;
        this.alerts = alerts || [];
        this.username = username;
        this.region = region;
        this.authFailures = authFailures || 0;
        this.lastFetchedData = lastFetchedData || 0;
        this.lastNoticeSeen =  lastNoticeSeen || "";
        this.lastSawEasterEgg = lastSawEasterEgg || 0;
        this.checks = checks || {};
    }
}

export const transferUserDataFromOldUsersJson = async () => {
    if(!fs.existsSync("data/users.json")) return;
    if(client.shard && client.shard.ids[0] !== 0) return;

    console.log("Transferring user data from users.json to the new format...");
    console.log("(The users.json file will be backed up as users.json.old, just in case)");

    const usersJson = JSON.parse(fs.readFileSync("data/users.json", "utf-8"));

    const alertsArray = fs.existsSync("data/alerts.json") ? JSON.parse(fs.readFileSync("data/alerts.json", "utf-8")) : [];
    const alertsForUser = (id) => alertsArray.filter(a => a.id === id);

    for(const id in usersJson) {
        if(readUserJson(id)) continue; // transferred in an earlier start, and may have changed since

        const userData = usersJson[id];
        const user = new User({
            id: id,
            puuid: userData.puuid,
            auth: {
                rso: userData.rso,
                idt: userData.idt,
                ent: userData.ent,
                cookies: userData.cookies,
            },
            alerts: alertsForUser(id).map(alert => {return {uuid: alert.uuid, channel_id: alert.channel_id}}),
            username: userData.username,
            region: userData.region
        });
        saveUser(user);
    }

    // with a database, the users are still being saved
    if(!await flushUserStore()) {
        // only keep the ones that are missing. otherwise, the others would come back after using /forget
        const missing = {};
        for(const id in usersJson) if(!await isUserSaved(id, 0)) missing[id] = usersJson[id];
        if(!fs.existsSync("data/users.json.old")) fs.copyFileSync("data/users.json", "data/users.json.old");
        writeFileAtomic("data/users.json", JSON.stringify(missing));
        return console.error("Some users from users.json could not be saved, so they will be transferred again in the next start!");
    }
    fs.renameSync("data/users.json", fs.existsSync("data/users.json.old") ? `data/users.json.old-${Date.now()}` : "data/users.json.old");
}

// the bot used to be able to log in with a password, and to save it
export const removeSavedPasswords = () => {
    if(client.shard && client.shard.ids[0] !== 0) return;

    for(const id of getUserList()) {
        try {
            const json = readUserJson(id);
            const accounts = json?.accounts?.filter(({auth}) => auth && ("login" in auth || "password" in auth)) || [];
            for(const {auth} of accounts) {
                delete auth.login;
                delete auth.password;
            }
            if(accounts.length) saveUserJson(id, json);
        } catch(e) {
            console.error(`Could not check user ${id} for saved passwords!`, e);
        }
    }
}

export const getUser = (id, account=null) => {
    if(id instanceof User) {
        const user = id;
        const userJson = readUserJson(user.id);
        if(!userJson) return null;

        const userData = userJson.accounts.find(a => a.puuid === user.puuid);
        return userData && new User(userData);
    }

    try {
        const userData = getUserJson(id, account);
        return userData && new User(userData);
    } catch(e) {
        return null;
    }
}

export const getUserList = () => listUsersInStore();

// only whether it has expired, Riot may still reject it
export const hasValidToken = (user) => Boolean(user?.auth?.rso) && tokenExpiry(user.auth.rso) - Date.now() > 10_000;

export const authUser = async (id, account=null) => {
    // doesn't check if token is valid, only checks it hasn't expired
    const user = getUser(id, account);
    if(!user || !user.auth || !user.auth.rso && !user.auth.cookies) return {success: false};

    if(hasValidToken(user)) return {success: true};

    return await refreshToken(id, account);
}

const processAuthResponse = async (id, cookies, [rso, idt]) => {
    const user = new User({id});
    if(rso == null) {
        console.error("Riot servers didn't return an RSO token!");
        console.error("Most likely the Cloudflare firewall is blocking your IP address. Try hosting on your home PC and seeing if the issue still happens.");
        throw "Riot servers didn't return an RSO token!";
    }

    user.auth = {rso, idt, cookies};

    user.puuid = decodeToken(rso).sub;

    const existingAccount = getAccountWithPuuid(id, user.puuid);
    if(existingAccount) {
        user.username = existingAccount.username;
        user.region = existingAccount.region;
        if(existingAccount.auth) user.auth.ent = existingAccount.auth.ent;
    }

    // get username
    try {
        user.username = (await getUserInfo(user)).username;
    } catch(e) {
        if(!existingAccount) throw e;
        console.error(`Could not update the username of ${user.username}!`, e);
    }

    // get entitlements token
    if(!user.auth.ent) user.auth.ent = await getEntitlements(user);

    // get region
    if(!user.region) user.region = await getRegion(user);

    user.lastFetchedData = Date.now();

    user.authFailures = 0;
    user.checks = {signedInAt: Date.now()};
    return user;
}

export const getUserInfo = async (user) => {
    const req = await fetch("https://auth.riotgames.com/userinfo", {
        headers: {
            'Authorization': "Bearer " + user.auth.rso
        }
    });
    console.assert(req.statusCode === 200, `User info status code is ${req.statusCode}!`);

    const json = JSON.parse(req.body);
    if(json.acct) return {
        puuid: json.sub,
        username: json.acct.game_name && json.acct.game_name + "#" + json.acct.tag_line
    }
}

const getEntitlements = async (user) => {
    const req = await fetch("https://entitlements.auth.riotgames.com/api/token/v1", {
        method: "POST",
        headers: {
            'Content-Type': 'application/json',
            'Authorization': "Bearer " + user.auth.rso
        }
    });
    console.assert(req.statusCode === 200, `Auth status code is ${req.statusCode}!`);

    const json = JSON.parse(req.body);
    return json.entitlements_token;
}

export const getRegion = async (user) => {
    const req = await fetch("https://riot-geo.pas.si.riotgames.com/pas/v1/product/valorant", {
        method: "PUT",
        headers: {
            'Content-Type': 'application/json',
            'Authorization': "Bearer " + user.auth.rso
        },
        body: JSON.stringify({
            'id_token': user.auth.idt,
        })
    });
    console.assert(req.statusCode === 200, `PAS token status code is ${req.statusCode}!`);

    const json = JSON.parse(req.body);
    return json.affinities.live;
}

const hasSession = (account, cookieHeader) => Boolean(account.auth?.cookies) && stringifyCookies(account.auth.cookies) === cookieHeader;

// puuid: the account to refresh, or null if the user is signing in
// since: the deletionMark() of when they asked for it
export const redeemCookies = async (id, cookieHeader, puuid=null, since=deletionMark(id)) => {
    let rateLimit = isRateLimited("auth.riotgames.com");
    if(rateLimit) return {success: false, rateLimit: rateLimit};

    const cookies = parseSetCookie(cookieHeader.split(";"));
    const headers = {
        'user-agent': await getUserAgent(),
        cookie: stringifyCookies(cookies)
    };
    const req = await fetch("https://auth.riotgames.com/authorize?redirect_uri=https%3A%2F%2Fplayvalorant.com%2Fopt_in&client_id=play-valorant-web-prod&response_type=token%20id_token&scope=account%20openid&nonce=1", {headers});

    rateLimit = checkRateLimit(req, "auth.riotgames.com");
    if(rateLimit) return {success: false, rateLimit: rateLimit};

    if(detectCloudflareBlock(req)) return {success: false, rateLimit: "cloudflare"};

    Object.assign(cookies, parseSetCookie(req.headers['set-cookie']));
    let tokens = extractTokensFromUri(req.headers.location);
    if(!tokens[0]) {
        const fallback = await fetch("https://auth.riotgames.com/api/v1/authorization", {
            method: "POST",
            headers: {...headers, 'Content-Type': 'application/json'},
            body: JSON.stringify({
                client_id: "riot-client",
                nonce: randomUUID(),
                redirect_uri: "http://localhost/redirect",
                response_type: "token id_token",
                scope: "account openid"
            })
        });

        rateLimit = checkRateLimit(fallback, "auth.riotgames.com");
        if(rateLimit) return {success: false, rateLimit: rateLimit};
        if(detectCloudflareBlock(fallback)) return {success: false, rateLimit: "cloudflare"};

        let json;
        try {
            json = JSON.parse(fallback.body);
        } catch {}
        const uri = json?.response?.parameters?.uri;
        tokens = extractTokensFromUri(uri);

        // Riot is asking to sign in, with a form or by redirecting to one
        if(json?.type === "auth" || !tokens[0] && /login/.test(uri)) return {success: false, rejected: true};
        if(!tokens[0] || !tokens[1]) {
            console.error(`Riot gave an unexpected answer to a sign-in! Status code ${fallback.statusCode}, type ${json?.type}, error ${json?.error || json?.errorCode}`);
            return {success: false, temporary: true};
        }
        Object.assign(cookies, parseSetCookie(fallback.headers['set-cookie']));
    }

    // these replace the old cookies, so save them now in case something below fails
    if(puuid) updateAccount(id, puuid, account => {
        if(!hasSession(account, cookieHeader)) return;
        account.auth.cookies = cookies;
        account.checks = {...account.checks, rejections: 0, lastRejection: 0}; // the session works
    });

    const user = await processAuthResponse(id, cookies, tokens);

    if(puuid) {
        // unlike addUser, this doesn't change which account is selected
        updateAccount(id, puuid, account => {
            if(!hasSession(account, stringifyCookies(cookies))) return; // signed in again or out in the meantime
            account.auth = user.auth;
            account.username = user.username;
            account.region = user.region;
            account.authFailures = 0;
        });
        return {success: Boolean(getAccountWithPuuid(id, puuid)?.auth)};
    }

    if(wasDeletedSince(since, id, user.puuid)) return {success: false, deleted: true}; // with /forget, while Riot was answering
    if(!getAccountWithPuuid(id, user.puuid) && getNumberOfAccounts(id) >= config.maxAccountsPerUser) return {success: false, tooManyAccounts: true};
    addUser(user);

    return {success: true};
}

export const refreshToken = async (id, account=null) => {
    console.log(`Refreshing token for ${id}...`)
    let response = {success: false}

    const user = getUser(id, account);
    if(!user?.auth) return response;

    if(!user.auth.cookies) { // there is nothing to refresh it with
        updateAccount(id, user.puuid, account => account.auth = null);
        return response;
    }

    const cookieHeader = stringifyCookies(user.auth.cookies);
    response = await queueCookiesLogin(id, cookieHeader, user.puuid);
    if(response.inQueue) response = await waitForAuthQueueResponse(response);
    if(response.error) throw response.error; // the request failed, so the cookies may still work

    if(response.rejected) {
        const saved = updateAccount(id, user.puuid, account => {
            if(hasSession(account, cookieHeader)) countRejection(account);
        });
        // the user signed in again while this was running
        if(saved?.auth?.cookies && !hasSession(saved, cookieHeader)) return {success: true};
        if(saved?.auth) response.temporary = true; // it will be tried again, so don't say that it's closed
    }

    return response;
}

const countRejection = (account) => {
    const checks = account.checks ||= {};
    if(Date.now() - (checks.lastRejection || 0) < REJECTION_GAP) return;

    checks.rejections = (checks.rejections || 0) + 1;
    checks.lastRejection = Date.now();
    console.log(`Riot rejected the session of ${account.username} (${checks.rejections}/${MAX_REJECTIONS})`);
    if(checks.rejections < MAX_REJECTIONS) return;

    const days = checks.signedInAt ? ((Date.now() - checks.signedInAt) / (24 * 60 * 60 * 1000)).toFixed(1) : "an unknown number of";
    console.log(`The session of ${account.username} is closed, it lasted ${days} days`);
    account.auth = null;
    account.authFailures = 0; // now used to count the reminders
    checks.rejections = checks.lastRejection = 0;
}

// Riot didn't accept the tokens. the cookies may still work, so get new tokens from them next time
export const discardTokens = (user) => {
    updateAccount(user.id, user.puuid, account => {
        if(account.auth?.rso !== user.auth?.rso) return; // they were already replaced
        account.auth = account.auth?.cookies ? {cookies: account.auth.cookies} : null;
    });
}

const getUserAgent = async () => {
    // temporary bypass for Riot adding hCaptcha (see github issue #93)
    return "ShooterGame/13 Windows/10.0.19043.1.256.64bit";
    
    if(!riotClientVersion) await fetchRiotClientVersion();
    return `RiotClient/${riotClientVersion}.1234567 rso-auth (Windows;10;;Professional, x64)`;
}

const detectCloudflareBlock = (req) => {
    const blocked = req.statusCode === 403 && req.headers["x-frame-options"] === "SAMEORIGIN";

    if(blocked) {
        console.error("[ !!! ] Error 1020: Your bot might be rate limited, it's best to check if your IP address/your hosting service is blocked by Riot - try hosting on your own PC to see if it solves the issue?")
    }

    return blocked;
}
