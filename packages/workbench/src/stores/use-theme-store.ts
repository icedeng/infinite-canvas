import type { PluginAppearance } from "@infinite-canvas/plugin-sdk";
import { create } from "zustand";
import { persist } from "zustand/middleware";

export type ThemeName = "light" | "dark";
type ThemePreference = ThemeName | "system";
const system = globalThis.matchMedia?.("(prefers-color-scheme: dark)");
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
            name: "infinite-canvas-v1:theme_store", version: 1,
            partialize: ({ baseTheme, selection }) => ({ baseTheme, selection }),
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
