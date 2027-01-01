import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";

const hook = fileURLToPath(new URL("../.claude/hooks/check-publish.js", import.meta.url));

// built here so that this file doesn't look like it has secrets
const fakeToken = ["M" + "a".repeat(25), "b".repeat(6), "c".repeat(38)].join(".");
const sessionLink = "https://claude.ai/" + "code/session_0123456789";
const envPassword = "correct horse battery";

const newRepo = (t) => {
    const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "check-publish-")));
    t.after(() => fs.rmSync(folder, {recursive: true, force: true}));

    const repo = path.join(folder, "repo");
    const git = (...args) => {
        const result = spawnSync("git", ["-c", "user.name=a", "-c", "user.email=a@example.com", ...args], {cwd: repo, encoding: "utf8"});
        assert.equal(result.status, 0, result.stderr);
    }
    const write = (name, text) => fs.writeFileSync(path.join(repo, name), text);
    const run = (command, cwd = repo) => {
        const {status, stderr} = spawnSync(process.execPath, [hook], {input: JSON.stringify({tool_name: "Bash", tool_input: {command}, cwd}), encoding: "utf8"});
        return {blocked: status === 2, status, stderr};
    }

    fs.mkdirSync(repo);
    git("init", "-q");
    write(".gitignore", ".env\nconfig.json\n");
    write("file.js", "1\n");
    git("add", ".");
    git("commit", "-qm", "First");
    git("update-ref", "refs/remotes/origin/master", "HEAD");
    return {folder, repo, git, write, run};
}

test("normal work isn't blocked", (t) => {
    const {write, run} = newRepo(t);
    write(".env", `SKINPEEK_TOKEN=${fakeToken}\n`);
    write("file.js", "2\n");
    for(const command of ["ls", "git status", "git commit -am 'Change the shop'", "git push", "gh api repos/a/b/pulls", `echo ${fakeToken}`])
        assert.deepEqual(run(command), {blocked: false, status: 0, stderr: ""}, command);
});

test("a secret in a change, a new file, the command or a file for gh is blocked, and never printed", (t) => {
    const {folder, git, write, run} = newRepo(t);

    write("new.js", `const token = "${fakeToken}"`);
    for(const command of ["git add -A && git commit -m 'Add a file'", "cd repo; git commit -m a", "git -C repo commit -m a"]) {
        const {blocked, stderr} = run(command, command.startsWith("git add") ? undefined : folder);
        assert.ok(blocked, command);
        assert.match(stderr, /a Discord bot token in new\.js/);
        assert.ok(!stderr.includes(fakeToken));
    }

    git("add", "new.js");
    write("new.js", "");
    assert.match(run("git commit -m a").stderr, /in the staged changes/);

    git("rm", "-qf", "new.js");
    assert.ok(run(`gh api repos/a/b/issues -f body='${fakeToken}'`).blocked);
    fs.writeFileSync(path.join(folder, "body.json"), JSON.stringify({body: fakeToken}));
    assert.ok(run("gh api repos/a/b/issues --input ../body.json").blocked);
    assert.ok(run("gh api repos/a/b/issues -F body=@../body.json").blocked);
});

test("the values in .env are found even if they don't look like a secret", (t) => {
    const {folder, git, write, run} = newRepo(t);
    write(".env", `SKINPEEK_STATUS=Up and running!\nPOSTGRES_PASSWORD="${envPassword}"\n`);

    write("file.js", "Up and running!\n");
    assert.ok(!run("git commit -am a").blocked);

    // also in a worktree, which doesn't have its own .env
    git("worktree", "add", "-q", "--detach", "../worktree");
    for(const repo of ["repo", "worktree"]) {
        fs.writeFileSync(path.join(folder, repo, "file.js"), envPassword);
        const {blocked, stderr} = run("git commit -am a", path.join(folder, repo));
        assert.ok(blocked);
        assert.match(stderr, /the value of POSTGRES_PASSWORD in the changes/);
        assert.ok(!stderr.includes(envPassword));
    }
});

test("private files can't be committed or pushed", (t) => {
    const {git, write, run} = newRepo(t);
    write(".env", "A=1\n");
    assert.ok(run("git add -f .env").blocked);
    assert.ok(run("git add --force .env && git commit -m a").blocked);

    git("add", "-f", ".env");
    assert.match(run("git commit -m a").stderr, /the private file \.env/);
    git("commit", "-qm", "a");
    assert.match(run("git push -u origin a").stderr, /the private file \.env/);
});

test("links to Claude sessions are blocked in messages, also in commits that weren't pushed", (t) => {
    const {folder, git, run} = newRepo(t);
    assert.ok(run(`git commit -m "$(cat <<'EOF'\nChange\n\nClaude-Session: ${sessionLink}\nEOF\n)"`).blocked);
    fs.writeFileSync(path.join(folder, "message"), sessionLink);
    assert.ok(run("git commit -F ../message").blocked);
    assert.ok(!run("git commit -m 'Generated with https://claude.com/claude-code'").blocked);

    git("commit", "-q", "--allow-empty", "-m", sessionLink);
    assert.match(run("git push").stderr, /a link to a Claude session or project in the message of a commit/);
    git("update-ref", "refs/remotes/origin/a", "HEAD");
    assert.ok(!run("git push").blocked, "what is already on GitHub doesn't block new work");
});

test("if it can't check, it blocks", (t) => {
    const {folder, run} = newRepo(t);
    assert.ok(run("git commit -m a", folder).blocked);
    assert.ok(!run("gh api user", folder).blocked);
});
