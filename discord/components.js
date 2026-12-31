import {ButtonStyle, ComponentType, MessageFlags} from "discord.js";

/* The bot builds its messages as embeds. This file turns them into Discord's newer "components v2" layout, where
 * skins are shown as large images. Rules that Discord enforces for these messages:
 *  - no content or embeds, everything is a component
 *  - at most 40 components (nested ones count) and 4000 characters of text
 *  - a message can't be switched back to embeds once it uses this layout
 * Docs: https://docs.discord.com/developers/components/reference
 */
const MAX_COMPONENTS = 40;
const MAX_TEXT = 4000;

export const toComponentsV2 = ({content, embeds=[], components, allowedMentions}) => {
    const rows = (components || []).map(toJSON);
    const blocks = embeds.map(toJSON).map(embed => ({color: embed.color, components: embedComponents(embed)}));

    // one container per embed, so that each skin keeps its rarity color
    let containers = blocks.map(({color, components}) => container(components, color));
    if(blocks.length > 1 && countComponents([...containers, ...rows]) + (content ? 1 : 0) > MAX_COMPONENTS)
        containers = [container(blocks.flatMap(block => block.components), blocks[0].color)];

    const message = [...containers, ...rows];
    if(content) message.unshift(text(content));
    trimText(message);

    return {
        flags: MessageFlags.IsComponentsV2,
        components: message,
        // unlike in embeds, mentions in these messages ping people unless told otherwise
        allowedMentions: allowedMentions || {parse: []}
    };
}

// reply to a deferred interaction using the new layout (the flag isn't allowed when deferring, only when editing)
export const replyWithComponents = async (interaction, message) => await interaction.editReply(toComponentsV2(message));

// a message can't change layout when edited, so use the one it already has
export const matchLayout = (existingMessage, message) => {
    if(existingMessage.flags.has(MessageFlags.IsComponentsV2)) return toComponentsV2(message);

    const {flags, ...edit} = message; // a message can't become ephemeral after it was sent
    return edit;
}

// returns the components of a message, after editing the button that has that custom id
export const editButton = (message, customId, changes) => {
    const edit = (component) => {
        if(component.custom_id === customId) Object.assign(component, changes);
        component.components?.forEach(edit);
        return component;
    }

    // the changes must not modify the message that discord.js has cached
    return message.components.map(component => edit(structuredClone(component.toJSON())));
}

export const loadingButton = (label) => ({label, style: ButtonStyle.Primary, disabled: true, emoji: {name: '⏳'}});

export const mediaMessage = (title, url) => ({
    flags: [MessageFlags.IsComponentsV2, MessageFlags.Ephemeral],
    components: [text(`**${title}**`), gallery(url)]
});

const embedComponents = (embed) => {
    const lines = [];
    if(embed.author?.name) lines.push(`**${embed.author.name}**`);
    if(embed.title) lines.push(`### ${embed.title}`);
    if(embed.description) lines.push(embed.description);
    for(const field of embed.fields || []) lines.push(`**${field.name}**\n${field.value}`);
    if(embed.footer?.text) lines.push(`-# ${embed.footer.text}`);

    const content = text(lines.join('\n') || "\u200b");
    const thumbnail = embed.thumbnail?.url;
    const components = [];

    if(!thumbnail) components.push(content);
    else if(isWeaponImage(thumbnail)) components.push(content, gallery(thumbnail));
    else components.push({type: ComponentType.Section, components: [content], accessory: {type: ComponentType.Thumbnail, media: {url: thumbnail}}});

    if(embed.image?.url) components.push(gallery(embed.image.url));

    return components;
}

// thumbnails are square, which doesn't suit weapons: these are very wide
const isWeaponImage = (url) => url.includes("/weaponskin");

const text = (content) => ({type: ComponentType.TextDisplay, content});
const gallery = (url) => ({type: ComponentType.MediaGallery, items: [{media: {url}}]});
const container = (components, color) => ({
    type: ComponentType.Container,
    components,
    ...(typeof color === "number" && {accent_color: color})
});

const toJSON = (data) => typeof data.toJSON === "function" ? data.toJSON() : data;

const countComponents = (components) => components.reduce((total, component) =>
    total + 1 + countComponents(component.components || []) + (component.accessory ? 1 : 0), 0);

// shortens the last texts if there are too many, leaving at least one character in each since they can't be empty
const trimText = (components) => {
    const texts = findTexts(components);
    let remaining = MAX_TEXT;
    texts.forEach((text, i) => {
        const allowed = remaining - (texts.length - i - 1);
        if(text.content.length > allowed) text.content = text.content.slice(0, allowed - 1) + "…";
        remaining -= text.content.length;
    });
}

const findTexts = (components) => components.flatMap(component =>
    component.type === ComponentType.TextDisplay ? [component] : findTexts(component.components || []));
