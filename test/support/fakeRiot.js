// Loaded before the bot in tests: replaces Riot's servers and points discord.js at the fake Discord
import {createRequire} from "node:module";
import {EventEmitter} from "node:events";
import fs from "node:fs";
import https from "node:https";

const require = createRequire(import.meta.url);
const fromDiscordJs = createRequire(require.resolve("discord.js"));
fromDiscordJs("@discordjs/rest").DefaultRestOptions.api = process.env.FAKE_DISCORD;

const VP = "85ad13f7-3d1b-5128-9eb2-7cd8ee0b5741", KC = "85ca954a-41f2-ce94-9b45-8ca3dd39a00d";
const SKIN = "e7c63390-eda7-46e0-bb7a-a6abdacd2433", SPRAY = "d5f120f8-ff8c-4aac-92ea-f2b5acbe9475";
const FLEX = "03a572de-4234-31ed-d344-ababa488f981";
const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const names = (name) => ({"en-US": name, "es-ES": `${name} ES`, "es-MX": `${name} MX`});
const image = (path) => `https://media.valorant-api.com/${path}/displayicon.png`;
const token = "h." + btoa(JSON.stringify({sub: "puuid", exp: Date.now() / 1000 + 3600})) + ".s";

const skins = [1, 2, 3, 4, 5, 6];
const skinNames = {7: "Oni Vandal", 8: "Oni Ghost", 9: "Portal Dracónico", 10: "Odin Nitro"}; // nobody has these
const bundle = (n) => ({
    DataAssetID: uuid(n),
    DurationRemainingInSeconds: 90000,
    Items: [1, 2].map(i => ({Item: {ItemTypeID: SKIN, ItemID: uuid(i), Amount: 1}, BasePrice: 1775, DiscountPercent: 0, DiscountedPrice: 1775}))
});

const responses = {
    "valorant-api.com/v1/version": {status: 200, data: {manifestId: "M1", riotClientVersion: "release-1", riotClientBuild: "1"}},
    "valorant-api.com/v1/weapons": {status: 200, data: [{
        uuid: "9c82e19d-4575-0200-1a81-3eacf00cf872", displayName: names("Vandal"), displayIcon: null, defaultSkinUuid: uuid(100),
        skins: [...skins, 7, 8, 9, 10].map(n => ({
            uuid: uuid(100 + n), displayName: names(skinNames[n] || `Skin ${n}`), contentTierUuid: uuid(60), themeUuid: uuid(61),
            levels: [{uuid: uuid(n), displayName: names(skinNames[n] || `Skin ${n}`), displayIcon: image(`weaponskinlevels/${n}`), streamedVideo: `https://example.com/${n}.mp4`}],
            chromas: [{uuid: uuid(200 + n), displayName: names("Chroma"), displayIcon: null, fullRender: image(`weaponskinchromas/${n}`), streamedVideo: null}]
        }))
    }]},
    "valorant-api.com/v1/themes": {status: 200, data: [{uuid: uuid(61), displayName: names("Origin")}]},
    "valorant-api.com/v1/contenttiers": {status: 200, data: [{uuid: uuid(60), devName: "Premium", displayIcon: `${process.env.FAKE_DISCORD}/icon.png`}]},
    "valorant-api.com/v1/bundles": {status: 200, data: [30, 31, 32, 33].map(n => ({uuid: uuid(n), displayName: names(n < 32 ? `Bundle ${n}` : "Repeated"), displayIcon: image(`bundles/${n}`)}))},
    "valorant-api.com/v1/sprays": {status: 200, data: [{uuid: uuid(20), displayName: names("Spray"), displayIcon: image("sprays/20")}]},
    "valorant-api.com/v1/seasons": {status: 200, data: [{uuid: uuid(70), type: "EAresSeasonType::Act", startTime: "2026-01-01T00:00:00Z", endTime: "2099-01-01T00:00:00Z"}]},
    "valorant-api.com/v1/contracts": {status: 200, data: [{uuid: uuid(71), content: {relationType: "Season", relationUuid: uuid(70), chapters: [{levels: [{reward: {type: "EquippableSkinLevel", uuid: uuid(1)}}]}]}}]},
    "valorant-api.com/v1/buddies": {status: 200, data: [{uuid: uuid(80), displayName: names("Buddy"), levels: [{uuid: uuid(81), displayIcon: image("buddies/81")}]}]},
    "valorant-api.com/v1/playercards": {status: 200, data: [{uuid: uuid(82), displayName: names("Card"), smallArt: image("cards/82")}]},
    "valorant-api.com/v1/playertitles": {status: 200, data: [{uuid: uuid(83), displayName: names("Title"), titleText: null}]},
    "valorant-api.com/v1/flex": {status: 200, data: [{uuid: uuid(84), displayName: names("Flex"), displayIcon: image("flex/84")}]},
    "valorant-api.com/": {status: 200, data: []},
    "/store/v3/storefront/": {
        SkinsPanelLayout: {
            SingleItemOffers: [1, 2, 3, 4].map(uuid),
            SingleItemStoreOffers: [1, 2, 3, 4].map(n => ({OfferID: uuid(n), Cost: {[VP]: 1775}})),
            SingleItemOffersRemainingDurationInSeconds: 40000
        },
        AccessoryStore: {
            AccessoryStoreOffers: [{Offer: {Cost: {[KC]: 4000}, Rewards: [{ItemTypeID: SPRAY, ItemID: uuid(20), Quantity: 1}]}, ContractID: uuid(71)},
                {Offer: {Cost: {[KC]: 5000}, Rewards: [{ItemTypeID: FLEX, ItemID: uuid(84), Quantity: 1}]}, ContractID: uuid(71)},
                {Offer: {Cost: {[KC]: 6000}, Rewards: [{ItemTypeID: FLEX, ItemID: uuid(999), Quantity: 1}]}, ContractID: uuid(71)}],
            AccessoryStoreRemainingDurationInSeconds: 90000
        },
        FeaturedBundle: {Bundles: [bundle(30), bundle(31), bundle(33)]},
        BonusStore: {
            BonusStoreOffers: skins.map(n => ({Offer: {OfferID: uuid(n), Cost: {[VP]: 1775}}, DiscountPercent: 30, DiscountCosts: {[VP]: 1242}})),
            BonusStoreRemainingDurationInSeconds: 90000
        }
    },
    "/contracts/v1/contracts/": {Contracts: [{ContractDefinitionID: uuid(71)}]}, // without the numbers, as if they were 0
    "/store/v1/offers": {Offers: skins.map(n => ({OfferID: uuid(n), Cost: {[VP]: 1775}}))},
    "/store/v1/entitlements/": {Entitlements: skins.map(n => ({ItemID: uuid(n)}))},
    "/store/v1/wallet/": {Balances: {[VP]: 1000, [KC]: 500, "e59aa87c-4cbf-517a-5983-6e81511be9b7": 20}},
    "auth.riotgames.com/api/v1/authorization": {type: "auth"}, // expired cookies
    "auth.riotgames.com/userinfo": {sub: "puuid", acct: {game_name: "Test", tag_line: "EUW"}},
    "entitlements.auth.riotgames.com": {entitlements_token: "ent"},
    "riot-geo.pas.si.riotgames.com": {token: "", affinities: {live: "eu"}}
};

// the career pages use this one, and there is no fake HenrikDev here
globalThis.fetch = async (url) => { throw new Error(`Tests can't fetch ${url}`); };

https.request = (url, options, callback) => {
    const req = new EventEmitter();
    req.write = () => {};
    // a test can make some requests wait, by writing a part of their address in this file
    const isHeld = () => {
        try {
            const part = fs.readFileSync("held-request", "utf-8");
            return part !== "" && url.includes(part);
        } catch(e) { // the test isn't holding anything, or has just stopped
            return false;
        }
    }
    req.end = () => setTimeout(() => {
        if(isHeld()) {
            fs.writeFileSync("held-request-arrived", "");
            return req.end();
        }

        const resp = new EventEmitter();
        resp.statusCode = 200;
        resp.headers = {"set-cookie": ["ssid=new; Path=/"]};
        let body = "";

        if(url.includes("auth.riotgames.com/authorize")) {
            const blocked = options.headers.cookie.includes("ssid=blocked");
            resp.statusCode = blocked ? 403 : 303;
            if(blocked) resp.headers["x-frame-options"] = "SAMEORIGIN";
            resp.headers.location = options.headers.cookie.includes("ssid=good")
                ? `https://playvalorant.com/opt_in#access_token=${token}&id_token=${token}&expires_in=3600`
                : "/login";
        } else {
            const match = Object.keys(responses).find(part => url.includes(part));
            if(!match) return req.emit("error", new Error(`The fake Riot doesn't know ${url}`));
            body = JSON.stringify(responses[match]);
        }

        callback(resp);
        resp.emit("data", Buffer.from(body));
        resp.emit("end");
    }, 10);
    return req;
};
