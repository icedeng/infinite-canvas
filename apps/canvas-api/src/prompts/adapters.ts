import { marked, type Token, type Tokens } from "marked";
import { parseFragment, type DefaultTreeAdapterMap } from "parse5";
import { z } from "zod";
import type { PlatformSource } from "@infinite-canvas/shared/prompt-sources";
import { ApiError } from "../session.js";

type Load = (url: URL, signal: AbortSignal) => Promise<string>;
const invalid = () => new ApiError(422, "公开数据格式不匹配，未更新原有内容");
const images = (values: string[], base: URL) => values.map(value => new URL(value.replace(/^\//, ""), base).href);
const strings = z.array(z.string()).nullish();
const identity = z.union([z.string(), z.number()]);
const fly = z.object({ cases: z.array(z.object({
    id: identity, title: z.string(), prompt: z.string(), image: z.string().nullish(), sourceLabel: z.string().nullish(),
    sourceUrl: z.string().nullish(), githubUrl: z.string().nullish(), category: z.string().nullish(), styles: strings, scenes: strings,
})) });
const nana = z.object({ items: z.array(z.object({
    id: identity, title: z.string(), prompts: z.array(z.string()), images: strings, tags: strings,
    source: z.object({ name: z.string().nullish(), url: z.string().nullish() }).nullish(), model: z.string().nullish(),
    description: z.string().nullish(),
})) });
const chat = z.object({ page: z.number().int().positive(), totalPages: z.number().int().nonnegative(), prompts: z.array(z.object({
    id: z.string(), title: z.string(), content: z.string(), type: z.string(), slug: z.string(), description: z.string().nullish(),
    mediaUrl: z.string().nullish(), author: z.object({ name: z.string().nullish(), username: z.string() }),
    tags: z.array(z.object({ tag: z.object({ name: z.string() }) })), createdAt: z.string(), updatedAt: z.string(),
})) });
const community = z.array(z.object({
    id: identity, title: z.string().optional(), prompt: z.string(), author: z.string().optional(),
    source_url: z.string().optional(), source: z.string().optional(), tags: strings, categories: strings,
    category: z.string().optional(), nativeCategory: z.string().optional(), nativeCategoryCn: z.string().optional(),
    style: z.string().optional(), date: z.string().optional(), model: z.string().optional(), created_at: z.string().optional(),
    images: strings, image: z.string().optional(), language: z.string().optional(), description: z.string().nullish(), note: z.string().optional(),
}));
const claw = z.object({ prompts: z.array(z.object({
    slug: z.string(), title: z.string(), description: z.string(), prompt: z.string(), category: z.string(), styles: strings,
    credit: z.object({ prompt_by: z.string().nullable(), source: z.string().nullable() }),
})) });
const goodcase = z.object({ cases: z.array(z.object({
    slug: z.string(), title: z.string(), promptFull: z.string(), creator: z.string(), sourceUrl: z.string(),
    sourcePublishedAt: z.string().nullish(), posterUrl: z.string().nullish(), tags: strings, models: strings, contentLocale: z.string(),
})) });
const hubRow = z.object({
    id: z.string(), title: z.string(), prompt: z.string(), tags: strings, model: z.string(), language: z.string(),
    original_author: z.string(), original_post_url: z.string().nullish(), source_url: z.string(), source_repo: z.string(), license: z.string(),
});

async function videoHub(url: URL, signal: AbortSignal, load: Load, preview: boolean) {
    const files = z.array(z.object({ name: z.string(), size: z.number(), download_url: z.string().nullable() })).parse(JSON.parse(await load(url, signal)));
    const parts = files.filter(file => /^part-\d+\.jsonl$/.test(file.name));
    const items = [];
    for (const file of parts) {
        if (!file.download_url) throw invalid();
        const path = new URL(file.download_url);
        if (path.origin !== "https://raw.githubusercontent.com" || !path.pathname.endsWith(`/${file.name}`)) throw invalid();
        const data = await load(path, signal);
        if (Buffer.byteLength(data) !== file.size) throw invalid();
        for (const line of data.split("\n")) {
            if (!line.trim()) continue;
            const row = hubRow.parse(JSON.parse(line));
            // 尊重上游只保留标题和链接的审核结果，不读取其他语言版本填补正文。
            if (!row.prompt.trim()) continue;
            items.push({ id: row.id, title: row.title, prompt: row.prompt, tags: [...new Set([row.model, ...(row.tags ?? [])])], language: row.language,
                author: row.original_author, sourceUrl: row.original_post_url || row.source_url,
                description: `${row.source_repo} · ${row.license} · ${row.source_url}` });
        }
        if (preview && items.length) break;
    }
    return items;
}

async function chatItems(source: PlatformSource, signal: AbortSignal, load: Load, preview: boolean) {
    const url = new URL(source.url);
    url.searchParams.set("type", source.kind);
    const items = [];
    let pages = 1;
    for (let page = 1; page <= pages; page++) {
        url.searchParams.set("page", String(page));
        const data = chat.parse(JSON.parse(await load(url, signal)));
        if (data.page !== page || !data.prompts.length) throw invalid();
        if (page === 1 && !preview) pages = data.totalPages;
        for (const item of data.prompts) {
            if (item.type !== source.kind) throw invalid();
            items.push({ id: item.id, title: item.title, description: item.description, prompt: item.content,
                coverUrl: item.type === "IMAGE" ? item.mediaUrl : "", author: item.author.name || item.author.username,
                sourceUrl: new URL(`/prompts/${encodeURIComponent(item.id)}-${encodeURIComponent(item.slug)}`, url).href,
                tags: item.tags.map(row => row.tag.name), createdAt: item.createdAt, updatedAt: item.updatedAt });
        }
    }
    return items;
}

function htmlImages(html: string) {
    const links: string[] = [];
    function walk(node: DefaultTreeAdapterMap["node"]) {
        if ("tagName" in node && node.tagName === "img") {
            const src = node.attrs.find(attr => attr.name === "src")?.value;
            if (src) links.push(src);
        }
        if ("childNodes" in node) node.childNodes.forEach(walk);
    }
    walk(parseFragment(html));
    return links;
}

// 只取案例标题下的代码块，不把目录、导航链接或说明当作提示词。
function markdownCases(markdown: string, format: PlatformSource["format"], category: string, model = "gpt-image-2") {
    const items: { id: string; title: string; prompt: string; description?: string; referenceImageUrls: string[]; tags: string[]; imageModel: string; author?: string; sourceUrl?: string }[] = [];
    // 部分分类把新案例插进旧代码块，按案例分段，避免将其他作者的示例嵌入正文。
    const tokens = format === "evolink" ? markdown.split(/(?=^### Case \d+:)/m).flatMap(part => marked.lexer(part)) : marked.lexer(markdown);
    let section: Token[] = [];
    let group = category;
    function collect() {
        const [heading] = section;
        if (heading?.type !== "heading") return;
        const body = section.map(token => token.raw).join("");
        if (format === "zerolu") {
            const name = heading.text.match(/^\d+\.\d+\.\s*(.+)/)?.[1];
            if (!name) return;
            const credit = body.match(/\*来源：(.+?)\s+-\s+\[[^\]]+\]\(([^)]+)\)/);
            const codes = section.filter((token): token is Tokens.Code => token.type === "code" && !!token.text.trim());
            codes.forEach((code, index) => items.push({ id: `${heading.text}-${index}`, title: codes.length > 1 ? `${name} ${index + 1}` : name,
                author: credit?.[1].split(" ([")[0] || body.match(/\*\*作者主页：\*\* https:\/\/x\.com\/([\w]+)/)?.[1],
                sourceUrl: credit?.[2], prompt: code.text, tags: [category], referenceImageUrls: [], imageModel: "" }));
            return;
        }
        const numbered = heading.text.match(format === "andy" ? /^\d+\.\s*(.+)/ : /^(?:Case\s+|No\.\s*)\d+:\s*(.+)/)?.[1];
        const title = numbered || (format === "youmind" && heading.depth === 3 && body.includes("#### 📝 提示词") ? heading.text : "");
        const code = section.find(token => token.type === "code");
        if (!title || code?.type !== "code" || !code.text.trim() || code.text.trimStart().startsWith("<!-- Case")) return;
        const links = (heading.tokens ?? []).filter((token): token is Tokens.Link => token.type === "link");
        const author = body.match(/\*\*作者:\*\*\s*\[([^\]]+)\]/)?.[1];
        const origin = body.match(/\*\*(?:来源:|Source)\*\*:?\s*\[([^\]]+)\]\(([^)]+)\)/);
        const url = links[0]?.href || origin?.[2];
        const name = links[0]?.text || title;
        const referenceImageUrls = section.flatMap(token => token.type === "html" || token.type === "table" ? htmlImages(token.raw) : []);
        const description = body.match(/(?:#### 📖 描述\s+|\*\*中文描述\*\*:\s*)([^\n]+)/)?.[1];
        items.push({ id: body.match(/youmind\.com\/[^)\s]*\?id=(\d+)/)?.[1] || `${group}-${heading.text.split(":")[0]}-${url || name}`,
            title: name, description, prompt: code.text, referenceImageUrls, tags: [group], imageModel: model,
            author: format === "andy" ? "Andy" : links[1]?.text || author || origin?.[1], sourceUrl: url });
    }
    for (const token of tokens) {
        if (token.type === "heading" && token.depth <= 3) {
            collect();
            section = [];
            if (token.depth === 2 && format === "andy") group = token.text;
        }
        section.push(token);
    }
    collect();
    if (!items.length) throw invalid();
    return items;
}

const categories = { "ad-creative": "广告创意", character: "角色设计", comparison: "对比图", ecommerce: "电商", portrait: "人像", poster: "海报", ui: "界面设计" };
export async function sourceData(source: PlatformSource, signal: AbortSignal, load: Load, preview: boolean): Promise<unknown> {
    const url = new URL(source.url);
    const base = new URL("../", url);
    switch (source.format) {
        case "standard": return JSON.parse(await load(url, signal));
        case "community": return community.parse(JSON.parse(await load(url, signal))).map(item => {
            const origin = item.source_url || item.source || "";
            // ImagePromptHub 部分分类截掉了表情的首个编码单元，孤立代理项无法写入 JSONB。
            const category = item.category || item.nativeCategoryCn || item.nativeCategory?.replace(/\p{Surrogate}/gu, "").trim() || item.categories?.[0];
            return {
                id: item.id, title: item.title || [category, item.author, item.id].filter(Boolean).join(" · "),
                prompt: item.prompt, author: item.author, description: item.description || item.note, language: item.language,
                sourceUrl: /^[\w.-]+\/[\w.-]+$/.test(origin) ? `https://github.com/${origin}` : origin || source.homepage,
                tags: [...(item.tags ?? []), ...(item.categories ?? [category]), item.style],
                createdAt: item.date || item.created_at, imageModel: item.model || (source.id === "imgedify-nano-banana-pro" ? "Nano Banana Pro" : undefined),
                referenceImageUrls: [...new Set([item.image, ...(item.images ?? [])].filter(Boolean))],
            };
        });
        case "claw": return claw.parse(JSON.parse(await load(url, signal))).prompts.map(item => ({
            id: item.slug, title: item.title, prompt: item.prompt, description: item.description, tags: [item.category, ...(item.styles ?? [])],
            author: item.credit.prompt_by || "ClawLabsAI", sourceUrl: item.credit.source || source.homepage,
        }));
        case "goodcase": return goodcase.parse(JSON.parse(await load(url, signal))).cases.map(item => ({
            id: item.slug, title: item.title, prompt: item.promptFull, author: item.creator, sourceUrl: item.sourceUrl,
            createdAt: item.sourcePublishedAt, language: item.contentLocale, coverUrl: item.posterUrl, tags: [...(item.models ?? []), ...(item.tags ?? [])],
        }));
        case "videoHub": return videoHub(url, signal, load, preview);
        case "freestylefly": return fly.parse(JSON.parse(await load(url, signal))).cases.map(item => ({
            ...item, referenceImageUrls: images(item.image ? [item.image] : [], base), author: item.sourceLabel,
            sourceUrl: item.sourceUrl || item.githubUrl, tags: [item.category, ...(item.styles ?? []), ...(item.scenes ?? [])], imageModel: "gpt-image-2",
        }));
        case "opennana": return nana.parse(JSON.parse(await load(url, signal))).items.map(item => ({
            ...item, prompt: item.prompts[0], preview: item.prompts.slice(1).join("\n\n"), author: item.source?.name,
            sourceUrl: item.source?.url, imageModel: item.model, referenceImageUrls: images(item.images ?? [], base),
        }));
        case "chat": return chatItems(source, signal, load, preview);
        case "zerolu": return markdownCases(await load(url, signal), source.format, "Seedance 2.0");
        case "andy": case "youmind": {
            const data = await load(url, signal);
            if (source.kind === "VIDEO") return markdownCases(data, source.format, "Seedance 2.0", "");
            if (url.pathname.includes("nano-banana-pro")) return markdownCases(data, source.format, "Nano Banana Pro", "Nano Banana Pro");
            return markdownCases(data, source.format, "GPT Image 2");
        }
        case "evolink": {
            const items = [];
            for (const [file, label] of Object.entries(categories)) {
                const path = new URL(`${file}_zh-CN.md`, url);
                for (const row of markdownCases(await load(path, signal), source.format, label)) {
                    items.push({ ...row, referenceImageUrls: row.referenceImageUrls.map(value => new URL(value, path).href) });
                }
            }
            return items;
        }
    }
}
