import {spawnSync} from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/* Claude Code runs this before every shell command. It stops a git commit, a git push or a gh command that would publish
 * a secret, a private file or a link to a Claude session, because this repository is public.
 *
 * Exit code 2 blocks the command, and Claude reads what is written to stderr, which never has the secret.
 *
 * It is a safety net for honest mistakes, not a guarantee. It doesn't see what other programs or people publish, commands
 * inside a script or an alias, text that reaches gh through a pipe or $(...), secrets that are encoded or split, the
 * contents of folders and compressed files given to gh, the other branches that push.default=matching sends, or a secret with an unknown shape that isn't in .env, config.json or the environment.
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
const MAX_FILE_SIZE = 50 * 1024 * 1024;
const secretName = /TOKEN|KEY|PASSWORD|SECRET|COOKIE|URL/i;

const git = (cwd, ...args) => {
    const {status, stdout, stderr, error} = spawnSync("git", args, {cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024});
    if(status !== 0) throw new Error(`git ${args[0]} failed: ${error?.message || stderr.trim()}`);
    return stdout;
}

// the real values, so that they are found even if they don't look like a secret
const secrets = new Map(); // value -> name
const addSecret = (name, value) => {
    if(secretName.test(name) && typeof value === "string" && value.length >= 12) secrets.set(value, name);
}
const loadSecrets = (root) => {
    try {
        for(const [, name, value] of fs.readFileSync(path.join(root, ".env"), "utf8").matchAll(/^\s*(?:export\s+)?(\w+)\s*=\s*(.*?)\s*$/gm))
            addSecret(name, value.replace(/^(["'`])(.*)\1$/, "$2"));
    } catch { /* there is no .env */ }
    try {
        for(const [name, value] of Object.entries(JSON.parse(fs.readFileSync(path.join(root, "config.json"), "utf8")))) addSecret(name, value);
    } catch { /* there is no config.json */ }
}

// file names and errors can have a secret too
const redact = (text) => {
    for(const value of secrets.keys()) text = text.replaceAll(value, "[hidden]");
    for(const pattern of Object.values(patterns)) text = text.replace(new RegExp(pattern, pattern.flags.replace("m", "") + "gm"), "[hidden]");
    return text;
}

const resolvePath = (cwd, file) => {
    file = file.replace(/^~(?=\/|$)/, os.homedir());
    // Git Bash writes C:\ as /c/, and the temporary folder as /tmp/
    if(process.platform === "win32") file = file.replace(/^\/tmp(?=\/|$)/, () => os.tmpdir()).replace(/^\/([a-z])(?=\/|$)/i, "$1:/");
    return path.resolve(cwd, file);
}

const word = `(?:"[^"]*"|'[^']*'|[^\\s"';&|()])+`;
const unquote = (text) => text.replace(/"([^"]*)"|'([^']*)'/g, "$1$2");
const changeFolder = `(?:^|[\\n;&|({])\\s*(?:cd|chdir|pushd|sl|Set-Location|Push-Location)\\s+(?:(?:/d|--|-(?:Literal)?Path)\\s+)?(?<folder>${word})`;
const gitCommand = `\\bgit(?:\\.exe)?(?<options>(?:\\s+--?[\\w-]+(?:(?:=|\\s+)${word})?)*)\\s+(?<action>commit|push|add)(?![\\w-])(?<args>[^\\n;&|]*)`;
const ghCommand = `(?:^|[\\s;&|({])(?<gh>gh)(?:\\.exe)?\\s+(?<ghArgs>[^\\n;&|]*)`;
const steps = new RegExp(`${changeFolder}|${gitCommand}|${ghCommand}`, "gi");

// each git or gh command that publishes something, with the folder where it runs
const findActions = (command, cwd) => {
    const actions = [];
    for(const {groups} of command.matchAll(steps)) {
        if(groups.folder) {
            const folder = resolvePath(cwd, unquote(groups.folder));
            if(fs.existsSync(folder)) cwd = folder;
            else if(/[$`%]/.test(groups.folder)) throw new Error("it can't tell which folder that is. Write its full path instead of a variable");
            continue;
        }
        const folder = groups.options?.match(new RegExp(`\\s-C\\s+(${word})`));
        actions.push({action: groups.gh ? "gh" : groups.action.toLowerCase(), args: groups.args || groups.ghArgs || "", cwd: folder ? resolvePath(cwd, unquote(folder[1])) : cwd});
    }
    return actions;
}

// what a git push would send
const pushedRevisions = (root, args) => {
    const remotes = git(root, "remote").split(/\s+/);
    const revisions = [];
    for(const arg of (args.match(new RegExp(word, "g")) || []).map(unquote)) {
        if(/^--(?:all|branches|mirror)$/.test(arg) || /[$`%]/.test(arg)) revisions.push("--branches");
        if(/^--(?:tags|mirror)$/.test(arg)) revisions.push("--tags");
        const source = arg.replace(/^\+/, "").split(":")[0];
        if(!source || source.startsWith("-") || remotes.includes(source)) continue;
        if(spawnSync("git", ["rev-parse", "--verify", "-q", `${source}^{commit}`], {cwd: root}).status === 0) revisions.push(source);
    }
    if(!revisions.length) revisions.push("HEAD");
    if(/--follow-tags\b/.test(args)) revisions.push("--tags");
    return [...revisions, "--not", "--remotes"];
}

export const findProblems = (command, cwd) => {
    const actions = findActions(command, cwd).filter(({action, args}) => action !== "add" || /\s(?:-[a-z]*f[a-z]*|--force)(?=\s|$)/i.test(args));
    if(!actions.length) return [];

    const problems = new Set();
    const check = (text, where) => {
        text = text.replaceAll("\0", ""); // PowerShell can write UTF-16
        for(const [kind, pattern] of Object.entries(patterns)) if(pattern.test(text)) problems.add(`${kind} in ${where}`);
        for(const [value, name] of secrets) if(text.includes(value)) problems.add(`the value of ${name} in ${where}`);
    }
    const checkFileNames = (names) => {
        check(names.replaceAll("\0", "\n"), "the name of a file");
        for(const name of names.split("\0")) if(privateFiles.test(name)) problems.add(`the private file ${name}`);
    }
    const checkDiff = (diff, where) => check(diff.split("\n").filter(line => line.startsWith("+")).map(line => line.slice(1)).join("\n"), where);
    const diffOptions = ["--unified=0", "--text", "--no-color", "--no-ext-diff", "--no-textconv"];

    for(const [name, value] of Object.entries(process.env)) if(/^(?:SKINPEEK_|POSTGRES_)/.test(name)) addSecret(name, value);

    for(const {action, args, cwd} of actions) {
        let roots = [];
        try {
            roots = [git(cwd, "rev-parse", "--show-toplevel").trim()];
            // a worktree doesn't have its own .env
            roots.push(path.dirname(path.resolve(cwd, git(cwd, "rev-parse", "--git-common-dir").trim())));
        } catch(e) { // gh also works outside a repository
            if(action !== "gh") throw e;
        }
        roots.forEach(loadSecrets);
        const [root] = roots;

        check(command, "the command");
        const files = [...command.matchAll(new RegExp(`(?:@|--input[ =]|--body-file[ =]|--file[ =]|\\s-F\\s+(?!\\w+=)|(?<!<)<(?!<)\\s*)(${word})`, "g"))].map(match => match[1]);
        if(action === "gh" && /^(?:release|gist)\s/.test(args)) files.push(...args.match(new RegExp(word, "g")).map(file => unquote(file).replace(/#.*/, ""))); // file#label
        for(const name of files) {
            const file = resolvePath(cwd, unquote(name));
            if(!fs.statSync(file, {throwIfNoEntry: false})?.isFile()) continue; // e.g. gh api -F draft=true
            if([path.dirname(file), ...roots].some(folder => privateFiles.test(path.relative(folder, file).replaceAll("\\", "/")))) problems.add(`the private file ${name}`);
            check(fs.readFileSync(file, "utf8"), name);
        }

        if(action === "add") problems.add("git add --force, which can add ignored files such as .env");

        if(action === "commit") {
            // everything that changed, because "git add" can be part of the same command
            const hasCommits = spawnSync("git", ["rev-parse", "--verify", "-q", "HEAD"], {cwd: root}).status === 0;
            if(hasCommits) checkDiff(git(root, "diff", "HEAD", ...diffOptions), "the changes");
            checkDiff(git(root, "diff", "--cached", ...diffOptions), "the staged changes");
            checkFileNames(git(root, "diff", "--cached", "--name-only", "--diff-filter=d", "-z"));

            const untracked = git(root, "ls-files", "--others", "--exclude-standard", "-z");
            checkFileNames(untracked);
            for(const name of untracked.split("\0").filter(Boolean)) {
                const stats = fs.lstatSync(path.join(root, name)); // a folder is another repository, git doesn't add its files
                if(stats.isFile() && stats.size <= MAX_FILE_SIZE) check(fs.readFileSync(path.join(root, name), "utf8"), name);
            }
        }

        if(action === "push") {
            const revisions = pushedRevisions(root, args);
            check(git(root, "log", "--format=%B", ...revisions), "the message of a commit");
            checkDiff(git(root, "log", "-p", "--format=", ...diffOptions, ...revisions), "a commit");
            checkFileNames(git(root, "log", "--name-only", "--format=", "--diff-filter=d", "-z", ...revisions));
        }
    }

    return [...problems];
}

if(import.meta.main ?? process.argv[1]?.endsWith("check-publish.js")) {
    try {
        const {tool_input, cwd} = JSON.parse(fs.readFileSync(0, "utf8"));
        const problems = findProblems(tool_input?.command || "", cwd || process.cwd());
        if(problems.length) {
            console.error(redact(`Blocked, because this repository is public. Found:\n- ${problems.join("\n- ")}\nRemove it and try again. If it's already in a commit that wasn't pushed, amend that commit. Don't work around this check: if it's wrong, tell the owner.`));
            process.exitCode = 2;
        }
    } catch(e) {
        console.error(redact(`Blocked, because .claude/hooks/check-publish.js could not check it: ${e.message}`));
        process.exitCode = 2;
    }
}
