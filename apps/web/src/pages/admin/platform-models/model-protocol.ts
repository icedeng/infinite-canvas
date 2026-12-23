import { scriptCapabilities, type PlatformChannel } from "@infinite-canvas/shared/wayvia";
import { guessCapability } from "@workbench/lib/model-utils";

type Model = PlatformChannel["models"][number];
export type DraftModel = Model & { manual?: boolean };

export function suggestedScript(name: string): Model["scriptId"] {
    const capability = guessCapability(name.trim());
    return `openai-${capability}`;
}

export function protocolMismatch(model: Model) {
    const suggested = suggestedScript(model.name);
    // 未知名称会默认归为文本，不据此否定网关自定义的媒体映射。
    if (suggested === "openai-text" && !/(?:^|\/)(?:gpt-\d|o[134](?:-|$))/i.test(model.name.trim())) return false;
    return scriptCapabilities[suggested] !== scriptCapabilities[model.scriptId];
}

export function renameModel(model: DraftModel, name: string): DraftModel {
    if (name.trim() && (model.manual || model.name.trim() === name.trim())) return { ...model, name };
    return { name, scriptId: suggestedScript(name) };
}

export function addModels(models: DraftModel[], names: string[]): DraftModel[] {
    const current = models.filter(model => model.name.trim());
    const existing = new Set(current.map(model => model.name.trim()));
    const added = names.filter(name => !existing.has(name)).map(name => ({ name, scriptId: suggestedScript(name) }));
    return [...current, ...added];
}
