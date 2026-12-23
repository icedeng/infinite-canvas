import { storage } from "@workbench/services/storage/runtime";
import { appDatabase } from "@workbench/utils/indexed-db";
import localforage from "localforage";

import { runPromptSource, type RawPrompt } from "./prompt-source-runtime";
import { updatePlatformSources, usePromptSourceStore } from "@workbench/stores/use-prompt-source-store";

import type { PromptSource } from "./prompt-source-presets";

export type Prompt = RawPrompt & {
    sourceId: string;
    category: string;
    githubUrl: string;
};

export const ALL_PROMPTS_OPTION = "all";

export type PromptListResponse = {
    items: Prompt[];
    tags: string[];
    categories: string[];
    total: number;
};

export type PromptSourceStatus = {
    sourceId: string;
    count: number;
    lastSuccessAt: string;
    lastError: string;
};

export type PromptSourceRefreshResult = PromptSourceStatus & {
    sourceName: string;
    success: boolean;
};

export type PromptSourceRefreshSummary = {
    results: PromptSourceRefreshResult[];
    total: number;
    successCount: number;
    failureCount: number;
};

type SourceCache = PromptSourceStatus & {
    items: Prompt[];
    fetchedAt: number;
    signature: string;
};

const cacheTtlMs = 1000 * 60 * 60;
const refreshFailure = "提示词来源更新失败，请检查来源地址后重试。";
const promptCacheStore = localforage.createInstance({ name: appDatabase, storeName: "prompt_cache" });
const memoryCache = new Map<string, SourceCache>();
const loadingSources = new Map<PromptSource, Promise<PromptSourceRefreshResult | null>>();
let refreshQueue = Promise.resolve();

function enabledSources() {
    return usePromptSourceStore.getState().sources.filter((source) => source.enabled);
}

function cacheKey(sourceId: string) {
    const accountId = storage.accountPreferences?.accountId;
    return accountId ? `wayvia:${accountId}:prompt-source:${sourceId}` : `prompt-source:${sourceId}`;
}

function sourceSignature(source: PromptSource) {
    return JSON.stringify([source.name, source.url, source.homepage]);
}

function withSourceMeta(source: PromptSource, items: RawPrompt[]): Prompt[] {
    return items.map((item) => ({
        ...item,
        description: item.description || "",
        referenceImageUrls: Array.isArray(item.referenceImageUrls) ? item.referenceImageUrls : [],
        sourceId: source.id,
        category: source.name,
        githubUrl: item.sourceUrl || source.homepage,
    }));
}

async function readSourceCache(source: PromptSource) {
    const key = cacheKey(source.id);
    const cache = memoryCache.get(key) ?? await promptCacheStore.getItem<SourceCache>(key).catch(() => null);
    return cache?.signature === sourceSignature(source) ? cache : null;
}

async function refreshSourceRecord(source: PromptSource): Promise<PromptSourceRefreshResult | null> {
    if (!usePromptSourceStore.getState().sources.includes(source)) return null;
    const request = new AbortController();
    const unsubscribe = usePromptSourceStore.subscribe(({ sources }) => {
        if (!sources.includes(source)) request.abort();
    });
    try {
        const previous = await readSourceCache(source);
        if (request.signal.aborted) return null;
        let items: Prompt[];
        let fetchedAt: number;
        let lastSuccessAt: string;
        let lastError = "";
        try {
            items = withSourceMeta(source, await runPromptSource(source, { signal: request.signal }));
            fetchedAt = Date.now();
            lastSuccessAt = new Date(fetchedAt).toISOString();
        } catch (error) {
            if (request.signal.aborted) return null;
            console.error("[prompts] refresh source", error);
            items = previous?.items ?? [];
            fetchedAt = previous?.fetchedAt ?? 0;
            lastSuccessAt = previous?.lastSuccessAt ?? "";
            lastError = refreshFailure;
        }
        if (request.signal.aborted) return null;
        const cache: SourceCache = { sourceId: source.id, items, count: items.length, lastSuccessAt, fetchedAt, lastError, signature: sourceSignature(source) };
        const key = cacheKey(source.id);
        try {
            await promptCacheStore.setItem(key, cache);
            memoryCache.delete(key);
        } catch {
            // 缓存不可写时只在当前页面复用可重新拉取的来源内容。
            memoryCache.set(key, cache);
        }
        return request.signal.aborted ? null : { sourceId: source.id, sourceName: source.name, count: items.length, lastSuccessAt, lastError, success: !lastError };
    } finally {
        unsubscribe();
    }
}

function getOrStartRefresh(source: PromptSource) {
    const current = loadingSources.get(source);
    if (current) return current;
    // 手动刷新、定时刷新和缓存更新共用队列，为本地数据与画布连接留出通道。
    const loading = refreshQueue.then(() => refreshSourceRecord(source)).finally(() => loadingSources.delete(source));
    refreshQueue = loading.then(() => undefined, () => undefined);
    loadingSources.set(source, loading);
    return loading;
}

async function getSourcePrompts(source: PromptSource): Promise<Prompt[]> {
    const cached = await readSourceCache(source);
    if (!usePromptSourceStore.getState().sources.includes(source)) return [];
    if (cached) {
        const stale = Date.now() - cached.fetchedAt >= cacheTtlMs;
        if (stale) void getOrStartRefresh(source).catch(() => undefined);
        return withSourceMeta(source, cached.items);
    }
    const result = await getOrStartRefresh(source);
    if (!result) return [];
    if (!result.success) throw new Error(result.lastError);
    const latest = await readSourceCache(source);
    return usePromptSourceStore.getState().sources.includes(source) ? latest?.items ?? [] : [];
}

function deviceSources() {
    return enabledSources().filter(source => !storage.promptLibrary || !source.builtIn);
}

async function getAllPrompts(): Promise<Prompt[]> {
    const settled = await Promise.all(
        deviceSources().map(async (source) => {
            try {
                return await getSourcePrompts(source);
            } catch {
                return [];
            }
        }),
    );
    return settled.flat();
}

export async function fetchPrompts({ keyword = "", tag = [], category = ALL_PROMPTS_OPTION, page = 1, pageSize = 20 }: { keyword?: string; tag?: string[]; category?: string; page?: number; pageSize?: number } = {}) {
    const items = await getAllPrompts();
    const normalizedKeyword = keyword.trim().toLowerCase();
    const normalizedPage = Math.max(1, page);
    const normalizedPageSize = Math.max(1, Math.min(100, pageSize));
    const withoutTagFilter = filterPrompts(items, { keyword: normalizedKeyword, category, tags: [] });
    const filtered = filterPrompts(items, { keyword: normalizedKeyword, category, tags: tag });
    const categories = enabledSources().map((source) => source.name);

    const offset = (normalizedPage - 1) * normalizedPageSize;
    const ids = enabledSources().filter(source => source.builtIn && (!isActiveOption(category) || category === source.name)).map(source => source.id);
    const remote = storage.promptLibrary && ids.length ? await storage.promptLibrary.search({
        ids, keyword: normalizedKeyword, tags: tag, offset, count: normalizedPageSize,
    }) : { items: [], total: 0, tags: [] };
    const localOffset = Math.max(0, offset - remote.total);
    return {
        items: [...remote.items, ...filtered.slice(localOffset, localOffset + normalizedPageSize - remote.items.length)],
        tags: [...new Set([...remote.tags, ...collectTags(withoutTagFilter)])],
        categories,
        total: filtered.length + remote.total,
    };
}

export async function fetchSourcePage(sourceId: string, keyword: string, page: number, count: number) {
    const source = usePromptSourceStore.getState().sources.find(item => item.id === sourceId);
    if (!source) throw new Error("提示词来源不存在");
    const offset = (page - 1) * count;
    if (storage.promptLibrary && source.builtIn) return storage.promptLibrary.search({ ids: [sourceId], keyword, tags: [], offset, count });
    const items = filterPrompts(await getSourcePrompts(source), { keyword: keyword.trim().toLowerCase(), category: ALL_PROMPTS_OPTION, tags: [] });
    return { items: items.slice(offset, offset + count), total: items.length };
}

export async function refreshSource(sourceId: string): Promise<PromptSourceRefreshResult> {
    const source = usePromptSourceStore.getState().sources.find((item) => item.id === sourceId);
    if (!source) throw new Error("提示词来源不存在");
    if (storage.promptLibrary && source.builtIn) throw new Error("平台来源由管理员同步");
    const result = await getOrStartRefresh(source);
    if (!result) throw new Error("提示词来源已更改，请重新拉取。");
    if (!result.success) throw new Error(result.lastError);
    return result;
}

export async function refreshAllSources(): Promise<PromptSourceRefreshSummary> {
    const results = await Promise.all(deviceSources().map(getOrStartRefresh));
    return summarizeRefresh(results);
}

export async function refreshDueSources(maxAgeMs: number): Promise<PromptSourceRefreshSummary> {
    const sources = await Promise.all(
        deviceSources().map(async (source) => {
            const cached = await readSourceCache(source);
            const lastSuccess = cached?.lastSuccessAt ? new Date(cached.lastSuccessAt).getTime() : 0;
            return !lastSuccess || Boolean(cached?.lastError) || Date.now() - lastSuccess >= maxAgeMs ? source : null;
        }),
    );
    const results = await Promise.all(sources.filter((source): source is PromptSource => Boolean(source)).map(getOrStartRefresh));
    return summarizeRefresh(results);
}

export async function fetchPromptSourceStatuses(): Promise<Record<string, PromptSourceStatus>> {
    const platform = await storage.promptLibrary?.sources();
    if (platform) updatePlatformSources(platform);
    const entries = await Promise.all(
        usePromptSourceStore.getState().sources.map(async (source) => {
            if (platform && source.builtIn) {
                const status = platform.find(item => item.id === source.id);
                return [source.id, { sourceId: source.id, count: status?.count ?? 0, lastSuccessAt: status?.lastSuccessAt ?? "", lastError: status?.lastError ?? "来源已停用" }] as const;
            }
            const cache = await readSourceCache(source);
            return [source.id, { sourceId: source.id, count: cache?.items?.length || 0, lastSuccessAt: cache?.lastSuccessAt || "", lastError: cache?.lastError ? refreshFailure : "" }] as const;
        }),
    );
    return Object.fromEntries(entries);
}

function summarizeRefresh(completed: (PromptSourceRefreshResult | null)[]): PromptSourceRefreshSummary {
    const results = completed.filter((result) => result !== null);
    return {
        results,
        total: results.reduce((total, item) => total + item.count, 0),
        successCount: results.filter((item) => item.success).length,
        failureCount: results.filter((item) => !item.success).length,
    };
}

function filterPrompts(items: Prompt[], options: { keyword: string; category: string; tags: string[] }) {
    return items.filter((item) => {
        if (isActiveOption(options.category) && item.category !== options.category) return false;
        if (options.tags.length && !options.tags.some((tag) => item.tags.includes(tag))) return false;
        if (!options.keyword) return true;
        return [item.title, item.prompt, item.description, item.category, ...item.tags].join(" ").toLowerCase().includes(options.keyword);
    });
}

function collectTags(items: Prompt[]) {
    return Array.from(new Set(items.flatMap((item) => item.tags).filter(Boolean)));
}

function isActiveOption(value: string) {
    return value && value !== ALL_PROMPTS_OPTION && value !== "all";
}

export function formatPromptDate(value: string) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? "" : new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}
