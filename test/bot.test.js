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
import {writeFileAtomic} from "../misc/files.js"; // the bot may read a user at any time
import {buttonId, FakeDiscord, flatten, ids, isAnswered, textOf, token, waitFor} from "./support/fakeDiscord.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const discord = new FakeDiscord();
let folder, bot, output = "";

const noLimits = {SKINPEEK_COMMANDS_PER_MINUTE: "1000", SKINPEEK_ACTIONS_PER_MINUTE: "1000", SKINPEEK_LOGINS_PER10_MINUTES: "1000", SKINPEEK_TOTAL_LOGINS_PER_MINUTE: "1000"};

const startBot = async (env = noLimits) => {
    let started = "";
    bot = spawn(process.execPath, ["--import", new URL("./support/fakeRiot.js", import.meta.url).href, path.join(root, "SkinPeek.js")], {
        cwd: folder,
        env: {PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, FAKE_DISCORD: `http://${discord.host}/api`, SKINPEEK_OWNER_ID: ids.user, SKINPEEK_HENRIKDEV_KEY: "henrik-secret", ...env}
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

const cookie = (start) => start + "x".repeat(60);

test("/cookies opens a form, which logs you in", async () => {
    const {message} = await discord.command("cookies");
    assert.equal(message.modal.custom_id, "cookies");

    const notACookie = await discord.submit("cookies", "cookies", "bad");
    assert.match(notACookie.message.embeds[0].description, /Eso no es la cookie/);
    const failure = await discord.submit("cookies", "cookies", cookie("bad"));
    assert.doesNotMatch(failure.message.embeds[0].description, /Test#EUW/);

    const success = await discord.submit("cookies", "cookies", cookie("good"));
    assert.match(success.message.embeds[0].description, /Test#EUW/);
});

test("/shop shows the skins, and its buttons work", async () => {
    const {message} = await discord.command("shop");
    assert.ok(isV2(message));
    for(const n of [1, 2, 3, 4]) assert.match(textOf(message), new RegExp(`Skin ${n} MX\\n<:ValPointsIcon:\\d+> 1775`));

    await discord.click(message, buttonId(message, "account/accessoryshop"));
    assert.match(textOf(message), /Spray MX[^]*Flex MX[^]*Artículo nuevo/); // the last one isn't in valorant-api.com yet

    await discord.click(message, buttonId(message, "account/shop"));
    assert.match(textOf(message), /Skin 1 MX/);

    const levels = await discord.select(message, "select-skin-with-level", flatten(message.components).find(c => c.options).options[0].value);
    const select = flatten(levels.message.components).find(c => c.options);
    const video = await discord.select(levels.message, select.custom_id, select.options[0].value);
    assert.equal(flatten(video.message.components).find(c => c.type === ComponentType.MediaGallery).items[0].media.url, "https://example.com/1.mp4");
});

test("right-clicking on a user shows their shop", async () => {
    const resolved = {users: {[ids.user]: user}, members: {[ids.user]: {roles: [], permissions: "8", joined_at: "2026-01-01T00:00:00Z", flags: 0}}};
    const {message} = await discord.command("View shop", undefined, {type: 2, target_id: ids.user, resolved});
    assert.match(textOf(message), /Skin 1 MX/);
});

test("/nightmarket shows the discounts", async () => {
    const {message} = await discord.command("nightmarket");
    assert.match(textOf(message), /1242/);
});

test("/bundles and /bundle", async () => {
    const {message} = await discord.command("bundles");
    assert.match(textOf(message), /Bundle 30 MX/);

    await discord.click(message, buttonId(message, "viewbundle"), i => i.message);
    assert.match(textOf(message), /Skin 1 MX/);

    const {message: found} = await discord.command("bundle", [{name: "bundle", type: 3, value: "bundle 31"}]);
    assert.match(textOf(found), /Bundle 31 MX/);

    // two have this name, and choosing one of them is enough
    const repeated = {name: "bundle", type: 3, value: "repeated"};
    const {choices} = await discord.interact(InteractionType.ApplicationCommandAutocomplete, {
        id: "1", name: "bundle", type: 1, options: [{...repeated, focused: true}]
    }, {isDone: i => i.choices});
    assert.deepEqual(choices.map(({name}) => name), ["Repeated MX (Repeated) - a la venta ahora", "Repeated MX (Repeated) 2"]);
    const {message: chosen} = await discord.command("bundle", [{...repeated, value: choices[1].value}]);
    assert.doesNotMatch(JSON.stringify(chosen.components || []), /bundle-select/);
    assert.match(textOf(chosen), /Riot no da los datos/);
    const {message: asked} = await discord.command("bundle", [repeated]);
    assert.match(JSON.stringify(asked.components), /bundle-select/);

    // the one on sale goes first, although it's the last one in the list
    const {options} = flatten(asked.components).find(c => c.options);
    assert.deepEqual(options.map(({label}) => label), ["Repeated MX (Repeated) - a la venta ahora", "Repeated MX (Repeated) 2"]);
    assert.ok(options[0].value.endsWith("33"));
});

test("/battlepass works if Riot leaves out the numbers that are 0", async () => {
    const {message} = await discord.command("battlepass");
    const text = JSON.stringify(message.embeds);
    assert.match(text, /Skin 1 MX[^]*0 \/ 0/);
    assert.doesNotMatch(text, /NaN|undefined/);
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
    assert.match(message.embeds[0].description, /\*\*1\*\* de \*\*2\*\*/);

    await discord.click(message, buttons()[1]);
    assert.match(message.embeds[0].description, /\*\*2\*\* de \*\*2\*\*/);
    await discord.click(message, buttons()[0]);
    assert.match(message.embeds[0].description, /\*\*1\*\* de \*\*2\*\*/);
});

test("skin alerts and the daily shop are sent on schedule", async () => {
    const file = path.join(folder, "data", "users", `${ids.user}.json`);
    const json = JSON.parse(fs.readFileSync(file, "utf-8"));
    json.accounts[0].alerts = [{uuid: "00000000-0000-4000-8000-000000000001", channel_id: ids.channel}];
    json.settings.dailyShop = ids.channel;
    writeFileAtomic(file, JSON.stringify(json));

    await waitFor(() => discord.sent.some(isV2), "the scheduled messages");
    const daily = discord.sent.find(isV2), alert = discord.sent.find(message => !isV2(message));
    assert.match(textOf(daily), /Skin 1 MX|Skin 1/);
    assert.deepEqual(daily.allowed_mentions, {users: [ids.user]});
    assert.deepEqual(alert.allowed_mentions, {users: [ids.user]});
    assert.ok(buttonId(alert, "removealert/").endsWith("/puuid"));
    assert.match(alert.embeds[0].description, /Skin 1/);
    assert.match(alert.embeds[0].description, /1775/);
    assert.doesNotMatch(alert.embeds[0].description, /<@/); // the ping is already above the box

    // it's also in the Night Market and in the three bundles
    const other = discord.sent.filter(message => !isV2(message))[1];
    assert.match(other.embeds[0].description, /está a la venta/);
    assert.match(other.embeds[1].description, /1242 ~~1775~~ \(-30%\)\nEn tu Mercado Nocturno/);
    assert.match(other.embeds[2].description, /1775\nEn el paquete \*\*Bundle 30 MX\*\*/);
    assert.equal(other.components[0].components.length, 1);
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
    assert.match(JSON.stringify(message.embeds), /¡Todo funciona!/);
    assert.doesNotMatch(JSON.stringify(message.embeds), /Up and running| by /);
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
    assert.deepEqual(result.choices, [{name: "Test#EUW", value: "puuid"}]);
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

const stranger = "200000000000000003";
const press = (source, custom_id, isDone = i => i.message) => discord.interact(InteractionType.MessageComponent, {custom_id, component_type: ComponentType.Button}, {source, isDone, from: stranger});

test("account buttons follow the owner's settings, and only the owner can switch accounts", async () => {
    const original = readUser();
    const json = structuredClone(original);
    json.accounts.push({...json.accounts[0], puuid: "second-puuid", username: "Second"});
    const save = (settings) => writeFileAtomic(userFile(), JSON.stringify({...json, settings: {...json.settings, dailyShop: false, ...settings}}));

    save({othersCanViewShop: false, othersCanViewColl: false, othersCanViewProfile: false});
    const {message: shop} = await discord.command("shop");
    for(const page of ["shop/x/daily", "accessoryshop/x/accessory", "nm/x/c", "bp/x/c", "cl/x/c", "clw-0/x/c", "profile/x/c", "comphistory/x/c", "alerts/x/c"]) {
        const {message} = await press(shop, "account/" + page.replace("x", ids.user));
        assert.notEqual(message, shop, page);
        assert.ok(message.flags & MessageFlags.Ephemeral, page);
    }

    save({});
    const {message: refusal} = await press(shop, `account/shop/${ids.user}/2`);
    assert.ok(refusal.flags & MessageFlags.Ephemeral);
    assert.equal(readUser().currentAccount, 1);

    // the clicker has no account, so this can only be the owner's
    await press(shop, `account/nm/${ids.user}/c`, i => i.edits);
    assert.match(textOf(shop), new RegExp(`<@${ids.user}>[^]*1242`));
    assert.doesNotMatch(textOf(shop), /Test#EUW/);
    writeFileAtomic(userFile(), JSON.stringify(original));
});

test("a button goes back to normal if something fails", async () => {
    const {message} = await discord.command("shop");
    // this one asks a server that the test doesn't have
    flatten(message.components).find(c => c.custom_id === `account/accessoryshop/${ids.user}/accessory`).custom_id = `account/comphistory/${ids.user}/c`;
    const {followUps} = await discord.click(message, `account/comphistory/${ids.user}/c`, i => i.followUps.length);
    assert.ok(followUps[0].flags & MessageFlags.Ephemeral);
    assert.ok(buttonId(message, "account/comphistory"));
    assert.doesNotMatch(JSON.stringify(message.components), /⏳/);
});

test("/settings set is private, and needs an account", async () => {
    const options = [{name: "set", type: 1, options: [{name: "setting", type: 3, value: "hideIgn"}]}];
    const {message} = await discord.command("settings", options);
    assert.ok(message.flags & MessageFlags.Ephemeral);

    const {message: refusal} = await discord.interact(InteractionType.ApplicationCommand, {id: "1", name: "settings", type: 1, options}, {from: stranger});
    assert.match(refusal.embeds[0].description, /Aún no has iniciado sesión/);
});

test("/alert suggests what was typed, with the English name too", async () => {
    const {choices} = await discord.interact(InteractionType.ApplicationCommandAutocomplete, {
        id: "1", name: "alert", type: 1, options: [{name: "skin", type: 3, value: "skin 3", focused: true}]
    }, {isDone: i => i.choices});
    assert.deepEqual(choices, [{name: "Skin 3 MX (Skin 3)", value: "Skin 3"}]);
});

// adds an alert to the first account. the bot saves what the answer said after sending it, and a test that
// changes the same file before that would undo the changes of the bot, or the other way around
const addingAlert = async (uuid, interact) => {
    const isSaved = () => `nightMarket/${uuid}` in (readUser().accounts[0].checks?.told || {});
    assert.ok(!isSaved());
    const interaction = await interact();
    await waitFor(isSaved, "the alert to be saved");
    return interaction;
}

test("/alert only offers the skins with the word that was typed", async () => {
    const {message} = await discord.command("alert", [{name: "skin", type: 3, value: "oni"}]);
    const {options} = flatten(message.components).find(c => c.options);
    assert.deepEqual(options.map(({label}) => label).sort(), ["Oni Ghost MX (Oni Ghost)", "Oni Vandal MX (Oni Vandal)"]);
});

test("/alert can be for a weapon or a collection", async () => {
    const suggest = async value => (await discord.interact(InteractionType.ApplicationCommandAutocomplete, {
        id: "1", name: "alert", type: 1, options: [{name: "skin", type: 3, value, focused: true}]
    }, {isDone: i => i.choices})).choices;
    const collection = {name: "Origin MX / Origin (toda la colección)", value: "theme:00000000-0000-4000-8000-000000000061"};
    const weapon = {name: "Vandal MX / Vandal (todas las skins)", value: "weapon:9c82e19d-4575-0200-1a81-3eacf00cf872"};
    assert.deepEqual(await suggest("orig"), [collection]);
    assert.deepEqual((await suggest("vandal"))[0], weapon);
    assert.deepEqual((await suggest(""))[0], weapon); // so that they know that they can

    const original = readUser();
    const user = {id: ids.user, username: "tester", discriminator: "0"};
    const asSource = (message, name) => ({...message, interaction: {id: "1", type: 2, name, user}, interaction_metadata: {id: "1", type: 2, user, authorizing_integration_owners: {}}});

    // typed without choosing a suggestion
    const {message: question} = await discord.command("alert", [{name: "skin", type: 3, value: "vandal"}]);
    const menu = flatten(question.components).find(c => c.options);
    assert.deepEqual(menu.options.map(({value}) => value).slice(0, 2), [weapon.value, "skin-00000000-0000-4000-8000-000000000007"]);
    await discord.select(asSource(question, "alert"), menu.custom_id, weapon.value);

    const {message} = await discord.command("alert", [{name: "skin", type: 3, value: collection.value}]);
    assert.match(message.embeds[0].description, /Origin MX \(toda la colección\)[^]*Una vez al día[^]*Skin 2 MX[^]*En tu tienda diaria/);
    const {message: repeated} = await discord.command("alert", [{name: "skin", type: 3, value: collection.value}]);
    assert.match(repeated.embeds[0].description, /Ya tienes una alerta para \*\*Origin MX/);

    const {message: list} = await discord.command("alerts");
    const names = list.embeds[0].fields.map(({name, value}) => `${name} ${value}`);
    assert.match(names.join(), /Vandal MX \(todas las skins\) Skins: 10[^]*Origin MX \(toda la colección\) Skins: 10/);
    const {message: removed} = await discord.click(asSource(list, "alerts"), buttonId(list, `removealert/${weapon.value}`), isAnswered);
    assert.match(removed.embeds[0].description, /Quité la alerta de \*\*Vandal MX/);
    assert.deepEqual(readUser().accounts[0].alerts.map(({uuid}) => uuid).slice(-1), [collection.value]);
    writeFileAtomic(userFile(), JSON.stringify(original));
});

test("what /alert found is told later if its answer doesn't arrive", async () => {
    const original = readUser();
    writeFileAtomic(userFile(), JSON.stringify({...original, accounts: original.accounts.map(account => ({...account, alerts: [], checks: {}}))}));
    const count = discord.sent.length;
    discord.rejectNext = body => JSON.stringify(body).includes("Skin 3 MX");
    await discord.command("alert", [{name: "skin", type: 3, value: "Skin 3 MX"}]);
    assert.equal(discord.rejectNext, null);
    await waitFor(() => discord.sent.length >= count + 2, "the alerts of the next check");
    const [inShop, elsewhere] = discord.sent.slice(count);
    assert.match(inShop.embeds[0].description, /Skin 3 MX/);
    assert.match(elsewhere.embeds[1].description, /En tu Mercado Nocturno/);
    await waitFor(() => readUser().accounts[0].checks.shopExpires, "the end of the check");
    writeFileAtomic(userFile(), JSON.stringify(original));
});

test("/history shows the saved shops, finds a skin, and can be deleted", async () => {
    const file = path.join(folder, "data", "shopHistory", "puuid.json");
    const original = fs.readFileSync(file, "utf-8"), user = {id: ids.user, username: "tester", discriminator: "0"};
    const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    const dayOf = n => new Date(Date.now() - (10 - n) * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const days = Object.fromEntries([1, 2, 3, 4, 5, 6].map(day => [dayOf(day), [uuid(day), uuid(7)]]));
    fs.writeFileSync(file, JSON.stringify({version: 1, days, nightMarkets: {[dayOf(5)]: [{uuid: uuid(8), realPrice: 1775, nmPrice: 1000, percent: 43}]}}));
    const source = message => ({...message, interaction_metadata: {id: "1", type: 2, user, authorizing_integration_owners: {}}});
    const start = day => Date.parse(`${dayOf(day)}T00:00:00Z`) / 1000;

    const {message} = await discord.command("history");
    assert.ok(message.flags & MessageFlags.Ephemeral);
    const {description} = message.embeds.at(-1);
    assert.match(description, new RegExp(`Tiendas diarias guardadas: \\*\\*6\\*\\*. La primera es del <t:${start(1)}:D>[^]*Desde el <t:${start(6)}:f>[^]*hasta el <t:${start(6) - 1}:D>`));
    assert.ok(message.embeds.at(-1).footer);
    assert.match(description, /Oni Ghost MX · \S+ 1000 ~~1775~~ \(-43%\)/);
    assert.doesNotMatch(description, /Skin 2 MX/); // in the next page
    const {message: next} = await discord.click(source(message), buttonId(message, `changehistorypage/${ids.user}/1`), i => i.message);
    assert.match(next.embeds.at(-1).description, /Skin 2 MX[^]*Skin 1 MX/);

    const search = async value => (await discord.command("history", [{name: "skin", type: 3, value}])).message.embeds.at(-1);
    assert.equal((await search("Skin 3")).description.match(/<t:/g).length, 1);
    assert.equal((await search("Oni")).description.match(/<t:/g).length, 7); // both skins
    assert.match((await search("Skin 3")).title, /"Skin 3 MX"/); // a suggestion has the name in English
    const {message: searched} = await discord.command("history", [{name: "skin", type: 3, value: "Portal"}]);
    assert.equal(buttonId(searched, "deletehistory/"), undefined); // it would look like it only deletes that skin

    const suggest = async value => (await discord.interact(InteractionType.ApplicationCommandAutocomplete, {
        id: "1", name: "history", type: 1, options: [{name: "skin", type: 3, value, focused: true}]
    }, {isDone: i => i.choices})).choices.map(({value}) => value);
    assert.deepEqual(await suggest(""), ["Skin 6", "Oni Vandal", "Oni Ghost", "Skin 5", "Skin 4"]);
    fs.writeFileSync(file, JSON.stringify({version: 1, days: {[dayOf(10)]: [uuid(6)]}, nightMarkets: {}}));
    assert.equal((await suggest("skin"))[0], "Skin 6");
    const today = (await discord.command("history")).message.embeds.at(-1).description;
    assert.match(today, new RegExp(`En tu tienda ahora, desde el <t:${start(10)}:f>`));
    fs.writeFileSync(file, JSON.stringify({version: 1, days, nightMarkets: {}}));
    assert.match((await search("Portal")).description, /no está en ninguna/);
    assert.match((await search("zz".repeat(2500))).description, /^\*\*z{100}\.\.\.\*\* no está/); // more than what fits in an embed

    const {message: question} = await discord.click(source(message), buttonId(message, "deletehistory/ask/"), i => i.message);
    assert.match(question.embeds[0].description, /No se puede deshacer[^]*Seguiré guardando/);
    assert.equal(JSON.parse(fs.readFileSync(file, "utf-8")).version, 1);
    assert.equal(Object.keys(JSON.parse(fs.readFileSync(file, "utf-8")).days).length, 6); // it asks first
    const [yes, no] = flatten(question.components).filter(c => c.custom_id);
    assert.deepEqual([no.label, yes.label], ["No, dejarlas", "Sí, borrar para siempre"]);
    const {message: kept} = await discord.click(source({...question}), no.custom_id, i => i.message);
    assert.match(kept.embeds[0].description, /No borré nada/);
    assert.equal(kept.components.length, 0);
    assert.equal(Object.keys(JSON.parse(fs.readFileSync(file, "utf-8")).days).length, 6);
    assert.deepEqual(question.components.map(row => row.components[0].custom_id.split("/")[1]), ["yes", "no"]); // the last one is where the first button was
    const {message: tooSoon} = await discord.click(source(question), yes.custom_id, i => i.message);
    assert.match(tooSoon.embeds[0].description, /Todavía no borré nada/);
    assert.equal(Object.keys(JSON.parse(fs.readFileSync(file, "utf-8")).days).length, 6);
    const earlier = String(BigInt(question.id) - (3000n << 22n)); // ids have the time
    await discord.click({...source(question), id: earlier}, yes.custom_id, i => i.message);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf-8")).days, {});
    assert.match((await discord.command("history")).message.embeds.at(-1).description, /Todavía no he guardado[^]*La próxima/);

    // what each situation says
    const saved = readUser();
    const withSettings = (settings, change = {}) => writeFileAtomic(userFile(), JSON.stringify({...saved, settings: {...saved.settings, ...settings}, accounts: [{...saved.accounts[0], ...change}]}));
    const texts = async () => (await discord.command("history")).message.embeds.map(({description, footer}) => description + (footer?.text || ""));
    const empty = fs.readFileSync(file, "utf-8");
    fs.writeFileSync(file, JSON.stringify({version: 1, days, nightMarkets: {}}));
    withSettings({saveShopHistory: false});
    assert.doesNotMatch((await texts()).join(), /Guardo tu tienda/);
    fs.writeFileSync(file, empty);
    withSettings({saveShopHistory: false}, {auth: null});
    const off = await texts();
    assert.match(off[0], /Se cerró tu sesión/);
    assert.match(off[1], /No estoy guardando/);
    assert.match(off[2], /Todavía no he guardado/);
    assert.doesNotMatch(off.join(), /La próxima|Las de antes/);

    withSettings({saveShopHistory: false, hideIgn: true});
    const {message: hidden} = await discord.click(source(message), buttonId(message, "deletehistory/ask/"), i => i.message);
    assert.match(hidden.embeds[0].description, /de Cuenta 1\./);
    assert.doesNotMatch(hidden.embeds[0].description, /Seguiré guardando|Test#EUW/);

    // a message from before /forget
    const hiddenFile = userFile() + ".away";
    fs.renameSync(userFile(), hiddenFile);
    const {message: gone} = await discord.click(source(message), buttonId(next, `changehistorypage/${ids.user}/`), i => i.message);
    fs.renameSync(hiddenFile, userFile());
    assert.match(gone.embeds[0].description, /no has iniciado sesión|\/cookies|\/login/i);

    writeFileAtomic(userFile(), JSON.stringify(saved));
    fs.writeFileSync(file, original);
});

test("/ranking shows the most seen skins", async () => {
    const {message} = await discord.command("ranking");
    assert.equal(message.embeds.length, 2);
    assert.match(message.embeds[1].description, /Últimos 7 días[^]*Por ahora están todas empatadas[^]*▫️ \S+ Skin \d MX · tiendas: 1/);
});

test("/stats is for one skin, and points to /ranking without one", async () => {
    const {message} = await discord.command("stats");
    assert.match(message.embeds[0].description, /De qué skin[^]*`\/ranking`/);
    const {message: one} = await discord.command("stats", [{name: "skin", type: 3, value: "Skin 1 MX"}]);
    assert.match(one.embeds[0].description, /^Tiendas en las que salió: \*\*\d+ de \d+\*\*, en los últimos 14 días/);

    const old = {...message, components: [{type: 1, components: [{type: 2, style: 2, label: "→", custom_id: `changestatspage/${ids.user}/1`}]}]};
    const {message: updated} = await discord.click(old, `changestatspage/${ids.user}/1`, i => i.message);
    assert.match(updated.embeds[0].description, /`\/ranking`/);
});

test("/settings view is private", async () => {
    const {message} = await discord.command("settings", [{name: "view", type: 1}]);
    assert.ok(message.flags & MessageFlags.Ephemeral);
});

test("someone who didn't get a message is told after their next command, once", async () => {
    const json = readUser();
    json.accounts[0].checks = {...json.accounts[0].checks, undelivered: [{at: Date.now(), skins: ["00000000-0000-4000-8000-000000000001"]}]};
    writeFileAtomic(userFile(), JSON.stringify(json));
    await discord.command("cookies"); // it only opens a form, so it can't be said there
    assert.ok(readUser().accounts[0].checks.undelivered);
    const {followUps} = await discord.command("info");
    await waitFor(() => followUps.length, "the notice");
    assert.equal(followUps.length, 1);
    assert.match(followUps[0].embeds[0].description, /no te pude enviar[^]*Skin 1 MX/);
    assert.ok(followUps[0].flags & MessageFlags.Ephemeral);
    assert.equal((await discord.command("info")).followUps.length, 0);
});

test("/logout keeps alerts and settings until the user signs back in", async () => {
    const before = readUser();
    await discord.command("logout");
    const after = readUser();
    assert.equal(after.accounts[0].auth, null);
    assert.deepEqual(after.accounts[0].alerts, before.accounts[0].alerts);
    assert.deepEqual(after.settings, before.settings);
    const paused = await discord.command("alerts");
    assert.match(paused.message.embeds[0].description, /Tus alertas están en pausa/);
    const form = await discord.click(paused.message, buttonId(paused.message, "signin/"), i => i.message);
    assert.equal(form.message.modal.custom_id, "cookies");
    const source = discord.sent[0];
    const result = await discord.click(source, `clpage/${ids.user}/0`, i => i.followUps.length);
    assert.equal(result.message, source);
    assert.equal(result.edits, 0);
    assert.ok(result.followUps[0].flags & MessageFlags.Ephemeral);
    await discord.submit("cookies", "cookies", "ssid=" + cookie("good"));
    assert.ok(readUser().accounts[0].auth);
    assert.deepEqual(readUser().accounts[0].alerts, before.accounts[0].alerts);
});

test("/alert and automatic buttons remove from the original account after switching", async () => {
    const {message} = await addingAlert("00000000-0000-4000-8000-000000000002", () => discord.command("alert", [{name: "skin", type: 3, value: "Skin 2 MX"}]));
    assert.match(message.embeds[0].description, /ahora mismo[^]*En tu tienda diaria[^]*En tu Mercado Nocturno[^]*En el paquete/);
    const automatic = discord.sent.find(item => buttonId(item, "removealert/"));
    const json = readUser();
    json.accounts.push({...json.accounts[0], puuid: "second-puuid", username: "Second", auth: null});
    writeFileAtomic(userFile(), JSON.stringify(json));
    await discord.command("account", account("2"));
    assert.equal(readUser().currentAccount, 2);
    for(const source of [message, automatic]) {
        const id = buttonId(source, "removealert/");
        assert.ok(id.endsWith("/puuid"));
        await discord.click({...source, flags: MessageFlags.Ephemeral}, id, isAnswered);
    }
    assert.deepEqual(readUser().accounts.map(a => a.alerts.length), [0, 2]);
});

test("removing an alert from /alerts updates the list", async () => {
    const original = readUser();
    const uuids = [1, 2, 3].map(n => `00000000-0000-4000-8000-00000000000${n}`);
    const accounts = original.accounts.map((a, i) => i ? a : {...a, alerts: uuids.map(uuid => ({uuid, channel_id: ids.channel}))});
    writeFileAtomic(userFile(), JSON.stringify({...original, currentAccount: 1, accounts}));
    const {message} = await discord.command("alerts");
    assert.equal(message.embeds[0].fields.length, 3);

    const source = {...message, interaction: {id: "1", type: 2, name: "alerts", user}, interaction_metadata: {id: "1", type: 2, user, authorizing_integration_owners: {}}};
    const edited = discord.edited.length;
    await discord.click(source, buttonId(message, `removealert/${uuids[1]}`), isAnswered);
    await waitFor(() => discord.edited.length > edited, "the list to change");
    const list = discord.edited.at(-1);
    assert.equal(list.embeds[0].fields.length, 2);
    assert.doesNotMatch(JSON.stringify(list.components), new RegExp(uuids[1]));
    writeFileAtomic(userFile(), JSON.stringify(original));
});

test("a menu for a new alert keeps the account it was opened with", async () => {
    const json = readUser();
    writeFileAtomic(userFile(), JSON.stringify({...json, currentAccount: 1}));
    const {message} = await discord.command("alert", [{name: "skin", type: 3, value: "Skin"}]);
    const menu = flatten(message.components).find(c => c.custom_id?.startsWith("skin-select/"));
    assert.doesNotMatch(menu.custom_id, /puuid/);

    writeFileAtomic(userFile(), JSON.stringify({...json, currentAccount: 2}));
    const source = {...message, interaction_metadata: {id: "1", type: 2, user: {id: ids.user, username: "tester", discriminator: "0"}, authorizing_integration_owners: {}}};
    const {value} = menu.options[0];
    await addingAlert(value.replace("skin-", ""), () => discord.select(source, menu.custom_id, value));
    assert.deepEqual(readUser().accounts.map(a => a.alerts.length), json.accounts.map((a, i) => a.alerts.length + (i === 0 ? 1 : 0)));

    writeFileAtomic(userFile(), JSON.stringify(json));
    const {message: refusal} = await discord.select(source, "skin-select/deleted", menu.options[0].value);
    assert.match(refusal.embeds[0].description, /\/accounts/);
    assert.deepEqual(readUser().accounts, json.accounts);
});

// does something while the bot is waiting for an answer from Riot
const during = async (request, start, change) => {
    const file = path.join(folder, "held-request");
    fs.rmSync(file + "-arrived", {force: true});
    fs.writeFileSync(file, request);
    try {
        const pending = start();
        await waitFor(() => fs.existsSync(file + "-arrived"), "the request to " + request);
        await change();
        fs.rmSync(file);
        return await pending;
    } finally {
        fs.rmSync(file, {force: true});
        fs.rmSync(file + "-arrived", {force: true});
    }
}

test("someone who closes or deletes their collection while it's loading isn't shown", async () => {
    const id = "200000000000000004", file = path.join(folder, "data", "users", id + ".json");
    const {accounts: [account], settings} = readUser();
    const other = (puuid) => ({currentAccount: 1, accounts: [{...account, id, puuid, username: "Slow#1", alerts: []}], settings: {...settings, dailyShop: false}});
    const options = [{name: "user", type: 6, value: id}, {name: "weapon", type: 3, value: "Vandal"}];
    const resolved = {users: {[id]: {...user, id}}};

    for(const [puuid, change, answer] of [
        ["slow-1", () => writeFileAtomic(file, JSON.stringify({...other("slow-1"), settings: {...settings, dailyShop: false, othersCanViewColl: false}})), /no permite que otras personas vean su colección/],
        ["slow-2", () => fs.rmSync(file), /no ha iniciado sesión|no tiene/]
    ]) {
        writeFileAtomic(file, JSON.stringify(other(puuid)));
        const {message} = await during("entitlements/" + puuid, () => discord.command("collection", options, {resolved}), change);
        assert.match(message.embeds[0].description, answer);
        assert.equal(message.components.length, 0);
    }
});

test("someone who deletes one account while its shop is loading shows the one that is left", async () => {
    const id = "200000000000000004", file = path.join(folder, "data", "users", id + ".json");
    const {accounts: [first], settings} = readUser();
    const accounts = ["gone-1", "left-1"].map(puuid => ({...first, id, puuid, username: puuid, alerts: []}));
    const save = (accounts, changes) => writeFileAtomic(file, JSON.stringify({currentAccount: 1, accounts, settings: {...settings, dailyShop: false, ...changes}}));
    const options = [{name: "user", type: 6, value: id}];
    const resolved = {users: {[id]: {...user, id}}};

    save(accounts);
    const {message} = await during("storefront/gone-1", () => discord.command("shop", options, {resolved}), () => save(accounts.slice(1)));
    assert.match(textOf(message), /Skin 1/);
    assert.deepEqual(["gone-1", "left-1"].map(puuid => fs.existsSync(path.join(folder, "data", "shopCache", puuid + ".json"))), [false, true]);

    // the same shop, but its buttons were turned off while it was loading
    save([{...accounts[0], puuid: "gone-2"}], {othersCanUseAccountButtons: true});
    const {followUps: [refusal]} = await during("storefront/gone-2", () => discord.click({...message}, `account/shop/${id}/daily`, i => i.followUps?.[0]),
        () => save([{...accounts[0], puuid: "gone-2"}], {othersCanUseAccountButtons: false}));
    assert.ok(refusal.flags & MessageFlags.Ephemeral);
    fs.rmSync(file);
});

test("account buttons select the account they were made for", async () => {
    const original = readUser();
    const [first] = original.accounts;
    const accounts = ["p1", "p2", "p3"].map(puuid => ({...first, puuid, username: puuid, alerts: []}));
    const save = (accounts, currentAccount=1) => writeFileAtomic(userFile(), JSON.stringify({...original, currentAccount, accounts}));
    save(accounts);
    const {message} = await discord.command("shop");
    const button = flatten(message.components).find(c => c.label === "p2").custom_id;
    assert.doesNotMatch(button, /p2/); // others could look up the hidden name of an account with its puuid

    save(accounts.slice(1), 2);
    await discord.click({...message}, button);
    assert.equal(readUser().accounts[readUser().currentAccount - 1].puuid, "p2");

    save(accounts.slice(2));
    const {message: refusal} = await discord.click({...message}, button, i => i.message);
    assert.ok(refusal.flags & MessageFlags.Ephemeral);

    // from messages sent by older versions
    save(accounts);
    await discord.click({...message}, `account/shop/${ids.user}/3`);
    assert.equal(readUser().currentAccount, 3);
    writeFileAtomic(userFile(), JSON.stringify(original));
});

test("/forget deletes the selected account and then all remaining accounts", async () => {
    const {message: one} = await discord.command("forget", account("2"));
    assert.ok(one.flags & MessageFlags.Ephemeral);
    assert.equal(readUser().accounts.length, 2); // it asks first
    await discord.click(one, buttonId(one, "forget-account/"), i => i.message);
    assert.equal(one.components.length, 0);
    assert.deepEqual(readUser().accounts.map(a => a.puuid), ["puuid"]);
    const {message} = await discord.command("forget");
    assert.ok(message.flags & MessageFlags.Ephemeral);
    assert.ok(fs.existsSync(userFile())); // it asks first

    // an account that was added later wasn't part of what they accepted to delete
    const json = readUser();
    writeFileAtomic(userFile(), JSON.stringify({...json, accounts: [...json.accounts, {...json.accounts[0], puuid: "later"}]}));
    const oldButton = buttonId(message, "forget/");
    await discord.click(message, oldButton, i => i.message);
    assert.equal(readUser().accounts.length, 2);
    assert.notEqual(buttonId(message, "forget/"), oldButton);

    await discord.click(message, buttonId(message, "forget/"), i => i.message);
    assert.equal(fs.existsSync(userFile()), false);
    assert.equal(message.components.length, 0);
    writeFileAtomic(userFile(), JSON.stringify(json));
});

test("/forget wins over a sign-in and a shop that were still loading", async () => {
    const forget = async (...options) => {
        const {message} = await discord.command("forget", ...options);
        await discord.click(message, buttonId(message, "forget"), i => i.message);
    };
    const {message: login} = await during("auth.riotgames.com/userinfo", () => discord.submit("cookies", "cookies", cookie("good")), () => forget());
    assert.match(login.embeds[0].description, /Se borró todo/);
    assert.equal(fs.existsSync(userFile()), false);

    // the same if they still have another account
    await discord.submit("cookies", "cookies", cookie("good"));
    const json = readUser(), other = {...json.accounts[0], puuid: "other", username: "Other#1"};
    writeFileAtomic(userFile(), JSON.stringify({...json, accounts: [...json.accounts, other]}));
    const {message: relogin} = await during("auth.riotgames.com/userinfo", () => discord.submit("cookies", "cookies", cookie("good")), () => forget(account("1")));
    assert.match(relogin.embeds[0].description, /\/accounts/);
    assert.deepEqual(readUser().accounts.map(a => a.puuid), ["other"]);

    fs.rmSync(userFile());
    await discord.submit("cookies", "cookies", cookie("good"));
    const {message: balance} = await during("wallet", () => discord.command("balance"), () => forget());
    assert.match(balance.embeds[0].description, /Aún no has iniciado sesión/);

    await discord.submit("cookies", "cookies", cookie("good"));
    const shopFile = path.join(folder, "data", "shopCache", "puuid.json");
    fs.rmSync(shopFile, {force: true});
    const {message: shop} = await during("storefront", () => discord.command("shop"), () => forget());
    assert.match(textOf(shop), /Aún no has iniciado sesión/);
    assert.equal(fs.existsSync(shopFile), false);
    assert.equal(fs.existsSync(userFile()), false);
});

test("someone who spams commands is told to slow down, then ignored", async () => {
    await stopBot(); // the counts are kept in memory
    await startBot({});
    await discord.submit("cookies", "cookies", "ssid=" + cookie("good"));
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
    assert.match(await discord.say(mention + "!config read"), /I sent you the config in a DM/);
    const config = discord.dms.map(message => message.content).join("");
    assert.match(config, /"HDevToken": "\[redacted\]"/);
    assert.match(await discord.say(mention + "!config HDevToken typed-secret"), /SKINPEEK_HENRIKDEV_KEY/);
    assert.match(await discord.say(mention + "!config HDevTokenAlert false"), /Set the config value `HDevTokenAlert` to `false`/);
    for(const [command, answer] of [
        ["refreshSkins", /Write the new value/], ["refreshSkins every day", /not a valid schedule/], ["alertsPerPage many", /has to be a number/],
        ["maintenanceMode", /Write the new value/], ["maintenanceMode maybe", /`true` or `false`/], ["maintenanceMod true", /no setting with that name/]
    ]) assert.match(await discord.say(`${mention}!config ${command}`), answer);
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
