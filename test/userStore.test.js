import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {randomBytes} from "node:crypto";

// needs an empty Postgres database, e.g. TEST_DATABASE_URL=postgres://postgres:test@localhost/postgres
const url = process.env.TEST_DATABASE_URL;
const secret = "ssid=super-secret-cookie";
const id = "123456789012345678";

const run = (code, key) => {
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", `
        import "./discord/bot.js"; // must be imported first, like in SkinPeek.js, because of circular imports
        import {initUserStore, flushUserStore, listUsersInStore} from "./misc/userStore.js";
        import {addUser, deleteWholeUser, readUserJson} from "./valorant/accountSwitcher.js";
        import {deleteUserAuth, getUser, User} from "./valorant/auth.js";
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
    `], {env: {...process.env, DATABASE_URL: url, SKINPEEK_ENCRYPTION_KEY: key}, encoding: "utf8", timeout: 30_000});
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
