import {createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes} from "crypto";
import fs from "fs";
import {writeFileAtomic} from "./files.js";
import {ensureUsersFolder, wait} from "./util.js";

/* Where the users' JSON is stored.
 *
 * By default, each user is a plain text file in data/users.
 * If SKINPEEK_DATABASE_URL is set, they are kept in a Postgres table instead. Everything in that table is encrypted with
 * SKINPEEK_ENCRYPTION_KEY, which is never stored in the database. A plain DATABASE_URL is ignored, because it may belong
 * to another program on the same computer.
 *
 * The rest of the bot reads users synchronously, so in database mode they are all loaded at startup, and changes are
 * written in the background. This means only one copy of the bot can use the database at a time.
 */

const RETRY_DELAY = 5000;
const QUERY_TIMEOUT = 30_000;
const KEEPALIVE_INTERVAL = 4 * 60 * 60 * 1000;
const userFilenameRegex = /^\d+\.json$/;

let pool = null;
let dataKey, idKey;

const users = new Map(); // user id -> JSON string
const pending = new Map(); // user id -> JSON string to write, or null to delete
const rejected = new Set(); // ids of the users that the database will never accept as they are
let writing = null; // promise of the current background write

const deriveKeys = (secret) => {
    const key = Buffer.from(secret, "base64");
    if(key.length !== 32) throw new Error("SKINPEEK_ENCRYPTION_KEY must be 32 random bytes, encoded in base64!");

    dataKey = Buffer.from(hkdfSync("sha256", key, "", "skinpeek user data", 32));
    idKey = Buffer.from(hkdfSync("sha256", key, "", "skinpeek user id", 32));
}

const hashId = (id) => createHmac("sha256", idKey).update(id).digest("hex");

const encrypt = (id, json) => {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", dataKey, iv);
    cipher.setAAD(Buffer.from(hashId(id))); // so that a row can't be swapped with another user's
    const encrypted = Buffer.concat([cipher.update(JSON.stringify({id, json}), "utf8"), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
}

const decrypt = (idHash, data) => {
    const decipher = createDecipheriv("aes-256-gcm", dataKey, data.subarray(0, 12), {authTagLength: 16});
    decipher.setAAD(Buffer.from(idHash));
    decipher.setAuthTag(data.subarray(12, 28));
    return JSON.parse(Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString("utf8"));
}

const databaseOptions = () => {
    let url;
    try {
        url = new URL(process.env.SKINPEEK_DATABASE_URL);
        decodeURIComponent(url.username + url.password);
    } catch(e) { // the error could show the password
        throw new Error("SKINPEEK_DATABASE_URL is not a valid address! It looks like postgres://user:password@host:5432/database, and special characters in the password must be URL-encoded, e.g. # as %23.");
    }

    const isLocal = ["localhost", "127.0.0.1"].includes(url.hostname);
    const noTls = url.searchParams.get("sslmode") === "disable"; // only for a database on the same server
    url.searchParams.delete("sslmode"); // it would override the ssl option below

    return {
        connectionString: url.toString(),
        // always check the server's certificate. some providers, like supabase, sign it with their own CA
        ssl: noTls || isLocal && !process.env.SKINPEEK_DATABASE_CA_CERT ? false : {ca: process.env.SKINPEEK_DATABASE_CA_CERT?.replaceAll("\\n", "\n")}
    };
}

export const initUserStore = async () => {
    if(!process.env.SKINPEEK_DATABASE_URL) return;
    if(!process.env.SKINPEEK_ENCRYPTION_KEY) throw new Error("SKINPEEK_DATABASE_URL is set, but SKINPEEK_ENCRYPTION_KEY is missing!");
    if(process.env.SHARDING_MANAGER) throw new Error("Sharding is not supported when using a database!");

    deriveKeys(process.env.SKINPEEK_ENCRYPTION_KEY);

    const {default: pg} = await import("pg");
    pool = new pg.Pool({...databaseOptions(), max: 2, keepAlive: true, connectionTimeoutMillis: 15_000, query_timeout: QUERY_TIMEOUT});
    pool.on("error", e => console.error("Lost an idle database connection:", e.message));

    await pool.query("CREATE TABLE IF NOT EXISTS skinpeek_users (id_hash text PRIMARY KEY, data bytea NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())");
    await pool.query("ALTER TABLE skinpeek_users ENABLE ROW LEVEL SECURITY"); // hides it from supabase's public API

    const {rows} = await pool.query("SELECT id_hash, data FROM skinpeek_users");
    for(const row of rows) {
        let user;
        try {
            user = decrypt(row.id_hash, row.data);
        } catch(e) {
            throw new Error("Could not decrypt the users in the database! Did SKINPEEK_ENCRYPTION_KEY change?");
        }
        users.set(user.id, user.json);
    }

    await importUserFiles();

    // supabase pauses free projects that don't get a few queries every day
    setInterval(() => pool.query("SELECT count(*) FROM skinpeek_users").catch(() => {}), KEEPALIVE_INTERVAL).unref();

    console.log(`Loaded ${users.size} users from the database!`);
}

const INSERT_USER = "INSERT INTO skinpeek_users (id_hash, data) VALUES ($1, $2) ON CONFLICT (id_hash) DO UPDATE SET data = EXCLUDED.data, updated_at = now()";

// the first time a database is used, move the users from data/users into it
const importUserFiles = async () => {
    const ids = listUserFiles();
    if(!ids.length) return;
    if(users.size) {
        // out of the way, so that they aren't imported in a later start, when the database may be empty because everyone used /forget
        const ignored = `data/users.ignored-${Date.now()}`;
        try {
            fs.renameSync("data/users", ignored);
        } catch(e) { // e.g. it's a folder mounted in a container
            return console.warn(`There are users in data/users, but they are ignored because the database already has users! Delete or move them, because they could be imported again if the database is ever empty. They couldn't be moved: ${e.message}`);
        }
        return console.warn(`There were users in data/users, but they were not imported because the database already has users! They were moved to ${ignored}. They are not encrypted, so delete them if you don't need them.`);
    }

    const imported = new Map();
    for(const id of ids) {
        try {
            imported.set(id, JSON.stringify(JSON.parse(fs.readFileSync(`data/users/${id}.json`, "utf-8"))));
        } catch(e) {
            // the message of a JSON error has a piece of the file, and the file has cookies
            console.error(`Could not import data/users/${id}.json: ${e.code || "it's not valid JSON"}`);
        }
    }

    // all or nothing, so that it can be tried again
    const connection = await pool.connect();
    try {
        await connection.query("BEGIN");
        for(const [id, json] of imported) await connection.query(INSERT_USER, [hashId(id), encrypt(id, json)]);
        await connection.query("COMMIT");
        connection.release();
    } catch(e) {
        connection.release(e);
        throw e;
    }
    for(const [id, json] of imported) users.set(id, json);

    const backup = `data/users.imported-${Date.now()}`;
    fs.renameSync("data/users", backup);
    console.log(`Moved ${imported.size} users from data/users to the database! The old files are in ${backup}. They are not encrypted, so delete them once everything works.`);
}

const writePending = async () => {
    while(pending.size) {
        const [id, json] = pending.entries().next().value;
        try {
            if(json === null) await pool.query("DELETE FROM skinpeek_users WHERE id_hash = $1", [hashId(id)]);
            else await pool.query(INSERT_USER, [hashId(id), encrypt(id, json)]);

            if(pending.get(id) === json) pending.delete(id); // otherwise it changed in the meantime, so write it again
        } catch(e) {
            if(json !== null && /^(22|23|54)/.test(e.code)) { // invalid data, broken constraint or too big, so trying again won't help
                console.error("The database rejected a user, so it won't be saved until it changes:", e.message);
                if(pending.get(id) === json) {
                    pending.delete(id);
                    rejected.add(id);
                }
                continue;
            }
            console.error("Could not save a user to the database, trying again soon:", e.message);

            // move it to the end of the queue, so that it doesn't hold up everyone else
            const latest = pending.get(id);
            pending.delete(id);
            pending.set(id, latest);
            await wait(RETRY_DELAY);
        }
    }
}

const startWriting = () => {
    writing = writePending().finally(() => {
        writing = null;
        if(pending.size) startWriting(); // something changed right when it was finishing
    });
}

const queueWrite = (id, json) => {
    rejected.delete(id);
    pending.set(id, json);
    if(!writing) startWriting();
}

// waits until the latest change to this user is saved. returns false if it takes too long
export const isUserSaved = async (id, timeout=5000) => {
    if(writing) await Promise.race([writing, wait(timeout)]);
    return !pending.has(String(id)) && !rejected.has(String(id));
}

// call before exiting. returns whether everything was saved
export const flushUserStore = async (timeout=20_000) => {
    const deadline = Date.now() + timeout;
    while(writing && Date.now() < deadline) await Promise.race([writing, wait(deadline - Date.now())]);
    const unsaved = pending.size + rejected.size;
    if(unsaved) console.error(`${unsaved} users could not be saved to the database!`);
    return unsaved === 0;
}

export const readUserFromStore = (id) => {
    if(pool) {
        const json = users.get(String(id));
        return json ? JSON.parse(json) : null;
    }

    const filename = "data/users/" + id + ".json";
    let json;
    try {
        json = fs.readFileSync(filename, "utf-8");
    } catch(e) {
        if(e.code === "ENOENT") return null;
        throw e; // the user exists, so don't let them be replaced with a new one
    }

    try {
        return JSON.parse(json);
    } catch(e) {
        const backup = `${filename}.corrupt-${Date.now()}`;
        fs.renameSync(filename, backup);
        console.error(`${filename} is damaged! It was moved to ${backup}, and this user will have to sign in again.`);
        return null;
    }
}

export const writeUserToStore = (id, user) => {
    if(pool) {
        const json = JSON.stringify(user);
        if(users.get(String(id)) === json && !rejected.has(String(id))) return;

        users.set(String(id), json);
        queueWrite(String(id), json);
    } else {
        ensureUsersFolder();
        writeFileAtomic("data/users/" + id + ".json", JSON.stringify(user, null, 2));
    }
}

// users.json files are from very old versions, and have every user in one file
const deleteFromOldUsersJson = (filename, id) => {
    let usersJson;
    try {
        usersJson = JSON.parse(fs.readFileSync(filename, "utf-8"));
    } catch(e) {
        return console.error(`Could not read ${filename} to delete a user from it!`, e.code || "It's not valid JSON");
    }
    if(!(id in usersJson)) return;
    delete usersJson[id];
    writeFileAtomic(filename, JSON.stringify(usersJson));
}

export const deleteUserFromStore = (id) => {
    if(pool && users.delete(String(id))) queueWrite(String(id), null);

    // old, damaged and temporary copies have cookies too, and some could be imported later, so delete them even with a database
    if(!fs.existsSync("data")) return;
    for(const entry of fs.readdirSync("data", {withFileTypes: true})) {
        const filename = "data/" + entry.name;
        if(/^users(\.(imported|ignored)-\d+)?$/.test(entry.name) && entry.isDirectory()) {
            for(const name of fs.readdirSync(filename)) {
                if(name.startsWith(`${id}.json`)) fs.rmSync(`${filename}/${name}`, {force: true});
            }
        } else if(/^users\.json(\.old(-\d+)?)?$/.test(entry.name)) deleteFromOldUsersJson(filename, id);
    }
}

export const listUsersInStore = () => pool ? [...users.keys()] : listUserFiles();

const listUserFiles = () => {
    ensureUsersFolder();
    return fs.readdirSync("data/users").filter(filename => userFilenameRegex.test(filename)).map(filename => filename.replace(".json", ""));
}
