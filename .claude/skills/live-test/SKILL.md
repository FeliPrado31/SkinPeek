---
name: live-test
description: Try a SkinPeek change in the real Discord and read the bot's log. Use before merging any pull request that changes the bot, after updating a library or Node, or when asked whether something really works.
---

# Live test

`npm test` uses a fake Discord and Riot. This is the check with the real ones. Documentation, tests and agent files don't need it: say so in the pull request instead.

## Who does what

- **One session starts the bot**, on the computer that has `.env`. Only that one starts, stops and restarts it, and reads the log.
- **One session tries it in Discord**, in the owner's browser and the test channel. It can be the same one.
- **The owner** types secrets and cookies, and does `/cookies`, `/logout` and `/forget` with a real account. Ask for these together, once.

If another session is testing, wait for your turn. There is one bot, so there is one test at a time.

## 1. Start that version

1. Fetch the pull request and note its commit. Test the exact commit that will be merged.
2. Wait until the tester confirms that they finished with the previous version.
3. Find what is running, and what started it. In PowerShell:
   `Get-CimInstance Win32_Process | Where-Object { $_.Name -match '^(node|cmd)' -and $_.CommandLine -match 'SkinPeek\.(js|bat)|supervisor\.js|sharding\.js' } | Select-Object ProcessId, ParentProcessId, CommandLine`
   On Linux: `pgrep -af 'SkinPeek|supervisor.js|sharding.js'`. A container counts too: `docker ps`.
4. Note the commit that is running, to be able to go back.
5. Stop it by process ID, never every `node` process. `SkinPeek.bat`, `SkinPeek.sh` and `supervisor.js` start the bot again, so stop them first. Repeat step 3 until nothing is left. It can take up to 2 minutes.
6. Copy the data: `node scripts/backup.js`. Do it before every switch. It's the only approved way, because it doesn't show what it copies. If that version doesn't have the script, get it with `git show origin/master:scripts/backup.js`. Ask the owner before restoring a copy.
7. Check out the commit. Run `npm ci --ignore-scripts` if `package-lock.json` changed.
8. Mark the start in the log, which has no times, and start the bot in the background:

   | | Mark | Start |
   | --- | --- | --- |
   | PowerShell | `Add-Content data\bot.log "=== $(git rev-parse --short HEAD) $(Get-Date -Format s)"` | `cmd /c 'node SkinPeek.js >> data\bot.log 2>&1'` |
   | Git Bash | `echo "=== $(git rev-parse --short HEAD) $(date +%FT%T)" >> data/bot.log` | `cmd //c 'node SkinPeek.js >> data\bot.log 2>&1'` |
   | Linux | the same as Git Bash | `node SkinPeek.js >> data/bot.log 2>&1` |

9. Repeat step 3: there must be exactly one `node SkinPeek.js`.

Avoid restarting around 00:00 GMT, unless the alerts are what you are testing.

## 2. Read the log

A good start has `Logged in as`, `Scheduling tasks...` and `Skins loaded!`. `Slash commands are different!` is normal once, after changing a command. If it appears at every start, it's a bug.

Keep reading during the whole test, and look at every line with `error`, `Could not`, `Uncaught` or `DiscordAPIError`. `Error 1020` or `blocking your IP address` means that Riot is blocking the connection: stop testing sign-ins.

The log has people's names. Don't copy it to GitHub.

## 3. Try it in Discord

Try what changed, as someone who has never used the bot: the normal case, the empty case, a wrong value, the buttons, and an old message from before the update. Then try the neighbours:

| If it touches | Also try |
| --- | --- |
| Anything | `/shop`, `/alerts`, `/info` |
| Alerts or the daily shop | `/alert`, remove it with its button, `/testalerts`. Then wait for 00:00 GMT: the log says `Finished checking alerts!`, and nothing arrives twice at 00:15 |
| Accounts or saving | `/accounts`, `/settings view`, restart the bot and try again. With the owner: `/logout`, `/cookies` |
| Messages or images | `/bundles`, `/nightmarket`, `/collection`, `/battlepass`, on a narrow window too |
| HenrikDev | `/profile` and its match history |
| Texts | the same screen in English and in Spanish |

For each screen: would someone who knows nothing understand what happened and what to do? Does any screen look fine when something failed?

Don't:

- send wrong cookies, or break the session on purpose. Riot can block the IP address. Those cases belong in `npm test`
- touch the owner's own alerts and settings. Remove only what the test created, and undo what it changed

## 4. Report

Write in the pull request, without links to sessions or personal data:

- the commit, and what was tried with what it showed
- what the log said
- **what was not tried**, and why

Merge only if that commit passed. If a new commit changes the bot afterwards, try what it changed again. Leave the tested version running, or go back to the previous one if it failed, and say which.
