import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import "../discord/bot.js"; // first, because of the circular imports
import config from "../misc/config.js";
import {discLanguageNames, discordLanguages, l, s, sameLanguage} from "../misc/languages.js";
import {humanifyValue} from "../misc/settings.js";

const read = (language) => JSON.parse(fs.readFileSync(`languages/${language}.json`, "utf-8"));
const texts = (language) => Object.fromEntries(Object.entries(read(language)).flatMap(([category, strings]) => typeof strings === "object"
    ? Object.entries(strings).map(([name, text]) => [`${category}.${name}`, text]) : []));
const found = (text, pattern) => (text.match(pattern) || []).sort();
const english = texts("en-GB");
const files = fs.readdirSync("languages").map(file => file.replace(".json", ""));

const limitOf = (name) => {
    if(/^commands\.View /.test(name)) return 32;
    if(/^(commands|settings)\.|_PLACEHOLDER$|DESCRIPTION$/.test(name) && !/^info\.|settings\.VIEW/.test(name)) return 100;
    if(/^modal\./.test(name)) return 45;
    if(/BUTTON/.test(name)) return 80;
    return Infinity;
}

for(const language of files) test(`${language} has the same texts as English`, () => {
    const translated = texts(language);
    assert.deepEqual(Object.keys(translated).sort(), Object.keys(english).sort());
    for(const [name, text] of Object.entries(translated)) {
        assert.ok(text.trim(), name);
        for(const [what, pattern] of Object.entries({
            values: /\{\w+\}/g, commands: /<?\/[a-z]+(?: set)?(?=[`:])/g, times: /<t:[^>]+>/g, emojis: /:[a-z_]{3,}:/g, code: /`ssid`|`account`/g, bold: /\*\*/g, lines: /\n/g
        })) assert.deepEqual(found(text, pattern), found(english[name], pattern), `${name}: ${what}`);
        assert.ok(text.length <= limitOf(name), `${name} has ${text.length} characters`);
    }
});

test("every language in Discord with a file is used in the commands", t => {
    config.localiseText = true;
    t.after(() => delete config.localiseText);
    assert.deepEqual([...new Set(discordLanguages.map(sameLanguage))].sort(), files.filter(file => !["en-GB", "ar-AE", "tl-PH"].includes(file)).sort());
    for(const language of discordLanguages) assert.notEqual(s(language).error.NO_ALERTS, english["error.NO_ALERTS"], language);
});

test("every language in /settings has its own texts", t => {
    config.localiseText = true;
    t.after(() => delete config.localiseText);
    for(const language of Object.keys(discLanguageNames).filter(language => !language.startsWith("en-"))) {
        assert.ok(files.includes(language), language);
        assert.notEqual(s(language).error.NO_ALERTS, english["error.NO_ALERTS"], language);
    }
});

test("there is one Spanish, also for those who had chosen another one", t => {
    config.localiseText = config.localiseSkinNames = true;
    t.after(() => { delete config.localiseText; delete config.localiseSkinNames; });
    for(const language of ["es-419", "es-ES", "es-MX"]) {
        assert.equal(s(language).error.NO_ALERTS, read("es-419").error.NO_ALERTS);
        assert.equal(l({"en-US": "a", "es-ES": "b", "es-MX": "c"}, language), "c");
        assert.equal(humanifyValue(language, "locale"), "🌎 Español");
    }
});

test("English is the default", t => {
    config.localiseText = true;
    t.after(() => delete config.localiseText);
    for(const language of [undefined, "en-US", "en-GB", "sv-SE", "hi"]) assert.equal(s(language).error.NO_ALERTS, english["error.NO_ALERTS"], language);
});

test("names with dollar signs are shown as they are", () => assert.equal("{u}!".f({u: "a$&b"}), "a$&b!"));

test("commands in Arabic have the / on the left", t => {
    config.localiseText = true;
    t.after(() => delete config.localiseText);
    const arabic = s("ar-AE");
    for(const [name, text] of Object.entries(texts("ar-AE"))) {
        const [category, key] = name.split(/\.(.*)/s);
        const shown = arabic[category][key];
        assert.equal(shown.replaceAll("\u200e", ""), text, name);
        for(const index of [...text.matchAll(/`\/|<\//g)].keys()) assert.match([...shown.matchAll(/(`\u200e\/|\u200e<\/)/g)][index]?.[0] || "", /\//, name);
    }
    assert.match(arabic.error.NOT_REGISTERED, /`\u200e\/[a-z ]+\u200e`/);
});
