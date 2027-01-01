import config from "./config.js";
import {escapeMarkdown} from "discord.js";
import {client} from "../discord/bot.js";
import {sendShardMessage} from "./shardMessage.js";

const messagesToLog = [];
let flushing = false;

const oldLog = console.log;
const oldError = console.error;

const shardString = () => client.shard ? `[${client.shard.ids[0]}] ` : "";
export const localLog = (...args) => oldLog(shardString(), ...args);
export const localError = (...args) => oldError(shardString(), ...args);

// for 15 minutes, anyone with the token of an interaction can answer it as if they were the bot
export const hideTokens = (error) => {
    if(typeof error === "string") return hideKeys(error);
    if(typeof error?.url === "string") error.url = error.url.replace(/(\/(?:webhooks|interactions)\/\d+\/)[^/?]+/, "$1[hidden]");
    if(error instanceof Error) {
        delete error.requestBody; // the whole message that Discord didn't accept, which may be private
        // an invalid header has its whole value in the error
        const {message, stack} = error;
        if(hideKeys(message) !== message) error.message = hideKeys(message);
        if(stack && hideKeys(stack) !== stack) error.stack = hideKeys(stack);
        if(error.cause instanceof Error && error.cause !== error) hideTokens(error.cause);
    }
    return error;
}

const hideKeys = (text) => [config.token, config.HDevToken].filter(Boolean).reduce((text, key) => text.replaceAll(key, "[hidden]"), String(text));

export const loadLogger = () => {
    console.log = (...args) => {
        oldLog(shardString(), ...args);
        if(config.logToChannel) messagesToLog.push(shardString() + escapeMarkdown(args.join(" ")));
    }

    console.error = (...args) => {
        args = args.map(hideTokens);
        oldError(shardString(), ...args);
        if(config.logToChannel) messagesToLog.push("> " + shardString() + escapeMarkdown(args.map(e => (e instanceof Error ? e.stack : String(e)).split('\n').join('\n> ' + shardString())).join(" ")));
    }
}

export const addMessagesToLog = (messages) => {
    if(!messages.length) return;

    const channel = client.channels.cache.get(config.logToChannel);
    if(!channel) {
        // localLog("I'm not the right shard for logging! ignoring log messages")
        return;
    }

    // localLog(`Adding ${messages.length} messages to log...`);

    messagesToLog.push(...messages);
}

export const sendConsoleOutput = async () => {
    if(flushing || !client || client.destroyed || !messagesToLog.length) return;

    flushing = true;
    try {
        const channel = client.channels.cache.get(config.logToChannel);
        const messages = messagesToLog.splice(0);

        if(!channel && client.shard) {
            await sendShardMessage({type: "logMessages", messages});
        }
        else if(channel) {
            const output = messages.join("\n");
            for(let start = 0; start < output.length;) {
                let end = start + 2000;
                if(end < output.length && /[\uD800-\uDBFF]/.test(output[end - 1])) end--;
                const content = output.slice(start, end);
                start = end;
                if(!content.trim()) continue;
                try {
                    await channel.send({content, allowedMentions: {parse: []}});
                } catch(e) {
                    localError(hideTokens(e));
                }
            }
        }
    } catch(e) {
        localError("Error when trying to send the console output to the channel!");
        localError(hideTokens(e));
    } finally {
        flushing = false;
    }
}
