import {forgetInStats} from "../misc/stats.js";
import {deleteShopHistory} from "../misc/shopHistory.js";
import {createHash} from "crypto";
import fs from "fs";
import config from "../misc/config.js";
import {removeDupeAlerts} from "../misc/util.js";
import {defaultSettings} from "../misc/settings.js";
import {deleteUserFromStore, readUserFromStore, writeUserToStore} from "../misc/userStore.js";

/** JSON format:
 * {
 *     accounts: [User objects],
 *     currentAccount: currently selected account, 1 for first account,
 *     settings: dictionary
 * }
 */

export const readUserJson = (id) => {
    const json = readUserFromStore(id);
    for(const account of json?.accounts || []) account.alerts ||= []; // accounts from old versions may not have it
    return json;
}

export const getUserJson = (id, account=null) => {
    const user = readUserJson(id);
    if(!user) return null;

    if(!user.accounts) {
        const userJson =  {
            accounts: [user],
            currentAccount: 1,
            settings: {...defaultSettings}
        }
        saveUserJson(id, userJson);
        return user;
    }

    account = account || user.currentAccount || 1;
    if(account > user.accounts.length) account = 1;
    return user.accounts[account - 1];
}

export const saveUserJson = (id, json) => {
    writeUserToStore(id, json);
}

export const saveUser = (user, account=null) => {
    const userJson = readUserJson(user.id);
    if(!userJson) {
        const objectToWrite = {
            accounts: [user],
            currentAccount: 1,
            settings: {...defaultSettings}
        }
        saveUserJson(user.id, objectToWrite);
    } else {
        if(!account) account = userJson.accounts.findIndex(a => a.puuid === user.puuid) + 1 || userJson.currentAccount;
        if(account > userJson.accounts.length) account = userJson.accounts.length;

        userJson.accounts[(account || userJson.currentAccount) - 1] = user;
        saveUserJson(user.id, userJson);
    }
}

// changes one saved account, without touching what else changed since it was read. does nothing if it was deleted
export const updateAccount = (id, puuid, change) => {
    const userJson = readUserJson(id);
    const account = userJson?.accounts?.find(a => a.puuid === puuid);
    if(!account) return null;

    change(account);
    saveUserJson(id, userJson);
    return account;
}

export const addUser = (user) => {
    const userJson = readUserJson(user.id);
    if(userJson) {
        // check for duplicate accounts
        let foundDuplicate = false;
        for(let i = 0; i < userJson.accounts.length; i++) {
            if(userJson.accounts[i].puuid === user.puuid) {
                const oldUser = userJson.accounts[i];

                // merge the accounts
                userJson.accounts[i] = user;
                userJson.currentAccount = i + 1;

                // copy over data from old account
                user.alerts = removeDupeAlerts(oldUser.alerts.concat(userJson.accounts[i].alerts));
                user.lastFetchedData = oldUser.lastFetchedData;
                user.lastNoticeSeen = oldUser.lastNoticeSeen;
                user.lastSawEasterEgg = oldUser.lastSawEasterEgg;
                user.checks = {shopExpires: oldUser.checks?.shopExpires, undelivered: oldUser.checks?.undelivered, told: oldUser.checks?.told, ...user.checks};

                foundDuplicate = true;
            }
        }

        if(!foundDuplicate) {
            userJson.accounts.push(user);
            userJson.currentAccount = userJson.accounts.length;
        }

        saveUserJson(user.id, userJson);
    } else {
        const objectToWrite = {
            accounts: [user],
            currentAccount: 1,
            settings: {...defaultSettings}
        }
        saveUserJson(user.id, objectToWrite);
    }
}

// when each user or account was last deleted by this shard, to notice it in something that was waiting for Riot
const deletions = new Map();
let deletionCount = 0;

const savedPuuids = (id) => readUserJson(id)?.accounts?.map(a => a.puuid) || [];

export const deletionMark = (id) => ({count: deletionCount, puuids: savedPuuids(id)});

export const wasDeletedSince = ({count, puuids}, id, puuid) => {
    if(deletions.get(id) > count || deletions.get(`${id}/${puuid}`) > count) return true;
    const current = savedPuuids(id); // another shard may have deleted it
    return puuids.length > 0 && !current.length || puuids.includes(puuid) && !current.includes(puuid);
}

const validAccount = (user, number) => Number.isInteger(number) && number >= 1 && number <= user.accounts.length;

export const logoutUser = (id, accountNumber) => {
    const user = readUserJson(id);
    if(!user) return;
    accountNumber ??= user.currentAccount;
    if(!validAccount(user, accountNumber)) return;

    const account = user.accounts[accountNumber - 1];
    account.auth = null;
    account.authFailures = config.authFailureStrikes; // they know, so don't remind them
    saveUserJson(id, user);
    return account.username;
}

// a problem here doesn't stop the account from being deleted
const removeFromShops = (puuids) => {
    for(const puuid of puuids) {
        try {
            deleteShopHistory(puuid);
        } catch(e) {
            console.error("Could not delete the past shops of an account!", e);
        }
    }
    try {
        forgetInStats(puuids);
    } catch(e) {
        console.error("Could not remove an account from the shop stats!", e);
    }
}

export const deleteUser = (id, accountNumber) => {
    const userJson = readUserJson(id);
    if(!userJson) return;

    accountNumber ??= userJson.currentAccount;
    if(!validAccount(userJson, accountNumber)) return;
    const indexToDelete = accountNumber - 1;
    const userToDelete = userJson.accounts[indexToDelete];

    userJson.accounts.splice(indexToDelete, 1);
    deletions.set(userJson.accounts.length ? `${id}/${userToDelete.puuid}` : id, ++deletionCount);
    if(userJson.accounts.length === 0) deleteUserFromStore(id);
    else {
        // keep the same account selected, even if its number changed
        if(userJson.currentAccount > accountNumber || userJson.currentAccount > userJson.accounts.length) userJson.currentAccount--;
        saveUserJson(id, userJson);
    }

    fs.rmSync(`data/shopCache/${userToDelete.puuid}.json`, {force: true});
    removeFromShops([userToDelete.puuid]);

    return userToDelete.username;
}

export const deleteWholeUser = (id) => {
    // get the user's PUUIDs to delete the shop cache
    const data = readUserJson(id);
    if(data) {
        const puuids = data.accounts.map(a => a.puuid);
        for(const puuid of puuids) {
            try {
                fs.unlinkSync(`data/shopCache/${puuid}.json`);
            } catch(e) {}
        }
        removeFromShops(puuids);
    }

    deletions.set(id, ++deletionCount);
    deleteUserFromStore(id); // even if they have no account, there may be damaged copies
}

export const getNumberOfAccounts = (id) => {
    const user = readUserJson(id);
    if(!user) return 0;
    return user.accounts.length;
}

export const switchAccount = (id, accountNumber) => {
    const userJson = readUserJson(id);
    if(!userJson || !validAccount(userJson, accountNumber)) return;
    userJson.currentAccount = accountNumber;
    saveUserJson(id, userJson);
    return userJson.accounts[accountNumber - 1];
}

export const getAccountWithPuuid = (id, puuid) => {
    const userJson = readUserJson(id);
    if(!userJson) return null;
    return userJson.accounts.find(a => a.puuid === puuid);
}

// identifies an account in a button. everyone in the channel could read its puuid there, and look up a hidden name with it
export const accountKey = (id, puuid) => createHash("sha256").update(`${id}/${puuid}`).digest("hex").slice(0, 16);

// old messages have the puuid or the number of the account instead
export const getAccountOfButton = (id, key) => {
    const accounts = readUserJson(id)?.accounts || [];
    return accounts.find(a => key === a.puuid || key === accountKey(id, a.puuid)) || (/^\d{1,3}$/.test(key) ? accounts[key - 1] : undefined);
}

export const findTargetAccountIndex = (id, query) => {
    const userJson = readUserJson(id);
    if(!userJson) return null;

    let index = userJson.accounts.findIndex(a => a.username === query || a.puuid === query);
    if(index !== -1) return index + 1;

    return /^[1-9][0-9]*$/.test(query) ? Number(query) : null;
}

export const removeDupeAccounts = (id, json=readUserJson(id)) => {
    if(!json) return null;
    const accounts = json.accounts;
    const newAccounts = [];
    for(let i = 0; i < accounts.length; i++) {
        const existingAccount = newAccounts.find(a => a.puuid === accounts[i].puuid);
        if(!existingAccount) newAccounts.push(accounts[i]);
        else existingAccount.alerts = removeDupeAlerts(existingAccount.alerts.concat(accounts[i].alerts));
    }

    if(accounts.length !== newAccounts.length) {
        json.accounts = newAccounts;
        saveUserJson(id, json);
    }

    return json;
}

