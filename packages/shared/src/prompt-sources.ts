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

export const promptFormats = {
    standard: "标准 JSON", freestylefly: "Freestylefly JSON", opennana: "OpenNana JSON", chat: "prompts.chat API",
    evolink: "EvoLink 中文案例目录", youmind: "YouMind 中文 Markdown", andy: "AndyImage 模板",
};
export const promptKinds = { IMAGE: "图片", VIDEO: "视频", AUDIO: "音频", TEXT: "文本", STRUCTURED: "结构化" };
export const promptIntervals = [0, 30, 60, 360, 1440] as const;
const link = z.string().trim().url().regex(/^https:\/\//i);
export const platformSource = z.object({
    id: z.string().trim().regex(/^[a-z0-9][a-z0-9_-]*$/), name: z.string().trim().min(1).refine(value => value !== "all"),
    url: link, homepage: link, format: z.enum(["standard", "freestylefly", "opennana", "chat", "evolink", "youmind", "andy"]), kind: z.enum(["IMAGE", "VIDEO", "AUDIO", "TEXT", "STRUCTURED"]),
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

// 原始数据源由管理员核对分发许可后启用，避免与标准合集同时默认订阅。
const raw = "https://raw.githubusercontent.com/";
const external: Pick<PlatformSource, "format" | "name" | "url" | "homepage" | "license">[] = [
    { format: "freestylefly", name: "Freestylefly 原仓库", homepage: "https://github.com/freestylefly/awesome-gpt-image-2",
        url: `${raw}freestylefly/awesome-gpt-image-2/main/data/cases.json`, license: "MIT，第三方作品参见原作者声明" },
    { format: "youmind", name: "YouMind 中文原仓库", homepage: "https://github.com/YouMind-OpenLab/awesome-gpt-image-2",
        url: `${raw}YouMind-OpenLab/awesome-gpt-image-2/main/README_zh.md`, license: "CC BY 4.0" },
    { format: "evolink", name: "EvoLink GPT Image 2", homepage: "https://github.com/Evolink-AI/awesome-gpt-image-2-API-Prompts",
        url: `${raw}Evolink-AI/awesome-gpt-image-2-API-Prompts/main/cases/`, license: "CC0，第三方作品参见原作者声明" },
    { format: "opennana", name: "OpenNana 公开合集", homepage: "https://github.com/songguoxs/gpt4o-image-prompts",
        url: `${raw}songguoxs/gpt4o-image-prompts/master/data/prompts.json`, license: "待核对公开合集及示例图分发授权" },
    { format: "chat", name: "prompts.chat", homepage: "https://prompts.chat/prompts",
        url: "https://prompts.chat/api/prompts", license: "参见 prompts.chat 及原作者声明" },
    { format: "andy", name: "AndyImage 原创模板", homepage: "https://aipmandy.github.io/andy-image/",
        url: `${raw}AIPMAndy/AndyImage/main/prompts/gpt-image-2/README.md`, license: "MIT · Copyright (c) 2024 Andy" },
];
export const externalPresets: PlatformSource[] = external.map((item, index) => ({
    ...item, id: `original-${item.format}`, kind: "IMAGE", order: platformPresets.length + index, enabled: false,
    subscribed: false, interval: 0, groups: [],
}));
