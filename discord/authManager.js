import {getAuthQueueItemStatus, Operations, queue2FACodeRedeem, queueUsernamePasswordLogin} from "../valorant/authQueue.js";
import {actionRow, answer, retryAuthButton, wait} from "../misc/util.js";
import {getUser} from "../valorant/auth.js";
import {authFailureMessage, basicEmbed, secondaryEmbed} from "./embed.js";
import {s} from "../misc/languages.js";
import config from "../misc/config.js";
import {MessageFlags} from "discord.js";

const failedOperations = new Map();

const storeOperation = operation => {
    operation.timer = setTimeout(() => failedOperations.delete(operation.c), config.loginRetryTimeout);
    operation.timer.unref();
    failedOperations.set(operation.c, operation);
}

const removeOperation = operation => {
    clearTimeout(operation.timer);
    failedOperations.delete(operation.c);
}

export const waitForAuthQueueResponse = async (queueResponse, pollRate=300) => {
    if(!queueResponse.inQueue) return queueResponse;
    while(true) {
        let response = await getAuthQueueItemStatus(queueResponse.c);
        if(response.processed) return response.result;
        await wait(pollRate);
    }
}

export const activeWaitForAuthQueueResponse = async (interaction, queueResponse, pollRate=config.loginQueuePollRate) => {
    // like the above, but edits the interaction to keep the user updated
    let replied = false;
    while(true) {
        let response = await getAuthQueueItemStatus(queueResponse.c);
        if(response.processed) return response.result;

        let embed;
        if(response.timestamp) embed = secondaryEmbed(s(interaction).error.QUEUE_WAIT.f({t: response.timestamp }));
        else embed = secondaryEmbed("Processing...");
        if(replied) await interaction.editReply({embeds: [embed]});
        else {
            await answer(interaction, {embeds: [embed]});
            replied = true;
        }

        await wait(pollRate);
    }
}

export const loginUsernamePassword = async (interaction, username, password) => {
    let login = await queueUsernamePasswordLogin(interaction.user.id, username, password);
    if(login.inQueue) login = await activeWaitForAuthQueueResponse(interaction, login);

    const user = getUser(interaction.user.id);
    if(login.success && user) {
        console.log(`${interaction.user.tag} logged in as ${user.username}`);
        await interaction.editReply({
            embeds: [basicEmbed(s(interaction).info.LOGGED_IN.f({u: user.username}, interaction, false))]
        });
    } else if(login.error) {
        console.error(`${interaction.user.tag} login error`);
        console.error(login.error);
        const index = generateOperationIndex();
        storeOperation({
            c: index,
            operation: Operations.USERNAME_PASSWORD,
            id: interaction.user.id,
            timestamp: Date.now(),
            username, password
        });

        await interaction.editReply({
            embeds: [basicEmbed(s(interaction).error.GENERIC_ERROR.f({e: login.error.message}))],
            components: [actionRow(retryAuthButton(interaction.user.id, index, s(interaction).info.AUTH_ERROR_RETRY))]
        });
    } else {
        console.log(`${interaction.user.tag} login error`);
        const {embeds} = authFailureMessage(interaction, login, s(interaction).error.INVALID_PASSWORD, true);
        await interaction.editReply({embeds});
    }
}

export const login2FA = async (interaction, code) => {
    let login = await queue2FACodeRedeem(interaction.user.id, code);
    if(login.inQueue) login = await waitForAuthQueueResponse(login);

    const user = getUser(interaction.user.id);
    if(login.success && user) {
        console.log(`${interaction.user.tag} logged in as ${user.username} with 2FA code`);
        await answer(interaction, {
            embeds: [basicEmbed(s(interaction).info.LOGGED_IN.f({u: user.username}, interaction, false))]
        });
    } else if(login.error) {
        console.error(`${interaction.user.tag} 2FA error`);
        console.error(login.error);
        const index = generateOperationIndex();
        storeOperation({
            c: index,
            operation: Operations.MFA,
            id: interaction.user.id,
            timestamp: Date.now(),
            code
        });

        await answer(interaction, {
            embeds: [basicEmbed(s(interaction).error.GENERIC_ERROR.f({e: login.error.message}))],
            components: [actionRow(retryAuthButton(interaction.user.id, index, s(interaction).info.AUTH_ERROR_RETRY))]
        });
    } else {
        console.log(`${interaction.user.tag} 2FA code failed`);
        await answer(interaction, authFailureMessage(interaction, login, s(interaction).error.INVALID_2FA, true));
    }
}

export const retryFailedOperation = async (interaction, index) => {
    const operation = failedOperations.get(index);
    if(operation && Date.now() - operation.timestamp >= config.loginRetryTimeout) removeOperation(operation);
    if(!failedOperations.has(index) || operation.id !== interaction.user.id) return await answer(interaction, {
        embeds: [basicEmbed(s(interaction).error.AUTH_ERROR_RETRY_EXPIRED)],
        flags: MessageFlags.Ephemeral
    });

    removeOperation(operation);
    switch(operation.operation) {
        case Operations.USERNAME_PASSWORD:
            await loginUsernamePassword(interaction, operation.username, operation.password);
            break;
        case Operations.MFA:
            await login2FA(interaction, operation.code);
            break;
    }
}

export const cleanupFailedOperations = () => {
    for(const operation of failedOperations.values()) {
        if(Date.now() - operation.timestamp >= config.loginRetryTimeout) removeOperation(operation);
    }
}

const generateOperationIndex = () => {
    let index = Math.floor(Math.random() * 100000);
    while(failedOperations.has(index)) index = Math.floor(Math.random() * 100000);
    return index;
}
