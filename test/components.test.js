import test from "node:test";
import assert from "node:assert/strict";
import {ComponentType, MessageFlags, MessageFlagsBitField} from "discord.js";
import {editButton, matchLayout, toComponentsV2} from "../discord/components.js";

const skin = (n) => ({title: `Skin ${n}`, description: "1775", color: n, thumbnail: {url: `https://media.valorant-api.com/weaponskinlevels/${n}/displayicon.png`}});
const count = (components) => components.reduce((n, c) => n + 1 + count(c.components || []) + (c.accessory ? 1 : 0), 0);
const texts = (components) => components.flatMap(c => c.type === ComponentType.TextDisplay ? [c.content] : texts(c.components || []));

test("each skin gets its own container with a large image", () => {
    const {flags, components, allowedMentions} = toComponentsV2({embeds: [skin(1), skin(2)]});
    assert.equal(flags, MessageFlags.IsComponentsV2);
    assert.deepEqual(components.map(c => c.accent_color), [1, 2]);
    assert.equal(components[0].components[1].type, ComponentType.MediaGallery);
    assert.deepEqual(allowedMentions, {parse: []});
});

test("large messages stay within Discord's limits", () => {
    const {components} = toComponentsV2({embeds: Array.from({length: 15}, (_, n) => ({...skin(n), description: "x".repeat(500)}))});
    assert.ok(count(components) <= 40);
    assert.ok(texts(components).join("").length <= 4000);
    assert.ok(texts(components).every(text => text.length > 0));
});

test("a message keeps the layout it was sent with", () => {
    const message = {embeds: [skin(1)], components: [], flags: MessageFlags.Ephemeral};
    const classic = matchLayout({flags: new MessageFlagsBitField()}, message);
    assert.deepEqual(classic, {embeds: message.embeds, components: []});

    const v2 = matchLayout({flags: new MessageFlagsBitField(MessageFlags.IsComponentsV2)}, message);
    assert.equal(v2.flags, MessageFlags.IsComponentsV2);
    assert.equal(v2.embeds, undefined);
});

test("editing a button doesn't modify the cached message", () => {
    const data = {type: ComponentType.ActionRow, components: [{type: ComponentType.Button, custom_id: "a", label: "A"}]};
    const [row] = editButton({components: [{toJSON: () => data}]}, "a", {disabled: true});
    assert.equal(row.components[0].disabled, true);
    assert.equal(data.components[0].disabled, undefined);
});
