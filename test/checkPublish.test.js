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
    const run = (command, cwd = repo, env = {}) => {
        const {status, stderr} = spawnSync(process.execPath, [hook], {env: {...process.env, ...env}, input: JSON.stringify({tool_name: "Bash", tool_input: {command}, cwd}), encoding: "utf8"});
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
    for(const command of ["git add -A && git commit -m 'Add a file'", "cd repo; git commit -m a", "Set-Location -Path 'repo'; git commit -m a", "git -C repo commit -m a", "git -C 'repo' -c user.name=\"Example User\" -c 'user.email=a b' commit -m a"]) {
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

test("a folder that is another repository doesn't block a commit", (t) => {
    const {folder, git, run} = newRepo(t);
    git("clone", "-q", ".", "other");
    assert.deepEqual(run("git add file.js && git commit -m a"), {blocked: false, status: 0, stderr: ""});
    assert.ok(run('cd "$SOMEWHERE" && git commit -m a', folder).blocked, "the folder is unknown");
});

test("git push checks the branches that it sends", (t) => {
    const {git, run} = newRepo(t);
    git("remote", "add", "origin", "https://example.com/a.git");
    git("checkout", "-qb", "bad");
    git("commit", "-q", "--allow-empty", "-m", sessionLink);
    git("checkout", "-qb", "good", "origin/master");

    for(const command of ["git push", "git push -u origin good", "git push origin HEAD"]) assert.ok(!run(command).blocked, command);
    git("checkout", "-q", "bad");
    assert.ok(run("git push --follow-tags").blocked);
    git("checkout", "-q", "good");
    for(const command of ["git push origin bad", "git push origin +bad:master", "git push --all", "git -c user.name=\"Example User\" push origin bad", "git push origin $branch"]) assert.ok(run(command).blocked, command);
});

test("gh can't publish private files, even without a known secret", (t) => {
    const {repo, write, run} = newRepo(t);
    fs.mkdirSync(path.join(repo, "data"));
    write("data/bot.log", "Someone used /shop");
    write("config.json", "{}");
    write("body.md", "config.json is optional");
    for(const command of ["gh pr create --body-file data/bot.log", "gh api a --input config.json", "gh api a --input - < data/bot.log", "cd data && gh api a -F body=@bot.log", "gh release upload v1 data/bot.log", "gh release create v1 'config.json#Settings'", "gh gist create config.json"])
        assert.match(run(command).stderr, /the private file/, command);
    for(const command of ["gh pr create --body-file body.md", "gh release create v1 body.md --notes 'Reads config.json'"]) assert.ok(!run(command).blocked, command);
});

test("secrets in the environment, in file names and in binary files are found, and not printed", (t) => {
    const {repo, git, write, run} = newRepo(t);
    write("file.js", envPassword);
    const {stderr} = run("git commit -am a", undefined, {SKINPEEK_ENCRYPTION_KEY: envPassword});
    assert.match(stderr, /the value of SKINPEEK_ENCRYPTION_KEY/);
    write("file.js", "1\n");

    write(fakeToken, "");
    const named = run("git commit -m a");
    assert.match(named.stderr, /a Discord bot token in the name of a file/);
    assert.ok(!named.stderr.includes(fakeToken));
    git("add", fakeToken);
    assert.ok(!run("git commit -m a").stderr.includes(fakeToken));
    git("rm", "-qf", fakeToken);

    const lowerCaseKey = "hdev-" + "0a1b2c3d-".repeat(4);
    write(lowerCaseKey, "");
    const lowerCase = run("git commit -m a");
    assert.ok(lowerCase.blocked && !lowerCase.stderr.includes(lowerCaseKey));
    fs.rmSync(path.join(repo, lowerCaseKey));

    write("image.png", Buffer.concat([Buffer.from([0, 1, 2, 0]), Buffer.from(fakeToken)]));
    git("add", "image.png");
    assert.match(run("git commit -m a").stderr, /in the staged changes/);
    write("image.png", Buffer.from(fakeToken, "utf16le"));
    assert.ok(run("git commit -am a").blocked);
});
