import {createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes} from "crypto";
import fs from "fs";
import {ensureUsersFolder, wait} from "./util.js";

/* Where the users' JSON is stored.
 *
 * By default, each user is a plain text file in data/users.
 * If DATABASE_URL is set, they are kept in a Postgres table instead. Everything in that table is encrypted with SKINPEEK_ENCRYPTION_KEY, which is never stored in the database.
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
    const url = new URL(process.env.DATABASE_URL);
    const isLocal = ["localhost", "127.0.0.1"].includes(url.hostname);
    const noTls = url.searchParams.get("sslmode") === "disable"; // only for a database on the same server
    url.searchParams.delete("sslmode"); // it would override the ssl option below

    return {
        connectionString: url.toString(),
        // always check the server's certificate. some providers, like supabase, sign it with their own CA
        ssl: noTls || isLocal && !process.env.DATABASE_CA_CERT ? false : {ca: process.env.DATABASE_CA_CERT?.replaceAll("\\n", "\n")}
    };
}

export const initUserStore = async () => {
    if(!process.env.DATABASE_URL) return;
    if(!process.env.SKINPEEK_ENCRYPTION_KEY) throw new Error("DATABASE_URL is set, but SKINPEEK_ENCRYPTION_KEY is missing!");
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

    // supabase pauses free projects that don't get a few queries every day
    setInterval(() => pool.query("SELECT count(*) FROM skinpeek_users").catch(() => {}), KEEPALIVE_INTERVAL).unref();

    console.log(`Loaded ${users.size} users from the database!`);
}

const writePending = async () => {
    while(pending.size) {
        const [id, json] = pending.entries().next().value;
        try {
            if(json === null) await pool.query("DELETE FROM skinpeek_users WHERE id_hash = $1", [hashId(id)]);
            else await pool.query("INSERT INTO skinpeek_users (id_hash, data) VALUES ($1, $2) ON CONFLICT (id_hash) DO UPDATE SET data = EXCLUDED.data, updated_at = now()", [hashId(id), encrypt(id, json)]);

            if(pending.get(id) === json) pending.delete(id); // otherwise it changed in the meantime, so write it again
        } catch(e) {
            console.error("Could not save a user to the database, trying again soon:", e.message);

            // move it to the end of the queue, so that it doesn't hold up everyone else
            const latest = pending.get(id);
            pending.delete(id);
            pending.set(id, latest);
            await wait(RETRY_DELAY);
        }
    }
}

const queueWrite = (id, json) => {
    pending.set(id, json);
    if(!writing) writing = writePending().finally(() => writing = null);
}

// call before exiting. returns whether everything was saved
export const flushUserStore = async (timeout=20_000) => {
    if(writing) await Promise.race([writing, wait(timeout)]);
    return pending.size === 0;
}

export const readUserFromStore = (id) => {
    const json = pool ? users.get(String(id)) : fs.readFileSync("data/users/" + id + ".json", "utf-8");
    return json ? JSON.parse(json) : null;
}

export const writeUserToStore = (id, user) => {
    if(pool) {
        const json = JSON.stringify(user);
        if(users.get(String(id)) === json) return;

        users.set(String(id), json);
        queueWrite(String(id), json);
    } else {
        ensureUsersFolder();
        fs.writeFileSync("data/users/" + id + ".json", JSON.stringify(user, null, 2));
    }
}

export const deleteUserFromStore = (id) => {
    if(pool) {
        if(users.delete(String(id))) queueWrite(String(id), null);
    } else fs.unlinkSync("data/users/" + id + ".json");
}

export const listUsersInStore = () => {
    if(pool) return [...users.keys()];

    ensureUsersFolder();
    return fs.readdirSync("data/users").filter(filename => userFilenameRegex.test(filename)).map(filename => filename.replace(".json", ""));
}
