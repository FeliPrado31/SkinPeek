// Signs in to Riot in a separate browser window and hands the session to the local bot.
// The bot only reads the "ssid" cookie of that temporary window: your normal browser
// profile is never opened, and the cookie is never printed or sent anywhere but Riot.
//
// Usage, from the bot's folder, which holds data/:
//   node scripts/riot-login.js [discord user id]

import {spawn} from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {pathToFileURL} from "node:url";

const LOGIN_URL = "https://auth.riotgames.com/authorize?redirect_uri=http%3A%2F%2Flocalhost%2Fredirect&client_id=riot-client&response_type=token%20id_token&nonce=1&scope=openid%20link%20ban%20lol_region%20account&prompt=login";
const REDIRECT_URL = "http://localhost/redirect";

const findBrowser = () => {
    const roots = [process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.LOCALAPPDATA].filter(Boolean);
    const candidates = [
        process.env.BROWSER_PATH,
        ...roots.map(root => path.join(root, "Google/Chrome/Application/chrome.exe")),
        ...roots.map(root => path.join(root, "Microsoft/Edge/Application/msedge.exe")),
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/usr/bin/google-chrome", "/usr/bin/chromium"
    ];
    return candidates.find(file => file && fs.existsSync(file));
}

// Uses a private pipe instead of a debugging port, so no other program can connect to the window.
const connect = (browser) => {
    const [, , , input, output] = browser.stdio;
    const pending = new Map();
    let nextId = 1, buffer = "";

    const rejectAll = () => {
        for(const {reject} of pending.values()) reject(new Error("The browser window was closed."));
        pending.clear();
    }
    browser.on("exit", rejectAll);
    browser.on("error", rejectAll);
    input.on("error", rejectAll);
    output.setEncoding("utf8");
    output.on("data", chunk => {
        const messages = (buffer + chunk).split("\0");
        buffer = messages.pop();
        for(const message of messages) {
            const {id, result, error} = JSON.parse(message);
            const request = pending.get(id);
            if(!request) continue;
            pending.delete(id);
            if(error) request.reject(new Error(error.message));
            else request.resolve(result);
        }
    });

    return (method, params = {}) => new Promise((resolve, reject) => {
        if(browser.exitCode !== null) return reject(new Error("The browser window was closed."));
        const id = nextId++;
        pending.set(id, {resolve, reject});
        input.write(JSON.stringify({id, method, params}) + "\0");
    });
}

export const captureSsid = async ({url = LOGIN_URL, args = [], timeout = 10 * 60 * 1000, onReady} = {}) => {
    const executable = findBrowser();
    if(!executable) throw new Error("Could not find Chrome or Edge. Set BROWSER_PATH to your browser.");

    const profile = fs.mkdtempSync(path.join(os.tmpdir(), "skinpeek-login-"));
    const browser = spawn(executable, [
        `--user-data-dir=${profile}`, "--remote-debugging-pipe", "--no-first-run", "--no-default-browser-check", ...args, url
    ], {stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"]});
    const exited = new Promise(resolve => browser.on("close", resolve).on("error", resolve));

    try {
        const send = connect(browser);
        await onReady?.(send);

        const deadline = Date.now() + timeout;
        while(Date.now() < deadline) {
            const {targetInfos} = await send("Target.getTargets");
            if(targetInfos.some(target => target.url.startsWith(REDIRECT_URL))) {
                const {cookies} = await send("Storage.getCookies");
                const ssid = cookies.find(c => c.name === "ssid" && c.domain.replace(/^\./, "") === "auth.riotgames.com");
                if(ssid) return ssid.value;
            }
            await new Promise(resolve => setTimeout(resolve, 500));
        }
        throw new Error("Timed out waiting for the Riot sign-in.");
    } finally {
        browser.kill();
        await exited;
        // the temporary profile holds the session, so do not leave it behind
        fs.rmSync(profile, {recursive: true, force: true, maxRetries: 20, retryDelay: 250});
    }
}

const main = async () => {
    if(!fs.existsSync("config.json") && !fs.existsSync(".env")) throw new Error("Run this from the bot's folder, the one with the .env file.");
    if(fs.existsSync(".env")) process.loadEnvFile(".env");
    if(process.env.SKINPEEK_DATABASE_URL) throw new Error("This only works when the bot keeps its accounts in the data folder. With SKINPEEK_DATABASE_URL, use /cookies in Discord instead.");

    await import("../discord/bot.js"); // must load first, the modules have circular imports
    const {getUserList, getUser, redeemCookies} = await import("../valorant/auth.js");

    const knownUsers = getUserList();
    const id = process.argv[2] || (knownUsers.length === 1 ? knownUsers[0] : null);
    if(!/^\d+$/.test(id || "")) throw new Error("Pass your Discord user ID: node scripts/riot-login.js <id>");

    console.log("Sign in to Riot in the window that just opened. It closes by itself when you finish.");
    const ssid = await captureSsid();

    const result = await redeemCookies(id, `ssid=${ssid}`);
    if(!result.success) throw new Error("Riot rejected the session. Please try again.");
    console.log(`Signed in as ${getUser(id).username}. You can use /shop in Discord now.`);
}

if(process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
    main().then(() => process.exit(0), e => {
        console.error(e.message);
        process.exit(1);
    });
}
