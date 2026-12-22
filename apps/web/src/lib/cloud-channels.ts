import type { ChannelAdapter } from "@infinite-canvas/workbench/services/channels/runtime";
import type { ChannelCatalog, CloudChannels } from "@infinite-canvas/shared/wayvia";
import { ModelExecutionError } from "@infinite-canvas/shared/model-http";
import { canvasApi, CanvasApiError } from "./canvas-api";

let snapshot: CloudChannels | undefined;
export const channelRevision = () => snapshot?.revision;
export const cloudChannels: ChannelAdapter = {
    catalog: signal => canvasApi<ChannelCatalog>("/channels/catalog",undefined,signal),
    get defaults() { return snapshot?.defaults; },
    async load() {
        try { snapshot = await canvasApi<CloudChannels>("/channels"); }
        catch (error) {
            if (error instanceof CanvasApiError && error.status === 404) return [];
            throw error;
        }
        return snapshot.channels;
    },
    async save(channels) {
        const { useConfigStore } = await import("@workbench/stores/use-config-store");
        const { textModel, imageModel, audioModel, videoModel } = useConfigStore.getState().config;
        const removeKeys = channels.flatMap(channel => channel.groups.filter(group =>
            !group.apiKey && group.hasApiKey === false && group.keyHint).map(group => group.id));
        snapshot = await canvasApi<CloudChannels>("/channels", {
            channels, revision: channelRevision(), defaults: { textModel, imageModel, audioModel, videoModel }, removeKeys,
        });
        return snapshot.channels;
    },
    async listModels(_channel, group, format, signal) {
        try { return await canvasApi<string[]>("/channels/models", { groupId: group.id, revision: channelRevision(), format }, signal); }
        catch (error) {
            signal?.throwIfAborted();
            if (error instanceof CanvasApiError) throw new ModelExecutionError("MODEL_LIST_FAILED", error.message);
            throw new ModelExecutionError("MODEL_LIST_CONNECTION");
        }
    },
};
