import { create, type StateCreator } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { DEFAULT_PROMPT_SOURCES, promptIntervals, type PublishedSource } from "@infinite-canvas/shared/prompt-sources";
import { toast } from "sonner";
import { storage } from "@workbench/services/storage/runtime";
import { StorageError } from "@infinite-canvas/shared/storage-data";

import { createPromptSource, type PromptSource } from "@workbench/services/api/prompt-source-presets";

export type PromptSourceSchedule = {
    intervalMinutes: number;
    lastFetchedAt: string;
};

const PROMPT_SOURCE_STORE_KEY = "infinite-canvas-v1:prompt_source_store";

const defaultSchedule: PromptSourceSchedule = {
    intervalMinutes: 30,
    lastFetchedAt: "",
};

export const PROMPT_SOURCE_INTERVALS = promptIntervals;

type PromptSourceStore = {
    sources: PromptSource[];
    schedule: PromptSourceSchedule;
    addSource: () => PromptSource;
    saveSource: (source: PromptSource) => void;
    removeSource: (id: string) => void;
    toggleSource: (id: string, enabled: boolean) => void;
    updateSchedule: <K extends keyof PromptSourceSchedule>(key: K, value: PromptSourceSchedule[K]) => void;
    saveConfig: (config: PromptSourceConfig) => void;
};

type PromptSourceConfig = Pick<PromptSourceStore, "sources" | "schedule">;
const account = storage?.accountPreferences;
const savedPrompts = account?.initial.prompts;
const subscriptions = new Map<string, boolean>(savedPrompts?.subscriptions ? Object.entries(savedPrompts.subscriptions)
    : (savedPrompts?.sources ?? []).filter(source => source.builtIn).map(source => [source.id, source.enabled] as const));
function platformSources(entries: PublishedSource[]) {
    return entries.map(({ id, name, homepage, subscribed }) =>
        createPromptSource({ id, name, homepage, enabled: subscriptions.get(id) ?? subscribed, builtIn: true }));
}
const defaults = account ? platformSources(account.promptSources) : DEFAULT_PROMPT_SOURCES;
const preferences = createJSONStorage<PromptSourceConfig>(() => account ? {
    getItem: () => account.initial.prompts ? JSON.stringify({ state: account.initial.prompts, version: 0 }) : null,
    setItem: () => undefined, removeItem: () => undefined,
} : localStorage);

const createPromptSourceState: StateCreator<PromptSourceStore, [], [["zustand/persist", PromptSourceConfig]]> = (publish, get, api) => {
    const save = (change: Partial<PromptSourceConfig>) => {
        const { sources, schedule } = get();
        const state = { sources: change.sources ?? sources, schedule: change.schedule ?? schedule };
        try {
            if (!preferences) throw new StorageError("STORAGE_UNAVAILABLE");
            if (account) {
                if (change.sources || state.schedule.intervalMinutes !== schedule.intervalMinutes) {
                    for (const item of state.sources) {
                        if (item.builtIn && sources.find(old => old.id === item.id)?.enabled !== item.enabled) subscriptions.set(item.id, item.enabled);
                    }
                    const prompts = { subscriptions: Object.fromEntries(subscriptions), sources: state.sources.filter(item => !item.builtIn), schedule: { intervalMinutes: state.schedule.intervalMinutes } };
                    void account.save({ prompts }).catch(() => toast.error("提示词来源尚未保存，请检查网络"));
                }
            } else preferences.setItem(PROMPT_SOURCE_STORE_KEY, { state, version: 0 });
        } catch (error) {
            console.error("[settings] save prompt sources", error);
            throw new StorageError("STORAGE_UNAVAILABLE");
        }
        publish(state);
    };
    return persist<PromptSourceStore, [], [], PromptSourceConfig>(
        () => ({
            sources: defaults,
            schedule: defaultSchedule,
            addSource: () => createPromptSource(),
            saveSource: (source) => {
                const { sources } = get();
                save({ sources: sources.some((item) => item.id === source.id)
                    ? sources.map((item) => (item.id === source.id && !item.builtIn ? createPromptSource(source) : item))
                    : [...sources, createPromptSource(source)] });
            },
            removeSource: (id) => save({ sources: get().sources.filter((item) => item.id !== id || item.builtIn) }),
            toggleSource: (id, enabled) => save({ sources: get().sources.map((item) => (item.id === id ? { ...item, enabled } : item)) }),
            updateSchedule: (key, value) => save({ schedule: { ...get().schedule, [key]: value } }),
            saveConfig: save,
        }),
        {
            name: PROMPT_SOURCE_STORE_KEY,
            storage: preferences,
            partialize: (state) => ({ sources: state.sources, schedule: state.schedule }),
            merge: (persisted, current) => {
                const persistedState = (persisted || {}) as Partial<PromptSourceStore>;
                const savedSources = Array.isArray(persistedState.sources) ? persistedState.sources : [];
                const enabledById = new Map(savedSources.filter(item => item.builtIn).map((source) => [source.id, source.enabled]));
                const builtIn = defaults.map((source) => ({ ...source, enabled: enabledById.get(source.id) ?? source.enabled }));
                const custom = savedSources.filter((source) => !source.builtIn && !defaults.some(item => item.id === source.id)).map((source) => createPromptSource(source));
                return { ...current, sources: [...builtIn, ...custom], schedule: { ...defaultSchedule, ...(persistedState.schedule || {}) } };
            },
        },
    )(publish, get, api);
};

export const usePromptSourceStore = create<PromptSourceStore>()(createPromptSourceState);

export function updatePlatformSources(entries: PublishedSource[]) {
    const { sources } = usePromptSourceStore.getState();
    const next = platformSources(entries);
    const previous = sources.filter(item => item.builtIn);
    if (previous.length === next.length && previous.every((item, index) => item.id === next[index].id && item.name === next[index].name
        && item.homepage === next[index].homepage && item.enabled === next[index].enabled)) return;
    usePromptSourceStore.setState({ sources: [...next, ...sources.filter(item => !item.builtIn)] });
}
