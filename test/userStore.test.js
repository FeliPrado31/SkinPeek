import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {randomBytes} from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// needs an empty Postgres database, e.g. TEST_DATABASE_URL=postgres://postgres:test@localhost/skinpeek_test
const url = process.env.TEST_DATABASE_URL;
// these tests delete the table with the users
if(url && !/test/i.test(new URL(url).pathname)) throw new Error("The name of the database in TEST_DATABASE_URL must contain \"test\"!");
const secret = "ssid=super-secret-cookie";
const id = "123456789012345678";

const from = (file) => new URL(`../${file}`, import.meta.url).href;

const run = (code, key, options = {env: {...process.env, SKINPEEK_DATABASE_URL: url, SKINPEEK_ENCRYPTION_KEY: key}}) => {
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", `
        import "${from("discord/bot.js")}"; // must be imported first, like in SkinPeek.js, because of circular imports
        import {initUserStore, flushUserStore, listUsersInStore} from "${from("misc/userStore.js")}";
        import {addUser, deleteWholeUser, readUserJson, updateAccount} from "${from("valorant/accountSwitcher.js")}";
        import {getUser, User} from "${from("valorant/auth.js")}";
        const id = "${id}";
        try {
            await initUserStore();
            ${code}
            if(!await flushUserStore()) throw new Error("not saved");
            process.exit(0);
        } catch(e) {
            console.error(e.message);
            process.exit(1);
        }
    `], {...options, encoding: "utf8", timeout: 30_000});
    return {status: result.status, output: result.stdout + result.stderr};
}

test("the DATABASE_URL of another program is ignored", (t) => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "skinpeek-foreign-"));
    t.after(() => fs.rmSync(cwd, {recursive: true, force: true}));
    fs.symlinkSync(new URL("../languages", import.meta.url), path.join(cwd, "languages"), "junction");

    // nothing listens there, so using it would fail
    const env = {PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, DATABASE_URL: "postgres://other@127.0.0.1:1/other", DATABASE_CA_CERT: "other"};
    for(const key of ["", randomBytes(32).toString("base64")]) {
        const result = run(`addUser(new User({id, puuid: "p1", username: "one"}));`, key, {cwd, env: {...env, SKINPEEK_ENCRYPTION_KEY: key}});
        assert.equal(result.status, 0, result.output);
        assert.ok(fs.existsSync(path.join(cwd, "data", "users", `${id}.json`)));
        fs.rmSync(path.join(cwd, "data"), {recursive: true});
    }
});

test("a wrong database address is explained, without showing it", () => {
    for(const password of ["hunter#2", "hunter/2", "hunter%2"]) {
        const {status, output} = run("", randomBytes(32).toString("base64"), {env: {...process.env, SKINPEEK_DATABASE_URL: `postgres://bot:${password}@127.0.0.1:1/db`, SKINPEEK_ENCRYPTION_KEY: randomBytes(32).toString("base64")}});
        assert.equal(status, 1);
        assert.match(output, /must be URL-encoded/);
        assert.doesNotMatch(output, /hunter/);
    }
});

test("users are kept encrypted in the database", {skip: !url && "TEST_DATABASE_URL is not set"}, async (t) => {
    const {default: pg} = await import("pg");
    const db = new pg.Client({connectionString: url});
    await db.connect();
    t.after(() => db.end());
    await db.query("DROP TABLE IF EXISTS skinpeek_users");

    const key = randomBytes(32).toString("base64");

    let result = run(`addUser(new User({id, puuid: "p1", auth: {cookies: "${secret}"}, alerts: [{uuid: "a", channel_id: "1"}], username: "smurf#1"}));`, key);
    assert.equal(result.status, 0, result.output);

    const {rows} = await db.query("SELECT id_hash, data FROM skinpeek_users");
    assert.equal(rows.length, 1);
    const raw = rows[0].id_hash + rows[0].data.toString("latin1");
    for(const text of [id, secret, "smurf", "p1", "cookies"]) assert.ok(!raw.includes(text), `${text} is in plain text`);

    // after a restart the user is still there, and an expired session keeps the alerts
    result = run(`
        if(listUsersInStore().join() !== id || getUser(id).auth.cookies !== "${secret}") throw new Error("user was not loaded");
        updateAccount(id, "p1", account => account.auth = null);`, key);
    assert.equal(result.status, 0, result.output);
    result = run(`const user = getUser(id); if(user.auth !== null || user.alerts.length !== 1) throw new Error("wrong user");`, key);
    assert.equal(result.status, 0, result.output);

    result = run("", randomBytes(32).toString("base64"));
    assert.equal(result.status, 1);
    assert.match(result.output, /Could not decrypt/);

    result = run("", "");
    assert.equal(result.status, 1);
    assert.match(result.output, /SKINPEEK_ENCRYPTION_KEY is missing/);

    // a row moved to another user must be rejected
    await db.query("UPDATE skinpeek_users SET id_hash = 'other'");
    assert.equal(run("", key).status, 1);
    await db.query("UPDATE skinpeek_users SET id_hash = $1", [rows[0].id_hash]);

    result = run("deleteWholeUser(id);", key);
    assert.equal(result.status, 0, result.output);
    assert.equal((await db.query("SELECT * FROM skinpeek_users")).rows.length, 0);
});

test("the users in data/users are moved to an empty database, once", {skip: !url && "TEST_DATABASE_URL is not set"}, async (t) => {
    const {default: pg} = await import("pg");
    const db = new pg.Client({connectionString: url});
    await db.connect();
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "skinpeek-import-"));
    t.after(async () => {
        await db.query("DROP TABLE IF EXISTS skinpeek_users");
        await db.end();
        fs.rmSync(cwd, {recursive: true, force: true});
    });
    await db.query("DROP TABLE IF EXISTS skinpeek_users");
    fs.symlinkSync(new URL("../languages", import.meta.url), path.join(cwd, "languages"), "junction");

    const env = {PATH: process.env.PATH, SystemRoot: process.env.SystemRoot};
    const options = {cwd, env: {...env, SKINPEEK_DATABASE_URL: url, SKINPEEK_ENCRYPTION_KEY: randomBytes(32).toString("base64")}};
    const addFile = `addUser(new User({id, puuid: "p1", username: "one", alerts: [{uuid: "a", channel_id: "1"}]}));`;
    assert.equal(run(addFile, undefined, {cwd, env}).status, 0);

    let result = run(`if(getUser(id).alerts.length !== 1) throw new Error("not imported");`, undefined, options);
    assert.equal(result.status, 0, result.output);
    const folders = fs.readdirSync(path.join(cwd, "data"));
    assert.equal(folders.length, 1);
    assert.match(folders[0], /^users\.imported-/);

    // it is really in the database, and once deleted it doesn't come back
    result = run(`if(getUser(id).username !== "one") throw new Error("not saved"); deleteWholeUser(id);`, undefined, options);
    assert.equal(result.status, 0, result.output);
    result = run(`if(listUsersInStore().length) throw new Error("it came back");`, undefined, options);
    assert.equal(result.status, 0, result.output);

    // files are ignored if the database is already in use
    assert.equal(run(`addUser(new User({id: "5", puuid: "p5", username: "five"}));`, undefined, options).status, 0);
    assert.equal(run(addFile, undefined, {cwd, env}).status, 0);
    result = run(`if(listUsersInStore().join() !== "5") throw new Error("wrong users");`, undefined, options);
    assert.equal(result.status, 0, result.output);
    assert.match(result.output, /not imported/);

    // not even later, when the database is empty again
    assert.equal(run(`deleteWholeUser("5");`, undefined, options).status, 0);
    result = run(`if(listUsersInStore().length) throw new Error("it was imported");`, undefined, options);
    assert.equal(result.status, 0, result.output);
});

test("TLS is only skipped when the address says so", {skip: !url && "TEST_DATABASE_URL is not set"}, () => {
    const key = randomBytes(32).toString("base64");
    const connect = (address) => run("", key, {env: {...process.env, SKINPEEK_DATABASE_URL: address, SKINPEEK_ENCRYPTION_KEY: key}});

    // not localhost, so TLS is required, but this database doesn't have it
    const remote = new URL(url);
    remote.hostname = "127.0.0.2";
    assert.match(connect(remote.href).output, /does not support SSL/);
});

test("a user that can't be saved doesn't stop the others", {skip: !url && "TEST_DATABASE_URL is not set"}, async (t) => {
    const {default: pg} = await import("pg");
    const db = new pg.Client({connectionString: url});
    await db.connect();
    t.after(async () => {
        await db.query("DROP TABLE skinpeek_users");
        await db.end();
    });
    await db.query("DROP TABLE IF EXISTS skinpeek_users");

    const key = randomBytes(32).toString("base64");
    assert.equal(run("", key).status, 0); // creates the table
    await db.query("ALTER TABLE skinpeek_users ADD CHECK (length(data) < 5000)");

    const result = run(`
        addUser(new User({id: "1", puuid: "p1", username: "x".repeat(5000)}));
        addUser(new User({id, puuid: "p2", username: "small"}));
        const {isUserSaved} = await import("${from("misc/userStore.js")}");
        if(await isUserSaved("1", 7500) || !await isUserSaved(id, 0)) throw new Error("wrong isUserSaved");
        if(await flushUserStore(500)) throw new Error("the first user can't have been saved");
        process.exit(0);`, key);
    assert.equal(result.status, 0, result.output);
    assert.equal((await db.query("SELECT * FROM skinpeek_users")).rows.length, 1);
});

test("a deletion that the database rejects is tried again, and late changes are saved", {skip: !url && "TEST_DATABASE_URL is not set"}, async (t) => {
    const {default: pg} = await import("pg");
    const db = new pg.Client({connectionString: url});
    await db.connect();
    t.after(async () => {
        await db.query("DROP TABLE skinpeek_users");
        await db.query("DROP FUNCTION IF EXISTS refuse");
        await db.end();
    });
    await db.query("DROP TABLE IF EXISTS skinpeek_users");

    const key = randomBytes(32).toString("base64");
    assert.equal(run(`addUser(new User({id, puuid: "p1", username: "one"}));`, key).status, 0);
    await db.query("CREATE OR REPLACE FUNCTION refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'no' USING ERRCODE = '23000'; END $$");
    await db.query("CREATE TRIGGER refuse BEFORE DELETE ON skinpeek_users FOR EACH ROW EXECUTE FUNCTION refuse()");

    const result = run(`
        const {isUserSaved} = await import("${from("misc/userStore.js")}");
        const {default: pg} = await import("pg");
        deleteWholeUser(id);
        if(await isUserSaved(id, 1000)) throw new Error("it can't have been deleted yet");
        const db = new pg.Client({connectionString: process.env.SKINPEEK_DATABASE_URL});
        await db.connect();
        await db.query("DROP TRIGGER refuse ON skinpeek_users");
        await db.end();
        if(!await isUserSaved(id, 10_000)) throw new Error("it wasn't tried again");
        addUser(new User({id: "2", puuid: "p2", username: "two"}));`, key);
    assert.equal(result.status, 0, result.output);
    assert.equal((await db.query("SELECT * FROM skinpeek_users")).rows.length, 1);
});

test("users.json is kept until all of its users are saved in the database", {skip: !url && "TEST_DATABASE_URL is not set"}, async (t) => {
    const {default: pg} = await import("pg");
    const db = new pg.Client({connectionString: url});
    await db.connect();
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "skinpeek-transfer-"));
    t.after(async () => {
        fs.rmSync(cwd, {recursive: true, force: true});
        await db.query("DROP TABLE skinpeek_users");
        await db.end();
    });
    await db.query("DROP TABLE IF EXISTS skinpeek_users");
    fs.symlinkSync(new URL("../languages", import.meta.url), path.join(cwd, "languages"), "junction");

    const key = randomBytes(32).toString("base64");
    const options = {cwd, env: {...process.env, SKINPEEK_DATABASE_URL: url, SKINPEEK_ENCRYPTION_KEY: key}};
    assert.equal(run("", key, options).status, 0); // creates the table
    await db.query("ALTER TABLE skinpeek_users ADD CONSTRAINT small CHECK (length(data) < 5000)");

    fs.mkdirSync(path.join(cwd, "data"), {recursive: true});
    const file = path.join(cwd, "data", "users.json");
    fs.writeFileSync(file, JSON.stringify({1: {puuid: "p1", username: "x".repeat(5000)}, [id]: {puuid: "p2", username: "small"}}));
    const transfer = `
        const {transferUserDataFromOldUsersJson} = await import("${from("valorant/auth.js")}");
        await transferUserDataFromOldUsersJson();
        process.exit(0);`;
    assert.equal(run(transfer, key, options).status, 0);
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(file, "utf-8"))), ["1"]); // the other one is saved
    assert.equal(run("deleteWholeUser(id);", key, options).status, 0);

    await db.query("ALTER TABLE skinpeek_users DROP CONSTRAINT small");
    const result = run(transfer, key, options);
    assert.equal(result.status, 0, result.output);
    assert.equal(fs.existsSync(file), false);
    assert.equal((await db.query("SELECT * FROM skinpeek_users")).rows.length, 1); // who used /forget didn't come back
});

test("without a database, users are files, and deleting the last account deletes the file", (t) => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "skinpeek-users-"));
    t.after(() => fs.rmSync(cwd, {recursive: true, force: true}));
    const env = {PATH: process.env.PATH, SystemRoot: process.env.SystemRoot};
    fs.symlinkSync(new URL("../languages", import.meta.url), path.join(cwd, "languages"), "junction");

    const {status, output} = run(`
        const {deleteUser} = await import("${from("valorant/accountSwitcher.js")}");
        addUser(new User({id, puuid: "p1", username: "one"}));
        addUser(new User({id, puuid: "p2", username: "two"}));
        if(deleteUser(id, 2) !== "two" || getUser(id).username !== "one") throw new Error("wrong account");
        if(deleteUser(id, 1) !== "one" || listUsersInStore().length) throw new Error("the user is still there");`, undefined, {cwd, env});
    assert.equal(status, 0, output);
});
