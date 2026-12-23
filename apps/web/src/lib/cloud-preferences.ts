import type { StorageAdapter } from "@infinite-canvas/shared/storage";
import { cloudPreferences, type CloudPreferences } from "@infinite-canvas/shared/wayvia";
import { usePluginStore } from "@workbench/stores/use-plugin-store";
import { resolveTheme, useThemeStore } from "@workbench/stores/use-theme-store";
import { canvasApi } from "./canvas-api";

type AccountPreferences = NonNullable<StorageAdapter["accountPreferences"]>;
type Appearance = NonNullable<CloudPreferences["appearance"]>;

export async function loadAccountPreferences(accountId: string, workbench: boolean): Promise<AccountPreferences> {
    const [settings, promptSources] = await Promise.all([
        canvasApi("/preferences"), workbench ? canvasApi<AccountPreferences["promptSources"]>("/prompt-sources") : [],
    ]);
    const initial = cloudPreferences.parse(settings);
    let pending: Promise<void> | undefined;
    return {
        accountId, initial, promptSources,
        get saving() { return !!pending; },
        save(patch) {
            const request = (pending ?? Promise.resolve()).catch(() => undefined).then(() => canvasApi<void>("/preferences", patch));
            pending = request;
            return request.finally(() => { if (pending === request) pending = undefined; });
        },
        async flush() { while (pending) await pending; },
    };
}

export function bindAppearance(preferences: AccountPreferences, report: (message: string) => void) {
    let saved: Appearance = preferences.initial.appearance ?? { mode: "system", theme: null, layout: null };
    let restoring = false;
    let latest: Appearance | undefined;

    function restore() {
        restoring = true;
        const { baseTheme, selection } = useThemeStore.getState();
        if (baseTheme !== saved.mode || selection !== saved.theme) {
            useThemeStore.setState({
                baseTheme: saved.mode, theme: resolveTheme(saved.mode), selection: saved.theme, appearance: null,
            });
        }
        usePluginStore.setState({ layoutSelection: saved.layout });
        restoring = false;
    }
    function save() {
        if (restoring) return;
        const { baseTheme, selection } = useThemeStore.getState();
        const next = { mode: baseTheme, theme: selection, layout: usePluginStore.getState().layoutSelection };
        latest = next;
        void preferences.save({ appearance: next }).then(() => {
            saved = next;
            if (latest === next) report("");
        }, () => {
            if (latest !== next) return;
            restore();
            report("外观保存失败，已恢复上次保存的设置。请检查网络或站点是否只读。");
        });
    }

    restore();
    // 系统配色变化和插件加载只影响渲染，不改写账号选择。
    const unsubscribeTheme = useThemeStore.subscribe((state, previous) => {
        if (state.baseTheme !== previous.baseTheme || state.selection !== previous.selection) save();
    });
    const unsubscribeLayout = usePluginStore.subscribe((state, previous) => {
        if (state.layoutSelection !== previous.layoutSelection) save();
    });
    return () => {
        latest = undefined;
        unsubscribeTheme();
        unsubscribeLayout();
    };
}
