import {test} from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const configModule = new URL("../misc/config.js", import.meta.url).href;

// loads the config in an empty folder with these files, and returns it with what was printed and saved
const load = (t, {files = {}, env = {}, code = ""} = {}) => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "skinpeek-config-"));
    t.after(() => fs.rmSync(folder, {recursive: true, force: true}));
    for(const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(folder, name), content);

    const {stdout, stderr} = spawnSync(process.execPath, ["--input-type=module", "-e", `
        import {loadConfig, saveConfig} from "${configModule}";
        const config = loadConfig();
        ${code}
        console.log("RESULT" + JSON.stringify(config || null));
    `], {cwd: folder, env: {PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...env}, encoding: "utf8"});

    const file = path.join(folder, "config.json");
    return {
        config: JSON.parse(stdout.split("RESULT")[1]),
        output: stdout.split("RESULT")[0] + stderr,
        saved: fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf-8")) : null
    };
}

test("a .env file is enough, and config.json isn't created", (t) => {
    const {config, output, saved} = load(t, {files: {".env": `
SKINPEEK_TOKEN=secret
SKINPEEK_OWNER_ID=992000000000000000
SKINPEEK_HENRIKDEV_KEY=HDEV-1
SKINPEEK_MAX_ACCOUNTS_PER_USER=7
SKINPEEK_TRACK_STORE_STATS=false
SKINPEEK_H_DEV_TOKEN_ALERT=false
SKINPEEK_STATUS=`}});
    assert.equal(config.token, "secret");
    assert.equal(config.ownerId, "992000000000000000"); // too big for a number
    assert.equal(config.HDevToken, "HDEV-1");
    assert.equal(config.maxAccountsPerUser, 7);
    assert.equal(config.trackStoreStats, false);
    assert.equal(config.HDevTokenAlert, false);
    assert.equal(config.status, "Up and running!");
    assert.equal(saved, null);
    assert.equal(output, "");
});

test("real environment variables win over the .env file", (t) => {
    const {config} = load(t, {files: {".env": "SKINPEEK_TOKEN=file"}, env: {SKINPEEK_TOKEN: "real"}});
    assert.equal(config.token, "real");
});

test("an old config.json still works", (t) => {
    const old = {token: "old", HDevToken: "key", alertsPerPage: 3};
    const {config, saved} = load(t, {files: {"config.json": JSON.stringify(old)}});
    assert.equal(config.token, "old");
    assert.equal(config.alertsPerPage, 3);
    assert.deepEqual(saved, old);
});

test("what moves to the environment is removed from config.json", (t) => {
    const {config, saved} = load(t, {
        files: {"config.json": JSON.stringify({token: "old", HDevToken: "old", alertsPerPage: 3}), ".env": "SKINPEEK_TOKEN=new\nSKINPEEK_HENRIKDEV_KEY=new"},
    });
    assert.deepEqual([config.token, config.HDevToken], ["new", "new"]);
    assert.deepEqual(saved, {alertsPerPage: 3});
});

test("saving from Discord never writes a secret from the environment", (t) => {
    const {saved} = load(t, {env: {SKINPEEK_TOKEN: "secret", SKINPEEK_HENRIKDEV_KEY: "secret"}, code: `config.status = "hi"; saveConfig();`});
    assert.deepEqual(saved, {status: "hi"});
});

test("mistakes are explained", (t) => {
    const missing = load(t);
    assert.equal(missing.config, null);
    assert.match(missing.output, /SKINPEEK_TOKEN/);

    const wrong = load(t, {env: {SKINPEEK_TOKEN: "a", SKINPEEK_ALERTS_PER_PAGE: "many", SKINPEEK_TRACK_STORE_STATS: "nope", SKINPEEK_TOKN: "b"}});
    assert.deepEqual([wrong.config.alertsPerPage, wrong.config.trackStoreStats], [10, true]);
    assert.match(wrong.output, /SKINPEEK_ALERTS_PER_PAGE should be a number/);
    assert.match(wrong.output, /SKINPEEK_TRACK_STORE_STATS should be true or false/);
    assert.match(wrong.output, /no setting called SKINPEEK_TOKN/);
    assert.doesNotMatch(wrong.output, /called SKINPEEK_TOKEN,/);
});
