// Runs the whole bot against a fake Discord and a fake Riot, to catch library updates that break it
import {after, before, test} from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {once} from "node:events";
import fs from "node:fs";
import os from "node:os";
import {fileURLToPath} from "node:url";
import path from "node:path";
import {ComponentType, InteractionType, MessageFlags} from "discord.js";
import {buttonId, FakeDiscord, flatten, ids, textOf, token, waitFor} from "./support/fakeDiscord.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const discord = new FakeDiscord();
let folder, bot, output = "";

const startBot = async () => {
    let started = "";
    bot = spawn(process.execPath, ["--import", new URL("./support/fakeRiot.js", import.meta.url).href, path.join(root, "SkinPeek.js")], {
        cwd: folder,
        env: {PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, FAKE_DISCORD: `http://${discord.host}/api`, SKINPEEK_OWNER_ID: ids.user, SKINPEEK_HENRIKDEV_KEY: "henrik-secret"}
    });
    for(const stream of [bot.stdout, bot.stderr]) stream.on("data", data => { started += data; output += data; });
    await waitFor(() => started.includes("Skins loaded!") && discord.commands.length, "the bot to start");
}

const stopBot = async () => {
    bot.kill();
    await once(bot, "exit");
}

const user = {id: ids.user, username: "tester", discriminator: "0", avatar: null};
const isV2 = (message) => Boolean(message.flags & MessageFlags.IsComponentsV2);

before(async () => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), "skinpeek-"));
    for(const name of ["assets", "languages"]) fs.symlinkSync(path.join(root, name), path.join(folder, name), "junction");
    fs.writeFileSync(path.join(folder, "config.json"), JSON.stringify({token, HDevTokenAlert: false, refreshSkins: "*/2 * * * * *"}));

    await discord.start();
    await startBot();
});

after(async () => {
    await stopBot();
    discord.stop();
    fs.rmSync(folder, {recursive: true, force: true});
});

test("/cookies opens a form, which logs you in", async () => {
    const {message} = await discord.command("cookies");
    assert.equal(message.modal.custom_id, "cookies");

    const failure = await discord.submit("cookies", "cookies", "bad");
    assert.doesNotMatch(failure.message.embeds[0].description, /Test#EUW/);

    const success = await discord.submit("cookies", "cookies", "good");
    assert.match(success.message.embeds[0].description, /Test#EUW/);
});

test("/shop shows the skins, and its buttons work", async () => {
    const {message} = await discord.command("shop");
    assert.ok(isV2(message));
    for(const n of [1, 2, 3, 4]) assert.match(textOf(message), new RegExp(`Skin ${n} ES\\n<:ValPointsIcon:\\d+> 1775`));

    await discord.click(message, buttonId(message, "account/accessoryshop"));
    assert.match(textOf(message), /Spray ES/);

    await discord.click(message, buttonId(message, "account/shop"));
    assert.match(textOf(message), /Skin 1 ES/);

    const levels = await discord.select(message, "select-skin-with-level", flatten(message.components).find(c => c.options).options[0].value);
    const select = flatten(levels.message.components).find(c => c.options);
    const video = await discord.select(levels.message, select.custom_id, select.options[0].value);
    assert.equal(flatten(video.message.components).find(c => c.type === ComponentType.MediaGallery).items[0].media.url, "https://example.com/1.mp4");
});

test("right-clicking on a user shows their shop", async () => {
    const resolved = {users: {[ids.user]: user}, members: {[ids.user]: {roles: [], permissions: "8", joined_at: "2026-01-01T00:00:00Z", flags: 0}}};
    const {message} = await discord.command("View shop", undefined, {type: 2, target_id: ids.user, resolved});
    assert.match(textOf(message), /Skin 1 ES/);
});

test("/nightmarket shows the discounts", async () => {
    const {message} = await discord.command("nightmarket");
    assert.match(textOf(message), /1242/);
});

test("/bundles and /bundle", async () => {
    const {message} = await discord.command("bundles");
    assert.match(textOf(message), /Bundle 30 ES/);

    await discord.click(message, buttonId(message, "viewbundle"), i => i.message);
    assert.match(textOf(message), /Skin 1 ES/);

    const {message: found} = await discord.command("bundle", [{name: "bundle", type: 3, value: "bundle 31"}]);
    assert.match(textOf(found), /Bundle 31 ES/);
});

test("/balance", async () => {
    const {message} = await discord.command("balance");
    assert.match(JSON.stringify(message.embeds), /1000/);
});

test("every page button in a weapon's collection works", async () => {
    const {message} = await discord.command("collection", [{name: "weapon", type: 3, value: "Vandal"}]);
    const buttons = () => flatten(message.components).map(c => c.custom_id).filter(id => id?.startsWith("cl"));
    assert.equal(buttons().length, 2);
    assert.ok(buttons().every(id => id.startsWith("clwpage/")));
    assert.match(message.embeds[0].description, /\*\*1\*\* of \*\*2\*\*/);

    await discord.click(message, buttons()[1]);
    assert.match(message.embeds[0].description, /\*\*2\*\* of \*\*2\*\*/);
    await discord.click(message, buttons()[0]);
    assert.match(message.embeds[0].description, /\*\*1\*\* of \*\*2\*\*/);
});

test("skin alerts and the daily shop are sent on schedule", async () => {
    const file = path.join(folder, "data", "users", `${ids.user}.json`);
    const json = JSON.parse(fs.readFileSync(file, "utf-8"));
    json.accounts[0].alerts = [{uuid: "00000000-0000-4000-8000-000000000001", channel_id: ids.channel}];
    json.settings.dailyShop = ids.channel;
    fs.writeFileSync(file, JSON.stringify(json));

    await waitFor(() => discord.sent.length >= 2, "the scheduled messages");
    const daily = discord.sent.find(isV2), alert = discord.sent.find(message => !isV2(message));
    assert.match(textOf(daily), /Skin 1 ES|Skin 1/);
    assert.deepEqual(daily.allowed_mentions, {users: [ids.user]});
    assert.deepEqual(alert.allowed_mentions, {users: [ids.user]});
    assert.ok(buttonId(alert, "removealert/").endsWith("/puuid"));
    assert.match(alert.embeds[0].description, /Skin 1/);
});

test("the alert check survives a blocked IP address, and announces an expired session", async () => {
    const file = path.join(folder, "data", "users", `${ids.user}.json`);
    const original = fs.readFileSync(file, "utf-8");
    const useCookie = (ssid) => {
        const json = JSON.parse(original);
        json.accounts[0].auth = {rso: "h.e30.s", cookies: {ssid}}; // the token has no expiry date, so it counts as expired
        fs.rmSync(path.join(folder, "data", "shopCache"), {recursive: true, force: true});
        fs.mkdirSync(path.join(folder, "data", "shopCache"));
        fs.writeFileSync(file, JSON.stringify(json));
    }
    const finished = () => output.split("Finished checking alerts!").length;
    const waitForChecks = async (n) => { const start = finished(); await waitFor(() => finished() >= start + n, `${n} alert checks`, 20_000); }

    useCookie("blocked");
    await waitForChecks(1);
    let sent = discord.sent.length;
    const blocks = () => output.split("skipping this account until the next alert check").length;
    const before = blocks(), checks = finished();
    await waitForChecks(2);
    assert.ok(blocks() > before && blocks() - before <= finished() - checks + 1); // once per check
    assert.equal(discord.sent.length, sent);
    assert.equal(JSON.parse(fs.readFileSync(file, "utf-8")).accounts[0].auth.cookies.ssid, "blocked"); // still logged in

    // the alert and the daily shop are in the same channel, so each check sends one message, up to authFailureStrikes
    useCookie("bad");
    sent = discord.sent.length;
    await waitForChecks(4);
    const messages = discord.sent.slice(sent).filter(message => message.embeds[0]?.description.includes("/cookies"));
    assert.equal(messages.length, 2);

    fs.writeFileSync(file, original);
});

test("commands and emojis are only uploaded once", async () => {
    const emojis = discord.emojis.length;
    assert.equal(discord.deploys, 1);
    await stopBot();
    await startBot();
    await discord.command("shop");
    assert.equal(discord.deploys, 1);
    assert.equal(discord.emojis.length, emojis);
});

test("/info links the privacy policy", async () => {
    const {message} = await discord.command("info");
    assert.match(JSON.stringify(message.embeds), /PRIVACY\.md/);
});

test("/update edits its deferred reply", async () => {
    const {message, edits} = await discord.command("update");
    assert.equal(edits, 1);
    assert.match(message.embeds[0].description, /Test#EUW/);
});

const account = value => [{name: "account", type: 3, value}];
const userFile = () => path.join(folder, "data", "users", ids.user + ".json");
const readUser = () => JSON.parse(fs.readFileSync(userFile(), "utf8"));

test("/account leaves the selection alone on invalid input", async () => {
    for(const value of ["2abc", "99"]) {
        await discord.command("account", account(value));
        assert.equal(readUser().currentAccount, 1);
    }
});

test("/logout autocompletes accounts", async () => {
    const result = await discord.interact(InteractionType.ApplicationCommandAutocomplete, {
        id: "1", name: "logout", type: 1, options: [{...account("Test")[0], focused: true}]
    }, {isDone: i => i.choices});
    assert.deepEqual(result.choices, [{name: "Test#EUW", value: "1"}]);
});

test("collection controls recheck privacy before deferring", async () => {
    const id = "200000000000000002";
    const other = readUser();
    other.settings.othersCanViewColl = false;
    other.settings.dailyShop = false;
    other.accounts[0] = {...other.accounts[0], id, auth: null, alerts: []};
    fs.writeFileSync(path.join(folder, "data", "users", id + ".json"), JSON.stringify(other));
    for(const custom_id of [`clpage/${id}/0`, `clswitch/s/${id}`, `clwpage/0/${id}/0`]) {
        const {message} = await discord.click(discord.sent[0], custom_id, i => i.message);
        assert.ok(message.flags & MessageFlags.Ephemeral);
        assert.match(message.embeds[0].description, new RegExp(id));
    }
    const {message} = await discord.submit(`gotopage/clpage/${id}/2`, "pageIndex", "1");
    assert.ok(message.flags & MessageFlags.Ephemeral);
    assert.match(message.embeds[0].description, new RegExp(id));
});

test("/logout keeps alerts and settings until the user signs back in", async () => {
    const before = readUser();
    await discord.command("logout");
    const after = readUser();
    assert.equal(after.accounts[0].auth, null);
    assert.deepEqual(after.accounts[0].alerts, before.accounts[0].alerts);
    assert.deepEqual(after.settings, before.settings);
    const source = discord.sent[0];
    const result = await discord.click(source, `clpage/${ids.user}/0`, i => i.followUps.length);
    assert.equal(result.message, source);
    assert.equal(result.edits, 0);
    assert.ok(result.followUps[0].flags & MessageFlags.Ephemeral);
    await discord.submit("cookies", "cookies", "ssid=good");
    assert.ok(readUser().accounts[0].auth);
    assert.deepEqual(readUser().accounts[0].alerts, before.accounts[0].alerts);
});

test("/alert and automatic buttons remove from the original account after switching", async () => {
    const {message} = await discord.command("alert", [{name: "skin", type: 3, value: "Skin 2 ES"}]);
    const automatic = discord.sent.find(item => buttonId(item, "removealert/"));
    const json = readUser();
    json.accounts.push({...json.accounts[0], puuid: "second-puuid", username: "Second", auth: null});
    fs.writeFileSync(userFile(), JSON.stringify(json));
    await discord.command("account", account("2"));
    assert.equal(readUser().currentAccount, 2);
    for(const source of [message, automatic]) {
        const id = buttonId(source, "removealert/");
        assert.ok(id.endsWith("/puuid"));
        await discord.click({...source, flags: MessageFlags.Ephemeral}, id, i => i.message);
    }
    assert.deepEqual(readUser().accounts.map(a => a.alerts.length), [0, 2]);
});

test("/forget deletes the selected account and then all remaining accounts", async () => {
    await discord.command("forget", account("2"));
    assert.deepEqual(readUser().accounts.map(a => a.puuid), ["puuid"]);
    await discord.command("forget");
    assert.equal(fs.existsSync(userFile()), false);
    await discord.submit("cookies", "cookies", "ssid=good");
});

test("someone who spams commands is told to slow down, then ignored", async () => {
    await stopBot(); // the counts are kept in memory
    await startBot();
    const {message: shop} = await discord.command("shop");
    let answers = [];
    for(let i = 0; i < 25 && !/te ignoraré/.test(answers.at(-1)); i++) {
        const {message} = await discord.command("bundles");
        answers.push(message.embeds[0]?.description || "");
        if(/despacio|ignoraré/.test(answers.at(-1))) assert.ok(message.flags & MessageFlags.Ephemeral);
    }
    assert.equal(answers.filter(text => /Más despacio/.test(text)).length, 9);
    assert.match(answers.at(-1), /te ignoraré/);
    assert.match(output, /Stopped a command from tester/);

    // the buttons don't get an answer either
    await assert.rejects(discord.click(shop, buttonId(shop, "account/accessoryshop"), i => i.message, 500), /Timed out/);
});

test("admins can change settings, but never see or change secrets", async () => {
    // stop the scheduled messages, so that the only new message is the reply
    fs.rmSync(path.join(folder, "data", "users"), {recursive: true});

    const mention = `<@${ids.app}> `;
    const config = await discord.say(mention + "!config read");
    assert.match(config, /"HDevToken": "\[redacted\]"/);
    assert.match(await discord.say(mention + "!config HDevToken typed-secret"), /SKINPEEK_HENRIKDEV_KEY/);
    assert.match(await discord.say(mention + "!config HDevTokenAlert false"), /Set the config value `HDevTokenAlert` to `false`/);
    assert.match(await discord.say(mention + "!status hello"), /hello/);

    const saved = fs.readFileSync(path.join(folder, "config.json"), "utf-8");
    assert.match(saved, /hello/);
    assert.doesNotMatch(saved, /henrik-secret|typed-secret/);
    for(const secret of [token, "henrik-secret", "typed-secret"]) assert.ok(!(config + output).includes(secret));
});

test("Discord accepted everything, and nothing is deprecated", () => {
    assert.deepEqual(discord.problems, []);
    assert.doesNotMatch(output, /Deprecat|TypeError|Uncaught exception/);
});
