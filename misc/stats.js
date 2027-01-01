import config from "./config.js";
import fs from "fs";
import {writeFileAtomic} from "./files.js";

let stats = {
    fileVersion: 2,
    stats: {}
};
let overallStats = {
    shopsIncluded: 0,
    items: {}
};

export const loadStats = (filename="data/stats.json") => {
    try {
        const obj = JSON.parse(fs.readFileSync(filename).toString());

        if(!obj.fileVersion) transferStatsFromV1(obj);
        else stats = obj;

        calculateOverallStats();
    } catch(e) {
        if(e.code !== "ENOENT") console.error("Could not read the shop stats!", e);
    }
}

// removes the ids of deleted accounts, also if stats were turned off later. the counts don't say whose they are
export const forgetInStats = (puuids) => {
    loadStats();
    let changed = false;
    for(const day of Object.values(stats.stats)) {
        const users = day.users?.filter(puuid => !puuids.includes(puuid));
        if(!users || users.length === day.users.length) continue;
        day.users = users;
        changed = true;
    }
    if(changed) saveStats();
}

const saveStats = (filename="data/stats.json") => {
    writeFileAtomic(filename, JSON.stringify(stats, null, 2));
}

export const calculateOverallStats = () => {
    cleanupStats();

    overallStats = {
        shopsIncluded: 0,
        items: {}
    }
    let items = {};

    for(let dateString in stats.stats) {
        if(config.statsExpirationDays && daysAgo(dateString) > config.statsExpirationDays) {
            // delete stats.stats[dateString];
            continue;
        }
        const dayStats = stats.stats[dateString];

        overallStats.shopsIncluded += dayStats.shopsIncluded;
        for(let item in dayStats.items) {
            if(item in items) {
                items[item] += dayStats.items[item];
            } else {
                items[item] = dayStats.items[item];
            }
        }
    }

    const sortedItems = Object.entries(items).sort(([,a], [,b]) => b - a);
    for(const [uuid, count] of sortedItems) {
        overallStats.items[uuid] = count;
    }
}

// only the last days, counting today
export const getRecentStats = (days) => {
    loadStats();
    const recent = {shopsIncluded: 0, items: {}};
    for(const [dateString, day] of Object.entries(stats.stats)) {
        if(daysAgo(dateString) >= days) continue;
        recent.shopsIncluded += day.shopsIncluded;
        for(const [uuid, count] of Object.entries(day.items)) recent.items[uuid] = (recent.items[uuid] || 0) + count;
    }
    return recent;
}

export const getOverallStats = () => {
    loadStats();
    return overallStats || {};
}

export const getStatsFor = (uuid) => {
    loadStats();
    const count = overallStats.items[uuid] || 0;
    return {
        shopsIncluded: overallStats.shopsIncluded,
        count,
        rank: Object.values(overallStats.items).filter(other => other > count).length + 1 // the ones with the same count share it
    }
}

export const addStore = (puuid, items) => {
    if(!config.trackStoreStats) return;

    loadStats();

    const today = formatDate(new Date());

    let todayStats = stats.stats[today];
    if(!todayStats) {
        todayStats = {
            shopsIncluded: 0,
            items: {},
            users: []
        };
        stats.stats[today] = todayStats;
    }

    if(todayStats.users.includes(puuid)) return;
    todayStats.users.push(puuid);

    for(const item of items) {
        if(item in todayStats.items) {
            todayStats.items[item]++;
        } else {
            todayStats.items[item] = 1;
        }
    }
    todayStats.shopsIncluded++;

    saveStats();

    calculateOverallStats();
}

const cleanupStats = () => {
    const today = formatDate(new Date());
    let changed = false;

    for(const [dateString, day] of Object.entries(stats.stats)) {
        if(config.statsExpirationDays && daysAgo(dateString) > config.statsExpirationDays) {
            delete stats.stats[dateString];
            changed = true;
        } else if(dateString !== today && day.users) { // they're only there to count each shop once a day
            delete day.users;
            changed = true;
        }
    }

    if(changed) saveStats();
}

const formatDate = (date) => {
    return `${date.getUTCDate()}-${date.getUTCMonth() + 1}-${date.getUTCFullYear()}`;
}

const daysAgo = (dateString) => {
    const now = new Date();
    now.setUTCHours(0, 0, 0, 0);

    const [day, month, year] = dateString.split("-");
    const date = new Date(Date.UTC(year, month - 1, day));

    return Math.floor((now - date) / (1000 * 60 * 60 * 24));
}

const transferStatsFromV1 = (obj) => {
    stats.stats[formatDate(new Date())] = {
        shopsIncluded: obj.shopsIncluded,
        items: obj.itemStats,
        users: obj.usersAddedToday
    };
}
