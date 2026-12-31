import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {randomBytes} from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// needs an empty Postgres database, e.g. TEST_DATABASE_URL=postgres://postgres:test@localhost/postgres
const url = process.env.TEST_DATABASE_URL;
const secret = "ssid=super-secret-cookie";
const id = "123456789012345678";

const from = (file) => new URL(`../${file}`, import.meta.url).href;

const run = (code, key, options = {env: {...process.env, DATABASE_URL: url, SKINPEEK_ENCRYPTION_KEY: key}}) => {
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", `
        import "${from("discord/bot.js")}"; // must be imported first, like in SkinPeek.js, because of circular imports
        import {initUserStore, flushUserStore, listUsersInStore} from "${from("misc/userStore.js")}";
        import {addUser, deleteWholeUser, readUserJson} from "${from("valorant/accountSwitcher.js")}";
        import {deleteUserAuth, getUser, User} from "${from("valorant/auth.js")}";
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
        deleteUserAuth(getUser(id));`, key);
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

test("TLS is only skipped when the address says so", {skip: !url && "TEST_DATABASE_URL is not set"}, () => {
    const key = randomBytes(32).toString("base64");
    const connect = (address) => run("", key, {env: {...process.env, DATABASE_URL: address, SKINPEEK_ENCRYPTION_KEY: key}});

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
        if(await flushUserStore(8000)) throw new Error("the first user can't have been saved");
        process.exit(0);`, key);
    assert.equal(result.status, 0, result.output);
    assert.equal((await db.query("SELECT * FROM skinpeek_users")).rows.length, 1);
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
