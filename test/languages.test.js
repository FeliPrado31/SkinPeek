import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import {client} from "../discord/bot.js"; // first, because of the circular imports
import config from "../misc/config.js";
import {l, s} from "../misc/languages.js";
import {humanifyValue} from "../misc/settings.js";

const read = (language) => JSON.parse(fs.readFileSync(`languages/${language}.json`, "utf-8"));
const texts = (language) => Object.entries(read(language)).flatMap(([category, strings]) => typeof strings === "object"
    ? Object.entries(strings).map(([name, text]) => [`${category}.${name}`, text]) : []);
const placeholders = (text) => [...new Set(text.match(/\{\w+\}/g))].sort();
const english = Object.fromEntries(texts("en-GB"));

for(const file of fs.readdirSync("languages")) test(`${file} has no unknown texts or values`, () => {
    for(const [name, text] of texts(file.replace(".json", ""))) {
        if(name.startsWith("commands.")) continue;
        assert.ok(name in english, name);
        for(const placeholder of placeholders(text)) assert.ok(placeholders(english[name]).includes(placeholder), `${name}: ${placeholder}`);
    }
});

test("everything is in Spanish", () => {
    const spanish = Object.fromEntries(texts("es-ES"));
    for(const name in english) {
        assert.ok(spanish[name], name);
        assert.deepEqual(placeholders(spanish[name]), placeholders(english[name]), name);
    }
});

test("the texts fit in Discord", () => {
    for(const language of ["en-GB", "es-ES"]) {
        const {info, modal, settings, commands} = read(language);
        const limits = [[modal.PAGE_TITLE, 45], [modal.COOKIES_TITLE, 45], [modal.COOKIES_INPUT_LABEL, 45], [modal.COOKIES_INPUT_DESCRIPTION, 100], [modal.PAGE_INPUT_PLACEHOLDER, 100],
            ...Object.entries(info).filter(([name]) => name.includes("BUTTON")).map(([, text]) => [text, 80]),
            ...Object.values(settings).map(text => [text, 100]), ...Object.values(commands).map(text => [text, 100])];
        for(const [text, limit] of limits) assert.ok(text.length <= limit, `${text.length} characters: ${text}`);
    }
});

test("Latin American Spanish is not shown in English", t => {
    config.localiseText = config.localiseSkinNames = true;
    t.after(() => { delete config.localiseText; delete config.localiseSkinNames; });
    assert.equal(s("es-419").error.NO_ALERTS, s("es-ES").error.NO_ALERTS);
    assert.notEqual(s("es-419").error.NO_ALERTS, s("en-GB").error.NO_ALERTS);
    assert.equal(l({"en-US": "a", "es-ES": "b", "es-MX": "c"}, "es-419"), "c");
    assert.notEqual(s("pl").error.NOT_REGISTERED, s("en-GB").error.NOT_REGISTERED);
    assert.equal(humanifyValue("es-419", "locale"), "🌎 Español (Latinoamérica)");
    assert.equal(client.isReady(), false);
});

test("English is the default", t => {
    config.localiseText = true;
    t.after(() => delete config.localiseText);
    for(const language of [undefined, "en-US", "en-GB", "it", "ru", "ko", "sv-SE", "Automatic"]) assert.equal(s(language).error.NO_ALERTS, read("en-GB").error.NO_ALERTS, language);
});

test("names with dollar signs are shown as they are", () => assert.equal("{u}!".f({u: "a$&b"}), "a$&b!"));
