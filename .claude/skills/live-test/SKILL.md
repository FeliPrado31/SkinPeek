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
2. Find the running copy. In PowerShell:
   `Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object CommandLine -like '*SkinPeek.js*' | Select-Object ProcessId, CommandLine`
   On Linux: `pgrep -af SkinPeek.js`
3. Note its commit, to be able to go back. If the change touches how data is saved, copy `data` first.
4. Stop it by its process ID, and check that it's gone. Never stop every `node` process.
5. Check out the commit. Run `npm ci --ignore-scripts` if `package-lock.json` changed.
6. Start it in the background, adding to the log: `cmd /c 'node SkinPeek.js >> data\bot.log 2>&1'`. On Linux: `node SkinPeek.js >> data/bot.log 2>&1`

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
