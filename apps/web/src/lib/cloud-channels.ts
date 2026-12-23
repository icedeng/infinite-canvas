import type { ChannelAdapter } from "@infinite-canvas/workbench/services/channels/runtime";
import { platformPrefix, scriptCapabilities, type ChannelCatalog, type CloudChannels } from "@infinite-canvas/shared/wayvia";
import { ModelExecutionError } from "@infinite-canvas/shared/model-http";
import { canvasApi, CanvasApiError } from "./canvas-api";

let snapshot: CloudChannels | undefined;
export const channelRevision = (groupId?: string) => groupId?.startsWith(platformPrefix)
    ? snapshot?.platform.find(channel => channel.id === groupId)?.revision : snapshot?.revision;

function availableChannels({ channels, platform }: CloudChannels) {
    // SDK 需要绝对地址来构造请求，实际调用统一交由服务端选取上游和密钥。
    return [...channels, ...platform.map(({ id, name, models }) => ({
        id, name, baseUrl: `${location.origin}/api/canvas/models`,
        groups: [{ id, name: "平台提供", apiKey: "", hasApiKey: true,
            models: models.map(model => ({ ...model, capability: scriptCapabilities[model.scriptId] })) }],
    }))];
}
export const cloudChannels: ChannelAdapter = {
    catalog: signal => canvasApi<ChannelCatalog>("/channels/catalog",undefined,signal),
    get defaults() { return snapshot?.defaults; },
    async load() {
        try { snapshot = await canvasApi<CloudChannels>("/channels"); }
        catch (error) {
            if (error instanceof CanvasApiError && error.status === 404) return [];
            throw error;
        }
        return availableChannels(snapshot);
    },
    async save(channels) {
        const { useConfigStore } = await import("@workbench/stores/use-config-store");
        const { textModel, imageModel, audioModel, videoModel } = useConfigStore.getState().config;
        const personal = channels.filter(channel => !channel.id.startsWith(platformPrefix));
        const removeKeys = personal.flatMap(channel => channel.groups.filter(group =>
            !group.apiKey && group.hasApiKey === false && group.keyHint).map(group => group.id));
        snapshot = await canvasApi<CloudChannels>("/channels", {
            channels: personal, revision: channelRevision(), defaults: { textModel, imageModel, audioModel, videoModel }, removeKeys,
        });
        return availableChannels(snapshot);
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
