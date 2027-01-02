// A minimal Discord (REST API + gateway) to run the whole bot against, without network access or a real token
import fs from "node:fs";
import http from "node:http";
import {once} from "node:events";
import {createRequire} from "node:module";
import {ComponentType, InteractionResponseType, InteractionType, MessageFlags} from "discord.js";

const require = createRequire(import.meta.url);
const {WebSocketServer} = createRequire(createRequire(require.resolve("discord.js")).resolve("@discordjs/ws"))("ws");

export const ids = {app: "100000000000000001", user: "200000000000000001", guild: "300000000000000001", channel: "400000000000000001", dm: "400000000000000002"};
export const token = `${btoa(ids.app)}.fake.token`;

const bot = {id: ids.app, username: "SkinPeek", discriminator: "0001", avatar: null, bot: true};
const user = {id: ids.user, username: "tester", discriminator: "0", avatar: null};
const member = {user, roles: [], permissions: "8", joined_at: "2026-01-01T00:00:00Z", flags: 0};
const channel = {id: ids.channel, type: 0, guild_id: ids.guild, name: "test", position: 0, permission_overwrites: []};
const V2 = MessageFlags.IsComponentsV2;

export const flatten = (components = []) => components.flatMap(c => [c, ...flatten(c.components), ...flatten(c.accessory ? [c.accessory] : [])]);
export const textOf = (message) => flatten(message.components).filter(c => c.type === ComponentType.TextDisplay).map(c => c.content).join("\n");
export const buttonId = (message, start) => flatten(message.components).find(c => c.custom_id?.startsWith(start))?.custom_id;

// not only that the bot is thinking
export const isAnswered = (interaction) => Boolean(interaction.message && !(interaction.message.flags & MessageFlags.Loading));

export class FakeDiscord {
    commands = []; deploys = 0; emojis = []; sent = []; edited = []; dms = []; problems = [];
    rejectNext = null; // (body) => whether to reject this answer. it's only used once
    #interactions = new Map(); #nextId = 500000000000000000n; #seq = 0; #socket;

    async start() {
        this.server = http.createServer(async (req, res) => {
            const chunks = [];
            for await(const chunk of req) chunks.push(chunk);
            const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : {};
            const path = req.url.replace(/^\/api(\/v\d+)?/, "").split("?")[0];

            if(path === "/icon.png") return res.writeHead(200, {"content-type": "image/png"}).end(fs.readFileSync(new URL("../../assets/vp.png", import.meta.url)));

            if(path.startsWith("/webhooks/") && this.rejectNext?.(body)) {
                this.rejectNext = null;
                this.#interactions.get(path.split("/")[3]).rejected = true;
                return res.writeHead(400, {"content-type": "application/json"}).end(JSON.stringify({message: "Invalid Form Body", code: 50035}));
            }

            const result = this.#route(req.method, path, body);
            if(!result) this.problems.push(`unexpected request: ${req.method} ${path}`);
            res.writeHead(result ? 200 : 404, {"content-type": "application/json"}).end(JSON.stringify(result || {message: "Not found", code: 0}));
        });
        new WebSocketServer({server: this.server}).on("connection", socket => this.#connect(socket));

        this.server.listen(0, "127.0.0.1");
        await once(this.server, "listening");
        this.host = `127.0.0.1:${this.server.address().port}`;
    }

    stop() {
        this.server.close();
        this.server.closeAllConnections();
    }

    // sends an interaction to the bot and waits until isDone returns true for it
    async interact(type, data, {source, isDone = isAnswered, timeout, from} = {}) {
        const interaction = {source, followUps: [], edits: 0};
        const token = `token${this.#id()}`;
        this.#interactions.set(token, interaction);

        this.#dispatch("INTERACTION_CREATE", {
            id: this.#id(), application_id: ids.app, type, token, version: 1, data, message: source,
            guild_id: ids.guild, channel_id: ids.channel, channel, member: from ? {...member, user: {...user, id: from, username: "someone"}} : member, locale: "es-ES", guild_locale: "en-US",
            app_permissions: "8", entitlements: [], authorizing_integration_owners: {0: ids.guild}, context: 0, attachment_size_limit: 1e7
        });
        await waitFor(() => isDone(interaction), `an answer to ${JSON.stringify(data)}`, timeout);
        return interaction;
    }

    // sends a normal message, and returns the bot's reply
    async say(content) {
        const count = this.sent.length;
        this.#dispatch("MESSAGE_CREATE", {
            id: this.#id(), channel_id: ids.channel, guild_id: ids.guild, author: user, member, content, type: 0, timestamp: new Date().toISOString(),
            embeds: [], attachments: [], components: [], mentions: [bot], mention_roles: [], mention_everyone: false, pinned: false, tts: false, flags: 0
        });
        await waitFor(() => this.sent.length > count, `a reply to ${content}`);
        return this.sent[count].content;
    }

    command = (name, options = [], extra = {}) => this.interact(InteractionType.ApplicationCommand, {id: "1", name, type: 1, options, ...extra});
    // account buttons first show a loading message, then edit it
    click = (source, custom_id, isDone = i => i.edits > 0, timeout) => this.interact(InteractionType.MessageComponent, {custom_id, component_type: ComponentType.Button}, {source, isDone, timeout});
    select = (source, custom_id, value) => this.interact(InteractionType.MessageComponent, {custom_id, component_type: ComponentType.StringSelect, values: [value]}, {source});
    submit = (custom_id, field, value) => this.interact(InteractionType.ModalSubmit, {custom_id, components: [
        {type: ComponentType.Label, id: 1, component: {type: ComponentType.TextInput, id: 2, custom_id: field, value}}
    ]}, {isDone: i => i.followUps.length > 0 || i.message && !(i.message.flags & MessageFlags.Loading)});

    #id = () => String(++this.#nextId);
    #dispatch = (t, d) => this.#socket.send(JSON.stringify({op: 0, s: ++this.#seq, t, d}));

    #connect(socket) {
        this.#socket = socket;
        socket.send(JSON.stringify({op: 10, d: {heartbeat_interval: 40000}}));
        socket.on("message", raw => {
            const {op} = JSON.parse(raw);
            if(op === 1) socket.send(JSON.stringify({op: 11}));
            if(op !== 2) return;

            this.#dispatch("READY", {v: 10, user: bot, guilds: [{id: ids.guild, unavailable: true}], session_id: "s", resume_gateway_url: `ws://${this.host}`, application: {id: ids.app, flags: 0}});
            this.#dispatch("GUILD_CREATE", {
                id: ids.guild, name: "Test", owner_id: ids.user, channels: [channel], members: [{...member, user: bot}], member_count: 2,
                roles: [{id: ids.guild, name: "@everyone", permissions: "8", position: 0, color: 0, flags: 0}],
                emojis: [], stickers: [], threads: [], presences: [], voice_states: [], stage_instances: [], guild_scheduled_events: [],
                features: [], preferred_locale: "en-US", system_channel_flags: 0, joined_at: "2026-01-01T00:00:00Z"
            });
        });
    }

    #message = (data) => ({
        id: this.#id(), channel_id: ids.channel, author: bot, content: "", embeds: [], components: [], attachments: [], mentions: [], mention_roles: [],
        flags: 0, type: 0, pinned: false, tts: false, mention_everyone: false, timestamp: new Date().toISOString(), edited_timestamp: null, ...data
    });

    #route(method, path, body) {
        let match;
        if(path === "/gateway/bot") return {url: `ws://${this.host}`, shards: 1, session_start_limit: {total: 1000, remaining: 999, reset_after: 0, max_concurrency: 1}};

        if(path === `/applications/${ids.app}/commands`) {
            if(method === "PUT") {
                this.deploys++;
                this.commands = body.map(command => ({ // the defaults that the real Discord fills in
                    id: this.#id(), application_id: ids.app, version: "1", type: 1, description: "", nsfw: false, dm_permission: true, default_member_permissions: null,
                    name_localizations: null, description_localizations: null, integration_types: [0], contexts: null, ...command
                }));
            }
            return this.commands;
        }

        if(path === `/guilds/${ids.guild}/members/${ids.user}`) return member;

        if(path === `/applications/${ids.app}/emojis`) {
            if(method === "GET") return {items: this.emojis};
            const emoji = {id: this.#id(), name: body.name, roles: [], require_colons: true, managed: false, animated: false, available: true};
            this.emojis.push(emoji);
            return emoji;
        }

        if(match = path.match(/^\/interactions\/\d+\/(\w+)\/callback$/)) return this.#callback(this.#interactions.get(match[1]), body);

        if(match = path.match(/^\/webhooks\/\d+\/(\w+)/)) {
            const interaction = this.#interactions.get(match[1]);
            if(method === "PATCH") {
                this.#edit(interaction.message, body);
                interaction.edits++;
                return interaction.message;
            }
            this.#check(body, body.flags);
            const followUp = this.#message(body);
            interaction.followUps.push(followUp);
            if(interaction.message.flags & MessageFlags.Loading) {
                if(!interaction.rejected) this.problems.push("follow-up used to fill a deferred reply");
                interaction.message = followUp;
            }
            return followUp;
        }

        if(path === `/channels/${ids.channel}`) return channel;
        if(path === "/users/@me/channels") return {id: ids.dm, type: 1, recipients: [user]};
        if(path === `/channels/${ids.dm}/messages` && method === "POST") {
            const message = this.#message({...body, channel_id: ids.dm});
            this.dms.push(message);
            return message;
        }
        if(path === `/channels/${ids.channel}/messages` && method === "POST") {
            this.#check(body, body.flags);
            const message = this.#message(body);
            this.sent.push(message);
            return message;
        }
        if(path.startsWith(`/channels/${ids.channel}/messages/`) && method === "PATCH") {
            this.#check(body, body.flags);
            const message = this.#message(body);
            this.edited.push(message);
            return message;
        }
        if(match = path.match(/^\/users\/(\w+)$/)) return match[1] === ids.user ? user : bot;
    }

    #callback(interaction, {type, data = {}}) {
        if(type === InteractionResponseType.ApplicationCommandAutocompleteResult) interaction.choices = data.choices;
        if(type === InteractionResponseType.DeferredMessageUpdate) interaction.message = interaction.source;
        if(type === InteractionResponseType.Modal) interaction.message = this.#message({modal: data});
        if(type === InteractionResponseType.ChannelMessageWithSource) {
            this.#check(data, data.flags);
            interaction.message = this.#message(data);
        }
        if(type === InteractionResponseType.DeferredChannelMessageWithSource) {
            if(data.flags & V2) this.problems.push("the new layout can't be set when deferring");
            interaction.message = this.#message({flags: MessageFlags.Loading | data.flags});
        }
        if(type === InteractionResponseType.UpdateMessage) {
            this.#edit(interaction.source, data);
            interaction.message = interaction.source;
        }
        return {interaction: {id: "1", type: 2}, resource: {type, message: interaction.message}};
    }

    #edit(message, data) {
        const flags = (message.flags | data.flags) & ~MessageFlags.Loading;
        this.#check(data, flags);
        Object.assign(message, data, {flags});
    }

    // the rules that the real Discord enforces
    #check(data, flags = 0) {
        const all = flatten(data.components);
        const texts = all.filter(c => c.type === ComponentType.TextDisplay).map(c => c.content);
        const customIds = all.map(c => c.custom_id).filter(Boolean);
        const rules = {
            "duplicate custom ids": new Set(customIds).size < customIds.length,
            ...(flags & V2 ? {
                "content or embeds in a components v2 message": data.content || data.embeds?.length,
                "more than 40 components": all.length > 40,
                "more than 4000 characters": texts.join("").length > 4000,
                "empty text": texts.includes("")
            } : {
                "components v2 without the flag": data.components?.some(c => c.type !== ComponentType.ActionRow),
                "more than 5 rows": data.components?.length > 5,
                "more than 10 embeds": data.embeds?.length > 10
            })
        };
        for(const [rule, broken] of Object.entries(rules)) if(broken) this.problems.push(rule);
    }
}

export const waitFor = async (condition, what, timeout = 10_000) => {
    const deadline = Date.now() + timeout;
    while(!condition()) {
        if(Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
        await new Promise(resolve => setTimeout(resolve, 20));
    }
}
