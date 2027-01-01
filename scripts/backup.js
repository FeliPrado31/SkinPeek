import fs from "node:fs";
import path from "node:path";

// Copies what the bot saves to data/backup-<date>, without showing what is in it. To use before changing its version.
//
// Usage, from the bot's folder, which holds data/, with the bot stopped:
//   node scripts/backup.js
//
// The copy has the accounts, unencrypted, so treat it like the originals. It doesn't include .env or a database.

const toCopy = ["data/users", "data/shopCache", "data/shopHistory", "data/skins.json", "data/stats.json", "config.json", "data/config.json", "data/users.json", "data/alerts.json"]; // the last ones are from Docker or old versions

const found = toCopy.filter(name => fs.existsSync(name));
if(!found.some(name => name.startsWith("data/"))) {
    console.error("There is nothing to copy here. Run it from the bot's folder.");
    process.exit(1);
}

const backup = `data/backup-${new Date().toISOString().slice(0, 19).replaceAll(":", "-")}`;
try {
    fs.mkdirSync(backup, {mode: 0o700}); // fails if it exists, so a backup is never overwritten
    for(const name of found) fs.cpSync(name, path.join(backup, name), {recursive: true, errorOnExist: true, force: false});
} catch(e) {
    console.error(`The backup is not complete, don't rely on it! ${e.code}`);
    process.exit(1);
}

console.log(`Copied to ${backup}:`);
for(const name of toCopy) {
    const copy = path.join(backup, name);
    if(!found.includes(name)) console.log(`- ${name}: doesn't exist, skipped`);
    else if(fs.statSync(copy).isDirectory()) console.log(`- ${name}: ${fs.readdirSync(copy).length} files`);
    else console.log(`- ${name}`);
}
console.log(`There are ${fs.readdirSync("data").filter(name => name.startsWith("backup")).length} backups in data. They hold accounts, so the owner should delete the old ones.`);
