import {getAuthQueueItemStatus} from "../valorant/authQueue.js";
import {wait} from "../misc/util.js";

export const waitForAuthQueueResponse = async (queueResponse, pollRate=300) => {
    if(!queueResponse.inQueue) return queueResponse;
    while(true) {
        let response = await getAuthQueueItemStatus(queueResponse.c);
        if(response.processed) return response.result;
        await wait(pollRate);
    }
}
