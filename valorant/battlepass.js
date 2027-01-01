
import {authUser, discardTokens, getUser} from "./auth.js";
import {fetch, isMaintenance, parseJson, riotClientHeaders, unknownItem, userRegion} from "../misc/util.js";
import {getBattlepassInfo, getBuddy, getCard, getFlex, getSkin, getSpray, getTitle} from "./cache.js";
import {renderBattlepass} from "../discord/embed.js";
import {getEntitlements} from "./inventory.js";
import {l, s} from "../misc/languages.js";

const AVERAGE_UNRATED_XP_CONSTANT = 4200;
const SPIKERUSH_XP_CONSTANT = 1000;
const LEVEL_MULTIPLIER = 750;

const getWeeklies = async () => {
    console.log("Fetching mission data...");

    const req = await fetch("https://valorant-api.com/v1/missions");
    const now = Date.now();
    let weeklyData = {};
    (parseJson(req.body).data || []).forEach(mission => {
        if (mission.type === "EAresMissionType::Weekly" && new Date(mission.expirationDate) > now) {
            if (!weeklyData[mission.activationDate]) {
                weeklyData[mission.activationDate] = {}
            }
            weeklyData[mission.activationDate][mission.uuid] = {
                title: mission.title,
                xpGrant: mission.xpGrant || 0,
                progressToComplete: mission.progressToComplete,
                activationDate: mission.activationDate
            }
        }
    });
    return weeklyData;
}

const calculate_level_xp = async (level) => {
    if(level >= 2 && level <= 50) {
        return 2000 + (level - 2) * LEVEL_MULTIPLIER;
    } else if(level >= 51 && level <= 55) {
        return 36500
    } else {
        return 0
    }
}

// how to find the names and images of each type of reward
const rewardGetters = {
    EquippableSkinLevel: getSkin,
    EquippableCharmLevel: getBuddy,
    PlayerCard: getCard,
    Spray: getSpray,
    Title: getTitle,
    Totem: getFlex
};

const getNextReward = async (interaction, currentTier, battlepassInfo) => {
    const nextTier = battlepassInfo.chapters.flatMap(chapter => chapter.levels)[currentTier]; // only premium items
    if(!nextTier) return {rewardName: s(interaction).battlepass.FINISHED, XP: 0};

    const {type, uuid} = nextTier.reward;
    if(type === "Currency") return { // Always 10 Radianite
        rewardName: s(interaction).info.RADIANITE,
        rewardIcon: 'https://media.valorant-api.com/currencies/e59aa87c-4cbf-517a-5983-6e81511be9b7/displayicon.png',
        rewardType: type,
        XP: nextTier.xp
    };

    const item = await rewardGetters[type]?.(uuid) || unknownItem(interaction, uuid);
    return {
        rewardName: l(item.names, interaction),
        rewardIcon: item.icon || item.icons?.small,
        rewardType: type,
        XP: nextTier.xp
    };
}

export const getBattlepassProgress = async (interaction, maxlevel, id=interaction.user.id, retry=true) => {
    const authSuccess = await authUser(id);
    if (!authSuccess.success)
        return authSuccess;

    const user = getUser(id);
    console.log(`Fetching battlepass progress for ${user.username}...`);

    // https://github.com/techchrism/valorant-api-docs/blob/trunk/docs/Contracts/GET%20Contracts_Fetch.md
    const req = await fetch(`https://pd.${userRegion(user)}.a.pvp.net/contracts/v1/contracts/${user.puuid}`, {
        headers: {
            "Authorization": "Bearer " + user.auth.rso,
            "X-Riot-Entitlements-JWT": user.auth.ent,
            ...riotClientHeaders(),
        }
    });

    const json = parseJson(req.body);
    if (json.httpStatus === 400 && json.errorCode === "BAD_CLAIMS") {
        discardTokens(user);
        return retry ? await getBattlepassProgress(interaction, maxlevel, id, false) : { success: false, temporary: true };
    } else if (isMaintenance(json))
        return { success: false, maintenance: true };

    if (!Array.isArray(json.Contracts)) {
        console.error(`Riot didn't return the battlepass! Status code ${req.statusCode}, error ${json.errorCode}`);
        return { success: false, temporary: true };
    }

    const battlepassInfo = await getBattlepassInfo();
    if (!battlepassInfo) return { success: false, temporary: true }; // valorant-api.com is down

    const contract = json.Contracts.find(contract => contract.ContractDefinitionID === battlepassInfo?.uuid);
    const season_left = new Date(battlepassInfo?.end) - Date.now();

    // between two acts, or before the first game of an act
    if (!contract || !(season_left > 0)) return { success: false, unavailable: true };

    const contractData = {
        progressionLevelReached: contract.ProgressionLevelReached || 0,
        progressionTowardsNextLevel: contract.ProgressionTowardsNextLevel || 0,
        totalProgressionEarned: contract.ContractProgression?.TotalProgressionEarned || 0,
        missions: {
            missionArray: json.Missions || [],
            weeklyCheckpoint: json.MissionMetadata?.WeeklyCheckpoint || 0
        }
    }

    const weeklyxp = await getWeeklyXP(contractData.missions).catch(e => {
        console.error("Could not fetch the weekly missions!", e);
        return 0;
    });
    const battlepassPurchased = await getBattlepassPurchase(getUser(user));

    // Calculate
    const season_days_left = Math.ceil(season_left / (1000 * 60 * 60 * 24)); // 1000 * 60 * 60 * 24 is one day in milliseconds
    const season_weeks_left = Math.max(1, season_days_left / 7);

    let totalxp = contractData.totalProgressionEarned;
    let totalxpneeded = 0;
    for (let i = 1; i <= maxlevel; i++) {
        totalxpneeded = totalxpneeded + await calculate_level_xp(i);
    }

    totalxpneeded = totalxpneeded - totalxp;

    let spikerush_xp = SPIKERUSH_XP_CONSTANT
    let average_unrated_xp = AVERAGE_UNRATED_XP_CONSTANT
    if (battlepassPurchased) {
        spikerush_xp = spikerush_xp * 1.03;
        average_unrated_xp = average_unrated_xp * 1.03;
    }

    return {
        success: true,
        bpdata: contractData,
        battlepassPurchased: battlepassPurchased,
        nextReward: await getNextReward(interaction, contractData.progressionLevelReached, battlepassInfo),
        season_days_left: season_days_left,
        totalxp: totalxp.toLocaleString("en-US"),
        xpneeded: (await calculate_level_xp(contractData.progressionLevelReached + 1) - contractData.progressionTowardsNextLevel).toLocaleString("en-US"),
        totalxpneeded: Math.max(0, totalxpneeded).toLocaleString("en-US"),
        weeklyxp: weeklyxp.toLocaleString("en-US"),
        spikerushneeded: Math.max(0, Math.ceil(totalxpneeded / spikerush_xp)).toLocaleString("en-US"),
        normalneeded: Math.max(0, Math.ceil(totalxpneeded / average_unrated_xp)).toLocaleString("en-US"),
        spikerushneededwithweeklies: Math.max(0, Math.ceil((totalxpneeded - weeklyxp) / spikerush_xp)).toLocaleString("en-US"),
        normalneededwithweeklies: Math.max(0, Math.ceil((totalxpneeded - weeklyxp) / average_unrated_xp)).toLocaleString("en-US"),
        dailyxpneeded: Math.max(0, Math.ceil(totalxpneeded / season_days_left)).toLocaleString("en-US"),
        weeklyxpneeded: Math.max(0, Math.ceil(totalxpneeded / season_weeks_left)).toLocaleString("en-US"),
        dailyxpneededwithweeklies: Math.max(0, Math.ceil((totalxpneeded - weeklyxp) / season_days_left)).toLocaleString("en-US"),
        weeklyxpneededwithweeklies: Math.max(0, Math.ceil((totalxpneeded - weeklyxp) / season_weeks_left)).toLocaleString("en-US")
    };
};

const getWeeklyXP = async (userMissionsObj) => {
    const seasonWeeklyMissions = await getWeeklies();
    let xp = 0

    // Check if user has not completed every weekly and add xp from that
    if (userMissionsObj.missionArray.length > 2) {
        userMissionsObj.missionArray.forEach(userMission => {
            if (!userMission.Complete) {
                Object.entries(seasonWeeklyMissions).forEach(([date, weeklyMissions]) => {
                    Object.entries(weeklyMissions).forEach(([uuid, missionDetails]) => {
                        if (uuid === userMission.ID) {
                            xp = xp + missionDetails.xpGrant;
                            userMissionsObj.weeklyCheckpoint = missionDetails.activationDate; // update checkpoint to prevent adding this weeks XP later on
                        }
                    });
                });
            }
        });
    }

    // Add XP from future weeklies
    Object.entries(seasonWeeklyMissions).forEach(([date, weeklyMission]) => {
        if (new Date(date) > new Date(userMissionsObj.weeklyCheckpoint))  {
            Object.entries(weeklyMission).forEach(([uuid, missionDetails]) => {
                xp = xp + missionDetails.xpGrant;
            });
       }
    });

    return xp
}

// returns null if Riot didn't say
const getBattlepassPurchase = async (user) => {
    if(!user?.auth) return null;
    console.log(`Fetching battlepass purchases for ${user.username}...`);

    const data = await getEntitlements(user, "f85cb6f7-33e5-4dc8-b609-ec7212301948", "battlepass");
    if(!data.success) return null;

    const battlepassInfo = await getBattlepassInfo();
    return data.entitlements.Entitlements.some(entitlement => entitlement.ItemID === battlepassInfo.uuid);
}

export const renderBattlepassProgress = async (interaction, targetId=interaction.user.id) => {
    const maxlevel = interaction.options && interaction.options.getInteger("maxlevel") || 50;
    const battlepassProgress = await getBattlepassProgress(interaction, maxlevel, targetId);

    return await renderBattlepass(battlepassProgress, maxlevel, interaction, targetId);
}
