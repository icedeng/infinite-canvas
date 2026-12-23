import { z } from "zod";

const PROMPT_REGISTRY_SOURCE_BASE = "https://raw.githubusercontent.com/yukkcat/image-prompts/main/dist/sources";

export const DEFAULT_PROMPT_SOURCES = [
    registrySource("banana-prompt-quicker", "Banana Prompt Quicker", "https://glidea.github.io/banana-prompt-quicker/"),
    registrySource("davidwu-gpt-image2-prompts", "DavidWu GPT Image 2", "https://github.com/davidwuw0811-boop/awesome-gpt-image2-prompts"),
    registrySource("freestylefly-gpt-image-2", "Freestylefly GPT Image 2", "https://github.com/freestylefly/awesome-gpt-image-2"),
    registrySource("awesome-gpt-image", "Awesome GPT Image", "https://github.com/ZeroLu/awesome-gpt-image"),
    registrySource("awesome-gpt4o-image-prompts", "Awesome GPT-4o", "https://github.com/ImgEdify/Awesome-GPT4o-Image-Prompts"),
    registrySource("youmind-gpt-image-2", "YouMind GPT Image 2", "https://github.com/YouMind-OpenLab/awesome-gpt-image-2"),
    registrySource("youmind-nano-banana-pro", "YouMind Nano Banana Pro", "https://github.com/YouMind-OpenLab/awesome-nano-banana-pro-prompts"),
];

function registrySource(id: string, name: string, homepage: string) {
    return { id, name, url: `${PROMPT_REGISTRY_SOURCE_BASE}/${id}.json`, homepage, enabled: true, builtIn: true };
}

export const promptFormats = { standard: "标准 JSON" };
export const promptKinds = { IMAGE: "图片", VIDEO: "视频", AUDIO: "音频", TEXT: "文本", STRUCTURED: "结构化" };
export const promptIntervals = [0, 30, 60, 360, 1440] as const;
const link = z.string().trim().url().regex(/^https:\/\//i);
export const platformSource = z.object({
    id: z.string().trim().regex(/^[a-z0-9][a-z0-9_-]*$/), name: z.string().trim().min(1).refine(value => value !== "all"),
    url: link, homepage: link, format: z.enum(["standard"]), kind: z.enum(["IMAGE", "VIDEO", "AUDIO", "TEXT", "STRUCTURED"]),
    license: z.string().trim().min(1), enabled: z.boolean(), subscribed: z.boolean(), order: z.number().int(),
    groups: z.array(z.string().uuid()), interval: z.number().refine(value => promptIntervals.some(minutes => minutes === value)),
}).strict();
export type PlatformSource = z.infer<typeof platformSource>;
export type SourceEntry = { source: PlatformSource; version: number; status?: SourceStatus };
export type SourceDirectory = { entries: SourceEntry[]; groups: { id: string; name: string }[] };
export type PublishedSource = Pick<PlatformSource, "id" | "name" | "homepage" | "subscribed"> & SourceStatus;
export const platformPresets: PlatformSource[] = DEFAULT_PROMPT_SOURCES.map(({ id, name, homepage, url }, order) => ({
    id, name, homepage, url, order, enabled: true, subscribed: true, groups: [], format: "standard", kind: "IMAGE",
    interval: 30, license: id.startsWith("youmind-") ? "CC BY 4.0" : "参见原项目及作者声明",
}));
export type SyncRecord = { sourceId: string; count: number; added: number; changed: number; error: string; at: string };
export type SourceStatus = { count: number; lastSuccessAt: string | null; lastError: string };
