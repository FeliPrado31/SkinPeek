import config from "./config.js";

const MINUTE = 60 * 1000;
const STRIKES = 10; // how many times a user can be told to slow down, per minute, before being ignored
const AUTOCOMPLETES_PER_MINUTE = 120; // discord sends one every few keystrokes

// everything is kept in memory, so it resets when the bot restarts, and each shard counts separately
const history = new Map(); // what is being counted -> {times, window}
const timeouts = new Map(); // user id -> when the bot stops ignoring them

const recentTimes = (key, window, now) => (history.get(key)?.times || []).filter(time => time > now - window);

const record = (key, window, now) => {
    if(history.size > 10_000) for(const [key, {times, window}] of history) {
        if(times.at(-1) <= now - window) history.delete(key);
    }
    history.set(key, {times: [...recentTimes(key, window, now), now], window});
}

const isBlocked = (id) => String(config.blockedUsers || "").split(/[, ]+/).includes(id);

/** What an interaction costs:
 *  - "login": sends credentials to Riot, which blocks the whole bot if there are too many
 *  - "command": a slash command, or a button that runs one again
 *  - "action": any other button, dropdown or form
 *  - "autocomplete": the suggestions while typing */
export const interactionKind = (interaction) => {
    if(interaction.isCommand()) {
        const name = interaction.commandName;
        // without the cookies option, /cookies only opens the form
        return name === "login" || name === "2fa" || name === "cookies" && interaction.options.get("cookies") ? "login" : "command";
    }
    if(interaction.isAutocomplete()) return "autocomplete";
    if(interaction.customId === "cookies" || interaction.customId.startsWith("retry_auth")) return "login";
    return interaction.customId.startsWith("account/") ? "command" : "action";
}

/** Counts an interaction, and returns null if it's allowed. Otherwise returns why not:
 *  - {reason: "ignored"}: don't answer
 *  - {reason: "timeout" | "logins" | "busy" | "speed", until}: tell the user when to come back */
export const checkAbuse = (id, kind, now = Date.now()) => {
    if(isBlocked(id)) return {reason: "ignored"};
    if(timeouts.get(id) > now) return {reason: "ignored"};
    timeouts.delete(id);

    // a limit of 0 turns it off
    const limits = kind === "autocomplete" ? [{key: `autocomplete/${id}`, max: AUTOCOMPLETES_PER_MINUTE, window: MINUTE, reason: "ignored"}] : [
        {key: `action/${id}`, max: config.actionsPerMinute, window: MINUTE, reason: "speed"},
        kind !== "action" && {key: `command/${id}`, max: config.commandsPerMinute, window: MINUTE, reason: "speed"},
        kind === "login" && {key: `login/${id}`, max: config.loginsPer10Minutes, window: 10 * MINUTE, reason: "logins"},
        kind === "login" && {key: "login", max: config.totalLoginsPerMinute, window: MINUTE, reason: "busy"}
    ].filter(limit => limit && limit.max > 0);

    for(const {key, max, window, reason} of limits) {
        const times = recentTimes(key, window, now);
        if(times.length < max) continue;
        if(reason === "ignored") return {reason};

        // the bot being busy isn't this user's fault
        if(reason !== "busy" && config.abuseTimeout > 0) {
            record(`strike/${id}`, MINUTE, now);
            if(recentTimes(`strike/${id}`, MINUTE, now).length >= STRIKES) {
                const until = now + config.abuseTimeout;
                timeouts.set(id, until);
                return {reason: "timeout", until};
            }
        }
        return {reason, until: times.at(-max) + window};
    }

    for(const {key, window} of limits) record(key, window, now);
    return null;
}
