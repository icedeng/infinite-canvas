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
    standard: "标准 JSON", freestylefly: "Freestylefly JSON", opennana: "OpenNana JSON", chat: "prompts.chat API", community: "社区图片 JSON",
    claw: "ClawLabs 参数模板", goodcase: "LearnPrompt 视频案例", zerolu: "ZeroLu 视频案例", videoHub: "天机分镜 JSONL 目录",
    evolink: "EvoLink 中文案例目录", youmind: "YouMind 中文 Markdown", andy: "AndyImage 模板",
};
export const promptKinds = { IMAGE: "图片", VIDEO: "视频", AUDIO: "音频", TEXT: "文本", STRUCTURED: "结构化" };
export const promptIntervals = [0, 30, 60, 360, 1440] as const;
const link = z.string().trim().url().regex(/^https:\/\//i);
export const platformSource = z.object({
    id: z.string().trim().regex(/^[a-z0-9][a-z0-9_-]*$/), name: z.string().trim().min(1).refine(value => value !== "all"),
    url: link, homepage: link, format: z.enum(Object.keys(promptFormats) as [keyof typeof promptFormats, ...(keyof typeof promptFormats)[]]), kind: z.enum(["IMAGE", "VIDEO", "AUDIO", "TEXT", "STRUCTURED"]),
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

const raw = "https://raw.githubusercontent.com/";
const youmind = "YouMind OpenLab · CC BY 4.0 · 提取自中文 README · https://creativecommons.org/licenses/by/4.0/";
type ExternalSource = Pick<PlatformSource, "id" | "format" | "name" | "url" | "homepage" | "license"> &
    Partial<Pick<PlatformSource, "kind" | "enabled" | "interval">>;
const external: ExternalSource[] = [
    { id: "original-freestylefly", format: "freestylefly", name: "Freestylefly 原仓库", homepage: "https://github.com/freestylefly/awesome-gpt-image-2",
        url: `${raw}freestylefly/awesome-gpt-image-2/main/data/cases.json`, license: "MIT，第三方作品参见原作者声明" },
    { id: "original-youmind", format: "youmind", name: "YouMind 中文原仓库", homepage: "https://github.com/YouMind-OpenLab/awesome-gpt-image-2",
        url: `${raw}YouMind-OpenLab/awesome-gpt-image-2/main/README_zh.md`, license: youmind },
    { id: "original-evolink", format: "evolink", name: "EvoLink GPT Image 2", homepage: "https://github.com/Evolink-AI/awesome-gpt-image-2-API-Prompts",
        url: `${raw}Evolink-AI/awesome-gpt-image-2-API-Prompts/main/cases/`, license: "CC0，第三方作品参见原作者声明" },
    { id: "original-opennana", format: "opennana", name: "OpenNana 公开合集", homepage: "https://github.com/songguoxs/gpt4o-image-prompts",
        url: `${raw}songguoxs/gpt4o-image-prompts/master/data/prompts.json`, license: "待核对公开合集及示例图分发授权", enabled: false, interval: 0 },
    { id: "original-chat", format: "chat", kind: "IMAGE", name: "prompts.chat 图片提示词", homepage: "https://prompts.chat/prompts",
        url: "https://prompts.chat/api/prompts", license: "CC0 1.0，保留平台作者署名" },
    { id: "original-andy", format: "andy", name: "AndyImage 原创模板", homepage: "https://aipmandy.github.io/andy-image/",
        url: `${raw}AIPMAndy/AndyImage/main/prompts/gpt-image-2/README.md`, license: "MIT · Copyright (c) 2024 Andy" },
    ...(["VIDEO", "AUDIO", "TEXT", "STRUCTURED"] as const).map(kind => ({
        id: `original-chat-${kind.toLowerCase()}`, format: "chat" as const, kind, name: `prompts.chat ${promptKinds[kind]}提示词`,
        homepage: "https://prompts.chat/prompts", url: "https://prompts.chat/api/prompts", license: "CC0 1.0，保留平台作者署名",
    })),
    { id: "imgedify-nano-banana-pro", format: "community", name: "ImgEdify Nano Banana Pro", homepage: "https://github.com/ImgEdify/awesome-nano-banana-pro-prompts",
        url: `${raw}ImgEdify/awesome-nano-banana-pro-prompts/main/data/prompts.json`, license: "MIT · Copyright (c) 2026 ImgEdify，作品归原作者" },
    { id: "meigen-trending", format: "community", name: "MeiGen NanoBanana 热门提示词", homepage: "https://github.com/jau123/nanobanana-trending-prompts",
        url: `${raw}jau123/nanobanana-trending-prompts/main/prompts/prompts.json`, license: "MeiGen.ai · CC BY 4.0 · 按类别生成标题 · https://creativecommons.org/licenses/by/4.0/" },
    { id: "image-prompt-hub", format: "community", name: "ImagePromptHub 多源图库", homepage: "https://github.com/Sxuan-Coder/ImagePromptHub",
        url: `${raw}Sxuan-Coder/ImagePromptHub/main/src/data/prompts.json`, license: "图片与提示词归原作者，参见各出处" },
    { id: "claw-verified", format: "claw", name: "ClawLabs 参数化生图模板", homepage: "https://github.com/ClawLabsAI/awesome-verified-text-to-image-prompts",
        url: `${raw}ClawLabsAI/awesome-verified-text-to-image-prompts/main/prompts.json`, license: "ClawLabsAI · MIT，原素材参见作者声明" },
    { id: "youmind-banana-zh", format: "youmind", name: "YouMind Nano Banana Pro 中文原仓库", homepage: "https://github.com/YouMind-OpenLab/awesome-nano-banana-pro-prompts",
        url: `${raw}YouMind-OpenLab/awesome-nano-banana-pro-prompts/main/README_zh.md`, license: youmind },
    { id: "youmind-seedance-zh", format: "youmind", kind: "VIDEO", name: "YouMind Seedance 2.0 中文", homepage: "https://github.com/YouMind-OpenLab/awesome-seedance-2-prompts",
        url: `${raw}YouMind-OpenLab/awesome-seedance-2-prompts/main/README_zh.md`, license: youmind },
    { id: "learnprompt-seedance", format: "goodcase", kind: "VIDEO", name: "LearnPrompt Seedance 案例", homepage: "https://github.com/LearnPrompt/awesome-seedance",
        url: `${raw}LearnPrompt/awesome-seedance/main/data/cases.json`, license: "awesome-seedance / goodcase.ai · 合集整理 CC BY 4.0 · https://creativecommons.org/licenses/by/4.0/ · 作品归原作者" },
    { id: "zerolu-seedance", format: "zerolu", kind: "VIDEO", name: "ZeroLu Seedance 中文", homepage: "https://github.com/ZeroLu/awesome-seedance",
        url: `${raw}ZeroLu/awesome-seedance/main/README-zh.md`, license: "MIT · Copyright (c) 2026 ZeroLu，作品归原作者" },
    { id: "video-prompt-hub", format: "videoHub", kind: "VIDEO", name: "天机 · 漫剧与真人分镜", homepage: "https://github.com/fatedawn/ai-video-prompt-hub",
        url: "https://api.github.com/repos/fatedawn/ai-video-prompt-hub/contents/data/prompts", license: "天机整理 · 逐条保留上游许可与署名，作品归原作者" },
];
export const externalPresets: PlatformSource[] = external.map((item, index) => ({
    kind: "IMAGE", enabled: true, subscribed: item.enabled ?? true, interval: 1440, ...item,
    order: platformPresets.length + index, groups: [],
}));
