import type { PluginAppearance } from "@infinite-canvas/plugin-sdk";
import { create } from "zustand";
import { persist } from "zustand/middleware";

export type ThemeName = "light" | "dark";
type ThemePreference = ThemeName | "system";
const system = globalThis.matchMedia?.("(prefers-color-scheme: dark)");
const cloud = import.meta.env?.MODE === "wayvia";
export function resolveTheme(mode: ThemePreference): ThemeName {
    return mode === "system" ? (system?.matches ? "dark" : "light") : mode;
}

type ThemeStore = {
    baseTheme: ThemePreference;
    theme: ThemeName;
    appearance: PluginAppearance | null;
    selection: string | null;
    setTheme: (theme: ThemePreference) => void;
};

export const useThemeStore = create<ThemeStore>()(
    persist(
        (set) => ({
            baseTheme: "system",
            theme: resolveTheme("system"),
            appearance: null,
            selection: null,
            setTheme: (baseTheme) => set({ baseTheme, theme: resolveTheme(baseTheme), selection: null, appearance: null }),
        }),
        {
            // 云端只缓存首屏明暗模式，插件选择从当前账号恢复。
            name: cloud ? "wayvia:color-mode" : "infinite-canvas-v1:theme_store", version: 1,
            partialize: ({ baseTheme, selection }) => ({ baseTheme, selection: cloud ? null : selection }),
            merge(saved, current) {
                const { baseTheme, selection } = (saved ?? {}) as Partial<ThemeStore>;
                const mode = baseTheme === "light" || baseTheme === "dark" ? baseTheme : "system";
                return { ...current, baseTheme: mode, selection: selection ?? null, theme: resolveTheme(mode) };
            },
        },
    ),
);

system?.addEventListener("change", () => {
    const state = useThemeStore.getState();
    if (state.baseTheme === "system" && !state.appearance) useThemeStore.setState({ theme: resolveTheme("system") });
});
