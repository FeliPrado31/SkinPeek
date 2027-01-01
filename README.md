<hr>

<h1 align="center">SkinPeek</h1>
  
<p align="center">
  <a href="#project-status">Status</a> |
  <a href="#features">Features</a> |
  <a href="#installation">Installation</a> |
  <a href="#useful-information">Useful Info</a> |
  <a href="#acknowledgements">Acknowledgements</a> |
  <a href="#translations">Translations</a>
</p>

<p align="center">
  Discord bot to view your Valorant daily shop, set alerts for specific skins, and much more. 
</p>
  
<p align="center">
  Simple to setup, easy to use, and packed with useful features.
</p>
  
<p align="center">
  <img src="https://github.com/giorgi-o/SkinPeek/assets/20621396/abfc3615-0baa-403d-a914-472e0311e76b" alt="skinpeeklogo" width="150">
</p>

<p align="center">
  A maintained fork of <a href="https://github.com/giorgi-o/SkinPeek">giorgi-o/SkinPeek</a>, which is now archived.
</p>
<hr>

## Project status

> [!WARNING]
> **Use it at your own discretion.** SkinPeek isn't affiliated with Riot Games, and we don't know whether Riot bans accounts for using it. If you want to try it, consider using a secondary account.

We are testing this fork for a full month. The plan is to host it on a VPS so that it stays online the whole time.

| | Status |
| --- | --- |
| Sign-in with `/cookies` | Works with a real account |
| Daily shop, accessory shop, bundles, balance and battle pass | Work with a real account |
| `/collection`, skin videos, and right-click "View shop" and "View collection" | Work with a real account |
| Night market | The command answers, but we haven't seen it with an open night market yet |
| Skin alerts | Creating, removing and testing them works. We haven't received a real alert yet |
| `/stats`, `/valstatus` and switching between accounts | Not tried yet |
| `/profile` | Not tried yet. Needs a [HenrikDev](https://github.com/Henrik-3/unofficial-valorant-api) API key in `SKINPEEK_HENRIKDEV_KEY` |
| 24/7 hosting on a VPS with encrypted accounts | Ready to set up with [HOSTING.md](HOSTING.md), but not deployed yet. We don't know yet if Riot accepts connections from our VPS |

Last tried in Discord on December 31, 2026. `/cookies` signed in on the version before the library update; on the current one we only checked that its private form opens.

### What's new in this fork

- Signing in with cookies and daily shop prices work again
- Shops, bundles and night markets use Discord's new message layout, with large skin images
- `/cookies` without a value opens a private form, so you don't have to paste them in the command
- `/login` and `/2fa` are gone, because Discord doesn't allow bots to ask for passwords. Sign in with `/cookies`
- Right-click a user > Apps to view their shop or collection
- Skin videos play inside Discord
- `npm run riot-login` signs you in from a temporary browser window on the computer that runs the bot (not tried with a real sign-in yet)
- Up-to-date libraries, checked by Dependabot, and automated tests on every pull request

## Screenshots

These are from the original project. The shop, bundles and night market look different now.

![image](https://github.com/giorgi-o/SkinPeek/assets/20621396/333d872d-43f1-4578-b58b-d797020c0a23)
![image](https://user-images.githubusercontent.com/20621396/229211674-0ab4ae95-0889-4f43-a446-69887ca664e3.png)

<details>
<summary>See some more screenshots</summary>

<img src="https://user-images.githubusercontent.com/20621396/184029778-cc9e0306-8e23-4948-9d1d-5fe0db5d7e76.png" alt="nightmarket" width="501" ><br>
<img src="https://user-images.githubusercontent.com/20621396/184029833-5abc2141-0876-41f5-9f0d-5d137f548472.png" alt="stats" width="556" ><br>
<img src="https://user-images.githubusercontent.com/20621396/184029864-97c8d7c9-ba21-49f6-9777-1054f6dc9bee.png" alt="reaverstats" width="389" ><br>
<img src="https://user-images.githubusercontent.com/20621396/184029894-6222e1ed-1536-42f0-bcf4-156a6ea3db06.png" alt="balance" width="284" ><br>
<img src="https://user-images.githubusercontent.com/20621396/184029907-6df0e9af-a9aa-494c-9577-a4d57cfe5622.png" alt="battlepass" width="504" ><br>
<img src="https://user-images.githubusercontent.com/20621396/186977298-d668c22c-ccfa-441a-82d9-f7430fe14e25.png" alt="collection" width="506" ><br>


</details>

## Features

- 🔍 See your shop, bundles and night market easily without launching the game
- 🔔 Set alerts for a skin, a weapon or a whole collection, and get a message when they are in your shop, your Night Market or a featured bundle
- 🧩 Under each skin of your shop, see if it completes a collection, if you have others for that weapon, and if it can come to the Night Market
- 🗓️ See your past shops and Night Markets, and when a skin came up (`/history`)
- 📬 Send your shop automatically every day in a text channel of your choice
- 🔀 Account switcher to check the shop and set alerts for several accounts (5 per user by default)
- 🏆 Skin ranking: the ones that appeared the most this week, and the ones that the most people want (`/ranking`)
- 📊 Track which skins appear the most in your shop (set `SKINPEEK_TRACK_STORE_STATS=false` to turn it off)
- 👀 Fetch and see the shop of your friends using the bot
- ✔ Automatically imports new skins from the latest Valorant updates
- ⬛ Hide your Valorant username from the message using `/settings`
- 🌍 Skin names are automatically translated to any language that Valorant supports
- ✨ ...and so much more!
- 🛠 For bot admins:
  - Really easy to set up
  - Optimised for performance and reliability
  - Highly configurable with environment variables
  - Login queue and shop cache systems to prevent rate limiting
  - Fully supports sharding (required for 2500+ servers)
  

## Installation

- [Create a discord bot](https://discordjs.guide/preparations/setting-up-a-bot-application.html#creating-your-bot) and [add it to your server](https://discordjs.guide/preparations/adding-your-bot-to-servers.html#creating-and-using-your-invite-link) with the `bot` and `applications.commands` scope
- Install [Node.js](https://nodejs.org/en/) v20.12 or newer
- Clone/[Download](https://github.com/FeliPrado31/SkinPeek/archive/refs/heads/master.zip) the repo, copy the `.env.example` file to `.env` in the same folder, and put your bot token in `SKINPEEK_TOKEN`. Never share this file.
- Put your [Discord user ID](https://support.discord.com/hc/en-us/articles/206346498) in `SKINPEEK_OWNER_ID`. If you leave it empty, nobody can use the admin commands.
- [Open a command prompt in the same folder](https://www.thewindowsclub.com/how-to-open-command-prompt-from-right-click-menu#:~:text=To%20open%20a%20command%20prompt%20window%20in%20any%20folder%2C%20simply,the%20same%20inside%20any%20folder.) and type `npm ci` to install dependencies
- Run [SkinPeek.js](SkinPeek.js) using `node SkinPeek.js` in the command prompt
- And that's it! Don't forget to give the bot a [role](https://support.discord.com/hc/en-us/articles/206029707-Setting-Up-Permissions-FAQ) that allows it to send messages.
- Also note that you need to keep the window open for the bot to stay online. If you want it to run 24/7, see [HOSTING.md](HOSTING.md).

## Useful Information

- Can I get banned for using SkinPeek? We don't know. See [Project status](#project-status) before using it.

- After installing, the bot should automatically deploy the slash commands globally. If they don't appear:
  - If you're getting `DiscordAPIError: Missing Access`, you probably forgot to add the `applications.commands` scope in step 1
  - Discord global commands can take up to 1h to update due to caching. If you don't want to wait, send `@bot !deploy guild` in a text channel the bot can see (`@bot` being you @mentionning your bot). This will deploy the commands immediately in that guild.
  - If you see every command twice, just send `@bot !undeploy guild`!

- Sign in with `/cookies`. The original project's wiki explains [how to get your Riot cookies](https://github.com/giorgi-o/SkinPeek/wiki/How-to-get-your-Riot-cookies). Paste only the value of the `ssid` cookie.
  - Your cookies give access to your Riot session, so never share them or post them in a channel.
  - By default they are stored **unencrypted** in the `data` folder of the computer that runs the bot. With a [database](HOSTING.md), they are encrypted. They are only sent to official Riot servers. The latest and past shops and the statistics are never encrypted. Only use a bot hosted by someone you trust.
  - You can delete your account from the bot anytime using `/forget`.
  - The [privacy policy](PRIVACY.md) lists what the bot stores and who receives it.

- Once you're more or less familiar with how the bot works, you should read the original project's [Admin Guide](https://github.com/giorgi-o/SkinPeek/wiki/SkinPeek-Admin-Guide) for advanced usage and tips & tricks for hosting the bot.

- If you're bored, check out [this writeup](https://gist.github.com/giorgi-o/e0fc2f6160a5fd43f05be8567ad6fdd7) on how Riot treats third-party projects like this one.

### When an alert can't be checked

The bot checks the shops when they change, at 00:00 GMT. It looks again every 15 minutes, when it starts and when someone signs in, but only for shops that it hasn't checked yet. So a restart or a Riot outage delays an alert instead of losing it.

The Night Market and the featured bundles are in the same answer from Riot, so they are checked at the same time and each skin there is only told once. If one of them opens later that day, you're told the next day.

- **Your session closed:** after Riot rejects it three times in a row, at least 10 minutes apart, the bot tells you and shows a button to sign in. Your alerts stay saved. It reminds you once more the next day (`authFailureStrikes`).
- **Riot doesn't answer for 6 hours:** the bot tells you, and keeps trying.
- **The bot was off for a whole day:** it can't see old shops, so it tells you which days it missed.
- **It can't write in the channel:** it sends you a direct message instead. If your direct messages are closed too, it can only write it in the logs.

Riot doesn't say how long a session lasts. In [community tests](https://github.com/techchrism/riot-auth-test) it was between one and three weeks. Tick **Stay signed in** when you sign in to Riot, because without it the session [closes after a day](https://github.com/giorgi-o/SkinPeek/wiki/How-to-get-your-Riot-cookies). When a session closes, the logs say how long it lasted.

To change how often it looks again, set `SKINPEEK_RETRY_ALERTS`. It uses the same format as `refreshSkins`, and leaving it empty turns it off.

### Settings

The bot reads its settings from environment variables, or from the `.env` file. Every option in the original project's [option list](https://github.com/giorgi-o/SkinPeek/wiki/SkinPeek-Admin-Guide#the-option-list) has one: start with `SKINPEEK_` and write the name in capitals, with an underscore before each capital letter except the first. For example, `logToChannel` is `SKINPEEK_LOG_TO_CHANNEL`. The only exception is `HDevToken`, which is `SKINPEEK_HENRIKDEV_KEY`. The defaults are in [misc/config.js](misc/config.js).

Already have a `config.json`? It still works. To move over, copy its values to `.env` and restart: the bot uses the ones in `.env`, and removes them from `config.json`. Anything you change with `@bot !config` is saved in `config.json`, except secrets, which can't be read or changed from Discord.

### Limits against abuse

The bot limits how fast each user can go. Change these [settings](#settings), or set a limit to `0` to turn it off:

- `SKINPEEK_COMMANDS_PER_MINUTE` (12): slash commands, and buttons that load a shop or an account again
- `SKINPEEK_ACTIONS_PER_MINUTE` (40): all commands, buttons, dropdowns and forms together
- `SKINPEEK_LOGINS_PER10_MINUTES` (5): attempts to log in to Riot
- `SKINPEEK_TOTAL_LOGINS_PER_MINUTE` (20): attempts to log in to Riot, by everyone together
- `SKINPEEK_H_DEV_REQUESTS_PER_MINUTE` (30): calls to HenrikDev, which `/profile` uses, by everyone together. Set it to what your key allows
- `SKINPEEK_ABUSE_TIMEOUT` (600000): how long, in milliseconds, the bot ignores someone who gets told to slow down 10 times in a minute
- `SKINPEEK_BLOCKED_USERS` (empty): Discord user IDs that the bot always ignores, separated by commas

### Docker

The image is built from this repository. See [HOSTING.md](HOSTING.md) for the full guide, including how to run it 24/7 on a VPS.

- [Create a discord bot](https://discordjs.guide/preparations/setting-up-a-bot-application.html#creating-your-bot) and [add it to your server](https://discordjs.guide/preparations/adding-your-bot-to-servers.html#creating-and-using-your-invite-link) with the `bot` and `applications.commands` scope
- Copy `.env.example` to `.env` and fill in your bot token and your Discord user ID
- Use `docker compose up -d --build` to start the bot, `docker compose logs -f` to see the logs and `docker compose down` to stop it

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Run the tests with `npm test`; they don't need a bot token or an internet connection.

## Acknowledgements

This fork:

- [FeliPrado31](https://github.com/FeliPrado31) maintains it, with help from [Claude](https://claude.com/claude-code) and [Codex](https://openai.com/codex/)

The original project:

- [giorgi-o](https://github.com/giorgi-o) for creating [SkinPeek](https://github.com/giorgi-o/SkinPeek)
- [Hamper](https://github.com/OwOHamper/) for the inspiration and [the code](https://github.com/OwOHamper/Valorant-item-shop-discord-bot/blob/main/item_shop_viewer.py) showing how to do it
- [Valorant-api](https://dash.valorant-api.com/) for the skin names and images
- [muckelba](https://github.com/muckelba) for writing the battlepass calculator
- [warriorzz](https://github.com/warriorzz) for setting up the Docker
- The Valorant dev Discord server

Special thanks to [Mistral](https://github.com/blongnh), [Jukki](https://github.com/Kyedae) and [Keny](https://github.com/pandakeny) for their countless bug reports, suggestions and feedback, and without whom the bot wouldn't be anywhere near as good as what it is today.

## Translations

If you are fluent in another language and would like help translate the bot, either to a new language or to improve an existing translation, please do!

1. Look up the language code for your language [here](https://discord.com/developers/docs/reference#locales) or [here](http://www.lingoes.net/en/translator/langcode.htm).
2. Look in this repo's `languages` folder.
3. If your language is already there, feel free to improve and modify it as much as you can!
4. Otherwise if you're starting from scratch, copy the `en-GB.json` and rename it to your language code.

Once you're done translating, [fork the repo](https://docs.github.com/en/get-started/quickstart/fork-a-repo) and [open a GitHub pull request](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/proposing-changes-to-your-work-with-pull-requests/creating-a-pull-request).

Thank you! ❤️
