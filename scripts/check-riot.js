// Checks whether Riot, Discord and valorant-api.com answer this computer, before hosting the bot on it. Riot blocks the
// IP addresses of some hosting companies. It doesn't need a Riot account or a bot token, and doesn't send any.
//
// Usage: node scripts/check-riot.js

import {pathToFileURL} from "node:url";

const isJson = (text) => {
    try {
        return typeof JSON.parse(text) === "object";
    } catch {
        return false;
    }
}

// Riot refuses these requests because they have no account, and that's fine: it means that they got through
export const classify = ({statusCode, headers, body}) => {
    if(/cloudflare_error|error code: 1\d{3}|you have been blocked|attention required/i.test(body)) return "blocked";
    if(statusCode === 403 && (headers["x-frame-options"] === "SAMEORIGIN" || !isJson(body))) return "blocked";
    if(statusCode === 429 || statusCode >= 500) return "unclear";
    if(statusCode < 400 || isJson(body)) return "ok";
    return "unclear";
}

const main = async () => {
    await import("../discord/bot.js"); // must load first, the modules have circular imports
    const {fetch} = await import("../misc/util.js"); // the same requests as the bot, because Riot also looks at how they are made

    const userAgent = {"user-agent": "ShooterGame/13 Windows/10.0.19043.1.256.64bit"};
    const requests = {
        "Riot sign-in": ["https://auth.riotgames.com/authorize?redirect_uri=https%3A%2F%2Fplayvalorant.com%2Fopt_in&client_id=play-valorant-web-prod&response_type=token%20id_token&scope=account%20openid&nonce=1", {headers: userAgent}],
        "Riot sign-in (fallback)": ["https://auth.riotgames.com/api/v1/authorization", {
            method: "POST",
            headers: {...userAgent, "Content-Type": "application/json"},
            body: JSON.stringify({client_id: "riot-client", nonce: "1", redirect_uri: "http://localhost/redirect", response_type: "token id_token", scope: "account openid"})
        }],
        "Riot entitlements": ["https://entitlements.auth.riotgames.com/api/token/v1", {method: "POST", headers: {"Content-Type": "application/json"}}],
        ...Object.fromEntries(["na", "eu", "ap", "kr"].map(region => [`Valorant shop (${region})`, [`https://pd.${region}.a.pvp.net/store/v1/wallet/00000000-0000-0000-0000-000000000000`]])),
        "Skin list": ["https://valorant-api.com/v1/version"],
        "Discord": ["https://discord.com/api/v10/gateway"]
    };

    const results = [];
    for(const [name, [url, options]] of Object.entries(requests)) {
        let result, detail;
        try {
            const response = await fetch(url, options);
            result = classify(response);
            detail = `status ${response.statusCode}`;
        } catch(e) {
            result = "unclear";
            detail = e.code || e.message;
        }
        results.push(result);
        console.log(`${result.toUpperCase().padEnd(8)} ${name} (${detail})`);
    }

    if(results.includes("blocked")) console.log("\nThis IP address is blocked. Don't host the bot here, or ask for another IP address and try again.");
    else if(results.includes("unclear")) console.log("\nSomething didn't answer as expected. Try again in a few minutes, and compare with the result on your own PC.");
    else console.log("\nEverything answers. The final test is using /cookies and /shop, because Riot could still refuse a real session from here.");
    process.exitCode = results.every(result => result === "ok") ? 0 : 1;
}

if(process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().then(() => process.exit());
