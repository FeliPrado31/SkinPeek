import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";

const script = fileURLToPath(new URL("../scripts/backup.js", import.meta.url));

test("the backup has everything, and its contents aren't shown", (t) => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "backup-"));
    t.after(() => fs.rmSync(cwd, {recursive: true, force: true}));
    const run = () => spawnSync(process.execPath, [script], {cwd, encoding: "utf8"});

    assert.equal(run().status, 1, "nothing to copy");

    fs.mkdirSync(path.join(cwd, "data/users"), {recursive: true});
    fs.writeFileSync(path.join(cwd, "data/users/1.json"), "secret-cookie");
    fs.writeFileSync(path.join(cwd, "config.json"), "secret-token");
    const {status, stdout, stderr} = run();
    assert.equal(status, 0, stderr);
    assert.match(stdout, /data\/users: 1 files/);
    assert.doesNotMatch(stdout + stderr, /secret|1\.json/);

    const backup = path.join(cwd, stdout.match(/data\/backup-[\dT-]+/)[0]);
    assert.equal(fs.readFileSync(path.join(backup, "data/users/1.json"), "utf8"), "secret-cookie");
    assert.equal(fs.readFileSync(path.join(backup, "config.json"), "utf8"), "secret-token");
});
