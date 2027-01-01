import {spawnSync} from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/* Claude Code runs this before every shell command. It stops a git commit, a git push or a gh command that would publish
 * a secret or a link to a Claude session, because this repository is public.
 *
 * Exit code 2 blocks the command, and Claude reads what is written to stderr. It never prints a secret, only its kind.
 * It is a safety net, not a guarantee: it only sees commands that Claude runs, and the secrets it knows about.
 */

const patterns = {
    "a Discord bot token": /\b[MNO][\w-]{23,27}\.[\w-]{6}\.[\w-]{27,}/,
    "a Discord webhook": /discord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]{20,}/,
    "a HenrikDev key": /\bHDEV-[\da-f-]{30,}/i,
    "a Riot cookie or another token": /\beyJ[\w-]{15,}\.[\w-]{15,}/,
    "a private key": /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
    "an API key": /\b(?:sk-(?:ant|proj)-|gh[pousr]_|github_pat_)[\w-]{20,}/,
    "a link to a Claude session or project": /claude\.ai\/(?:code|chat|share|project)\/[\w-]{8,}|^\s*Claude-Session:\s*\S/m
};
const privateFiles = /^(?:\.env(?!\.example$)[^/]*|config\.json|(?:data|backup)\/.*)$/;
const secretName = /TOKEN|KEY|PASSWORD|SECRET|COOKIE|URL/i;

const git = (cwd, ...args) => {
    const {status, stdout, stderr, error} = spawnSync("git", args, {cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024});
    if(status !== 0) throw new Error(`git ${args[0]} failed: ${error?.message || stderr.trim()}`);
    return stdout;
}

// the real values, so that they are found even if they don't look like a secret
const knownSecrets = (root) => {
    const secrets = [];
    const add = (name, value) => {
        if(secretName.test(name) && typeof value === "string" && value.length >= 12) secrets.push([name, value]);
    }

    try {
        for(const [, name, value] of fs.readFileSync(path.join(root, ".env"), "utf8").matchAll(/^\s*(?:export\s+)?(\w+)\s*=\s*(.*?)\s*$/gm))
            add(name, value.replace(/^(["'`])(.*)\1$/, "$2"));
    } catch { /* there is no .env */ }
    try {
        for(const [name, value] of Object.entries(JSON.parse(fs.readFileSync(path.join(root, "config.json"), "utf8")))) add(name, value);
    } catch { /* there is no config.json */ }

    return secrets;
}

const resolvePath = (cwd, file) => {
    file = file.replace(/^~(?=\/)/, os.homedir());
    // Git Bash writes C:\ as /c/, and the temporary folder as /tmp/
    if(process.platform === "win32") file = file.replace(/^\/tmp\//, os.tmpdir() + "/").replace(/^\/([a-z])\//i, "$1:/");
    return path.resolve(cwd, file);
}

const unquoted = `("[^"]+"|'[^']+'|[^\\s"';&|]+)`;
const unquote = (text) => text.replace(/^["']|["']$/g, "");

export const findProblems = (command, cwd) => {
    const isCommit = /\bgit\b[^\n;&|]*\scommit\b/.test(command);
    const isPush = /\bgit\b[^\n;&|]*\spush\b/.test(command);
    const isGitHub = /(?:^|[\s;&|(])gh(?:\.exe)?\s/.test(command);
    const isForcedAdd = /\bgit\b[^\n;&|]*\sadd\b[^\n;&|]*\s(?:-[a-zA-Z]*f[a-zA-Z]*|--force)(?=\s|$)/.test(command);
    if(!isCommit && !isPush && !isGitHub && !isForcedAdd) return [];

    const folder = command.match(new RegExp(`\\bgit\\s+-C\\s+${unquoted}`)) || command.match(new RegExp(`(?:^|[\\n;&|(]\\s*)cd\\s+${unquoted}`));
    if(folder) cwd = resolvePath(cwd, unquote(folder[1]));

    const problems = new Set();
    if(isForcedAdd) problems.add("git add --force can add ignored files, such as .env");

    let secrets = [];
    const check = (text, where) => {
        for(const [kind, pattern] of Object.entries(patterns)) if(pattern.test(text)) problems.add(`${kind} in ${where}`);
        for(const [name, value] of secrets) if(text.includes(value)) problems.add(`the value of ${name} in ${where}`);
    }
    const checkFileNames = (names) => {
        for(const name of names.split("\0")) if(privateFiles.test(name)) problems.add(`the private file ${name}`);
    }
    const addedLines = (diff) => diff.split("\n").filter(line => line.startsWith("+")).map(line => line.slice(1)).join("\n");

    // gh also works outside a repository
    let root = null;
    try {
        root = git(cwd, "rev-parse", "--show-toplevel").trim();
        // a worktree doesn't have its own .env
        const mainRoot = path.dirname(path.resolve(cwd, git(cwd, "rev-parse", "--git-common-dir").trim()));
        secrets = [root, mainRoot].flatMap(knownSecrets);
    } catch(e) {
        if(isCommit || isPush) throw e;
    }

    check(command, "the command");
    for(const [, file] of command.matchAll(new RegExp(`(?:@|--input[ =]|--body-file[ =]|--file[ =]|\\s-F\\s+(?!\\w+=))${unquoted}`, "g"))) {
        try {
            check(fs.readFileSync(resolvePath(cwd, unquote(file)), "utf8"), file);
        } catch { /* it isn't a file, e.g. gh api -F draft=true */ }
    }

    if(isCommit) {
        // everything that changed, because "git add" can be part of the same command
        const hasCommits = spawnSync("git", ["rev-parse", "--verify", "-q", "HEAD"], {cwd: root}).status === 0;
        if(hasCommits) check(addedLines(git(root, "diff", "HEAD", "--unified=0", "--no-color", "--no-ext-diff")), "the changes");
        check(addedLines(git(root, "diff", "--cached", "--unified=0", "--no-color", "--no-ext-diff")), "the staged changes");
        checkFileNames(git(root, "diff", "--cached", "--name-only", "--diff-filter=d", "-z"));
        for(const name of git(root, "ls-files", "--others", "--exclude-standard", "-z").split("\0").filter(Boolean)) {
            const file = path.join(root, name);
            if(fs.statSync(file).size < 5 * 1024 * 1024) check(fs.readFileSync(file, "utf8"), name);
        }
    }

    if(isPush) {
        const unpushed = ["HEAD", "--not", "--remotes"];
        check(git(root, "log", "--format=%B", ...unpushed), "the message of a commit");
        check(addedLines(git(root, "log", "-p", "--format=", "--unified=0", "--no-color", "--no-ext-diff", ...unpushed)), "a commit");
        checkFileNames(git(root, "log", "--name-only", "--format=", "--diff-filter=d", "-z", ...unpushed));
    }

    return [...problems];
}

if(import.meta.main ?? process.argv[1]?.endsWith("check-publish.js")) {
    try {
        const {tool_input, cwd} = JSON.parse(fs.readFileSync(0, "utf8"));
        const problems = findProblems(tool_input?.command || "", cwd || process.cwd());
        if(problems.length) {
            console.error(`Blocked, because this repository is public. Found:\n- ${problems.join("\n- ")}\nRemove it and try again. If it's already in a commit that wasn't pushed, amend that commit. Don't work around this check: if it's wrong, tell the owner.`);
            process.exitCode = 2;
        }
    } catch(e) {
        console.error(`Blocked, because .claude/hooks/check-publish.js could not check it: ${e.message}`);
        process.exitCode = 2;
    }
}
