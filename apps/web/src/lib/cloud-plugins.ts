import type { InstalledPlugin, PluginAdapter } from "@infinite-canvas/shared/plugins";
import { canvasApi } from "./canvas-api";

let enabled: InstalledPlugin[] = [];
export function editorGeneration(id:string) {
    return enabled.find(item => item.package.infiniteCanvas.id === id)?.clientFiles?.generation;
}
export function pluginGeneration(id:string) {
    const generation = editorGeneration(id);
    if (!generation) throw new Error("插件尚未开放");
    return generation;
}
export const cloudPlugins: Pick<PluginAdapter,"list"|"source"|"clientBase"> = {
    async list() {
        enabled = await canvasApi<InstalledPlugin[]>("/plugins");
        return enabled;
    },
    clientBase: (record,instance) => `/api/canvas/plugins/${record.clientFiles!.generation}/${instance}/`,
    source: async () => { throw new Error("仅加载部署清单内的模块"); },
};
