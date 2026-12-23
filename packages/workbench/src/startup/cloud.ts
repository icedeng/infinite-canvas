import type { StorageAdapter } from "@infinite-canvas/shared/storage";
import { initializeStorage } from "../services/storage/runtime";
import { initializeStorageInspection } from "../services/storage-inspection/runtime";
import { initializeChannels, type ChannelAdapter } from "../services/channels/runtime";
import { initializeModels } from "../services/api/models/runtime";
import type { ModelAdapter } from "../services/api/models/types";
import { initializeNetwork } from "../services/network/runtime";
import { initializeWorkspaceConfig } from "../services/workspace-config/runtime";
import { initializePlugins } from "../services/plugins/runtime";
import type { PluginAdapter } from "@infinite-canvas/shared/plugins";

const unavailable = async (): Promise<never> => { throw new Error("云端工作台暂未开放此功能"); };

export async function startCloud(storage: StorageAdapter, channels: ChannelAdapter, models: ModelAdapter, plugins?: Pick<PluginAdapter,"list"|"source"|"clientBase">) {
    initializeStorage(storage);
    initializeStorageInspection({
        usage: unavailable, entries: unavailable, read: unavailable, references: unavailable, cleanup: unavailable,
        preview: key => storage.previews.getItem<Blob>(key),
    });
    initializeWorkspaceConfig({ load: async () => null, save: unavailable, update: unavailable });
    initializeNetwork({ kind: "cloud", url: url => url });
    initializeChannels(channels);
    initializePlugins({
        list: async () => [], config: unavailable, index: unavailable, configure: unavailable,
        install: unavailable, inspectPackage: unavailable, installPackage: unavailable,
        remove: unavailable, enable: unavailable, source: unavailable, asset: unavailable,
        ...plugins,
    });
    const { loadChannelConfig } = await import("../stores/use-config-store");
    await loadChannelConfig();
    initializeModels(plugins ? (await import("../services/api/models/observe")).observeModels(models) : models);
}
