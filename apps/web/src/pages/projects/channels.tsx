import { useEffect } from "react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { AppProviders } from "@infinite-canvas/workbench/components/layout/app-providers";
import { AppConfigModal } from "@infinite-canvas/workbench/components/layout/app-config-modal";
import { channelWrites, useConfigStore } from "@workbench/stores/use-config-store";

export function ChannelSettings() {
    const open = () => useConfigStore.getState().openConfigDialog();
    useEffect(() => {
        open();
        function protect(event: BeforeUnloadEvent) {
            if (channelWrites.saving) {
                event.preventDefault();
                event.returnValue = "";
            }
        }
        window.addEventListener("beforeunload",protect);
        return () => window.removeEventListener("beforeunload",protect);
    },[]);
    return <AppProviders>
        <AppConfigModal noticeOpen={false} />
        <main className="m-auto max-w-md space-y-5 px-6">
            <h1 className="text-2xl font-semibold">个人渠道</h1>
            <p className="leading-7 text-muted-foreground">此页面不加载插件。保存后，请回到原画布的设置中刷新渠道。</p>
            <div className="flex gap-3">
                <Button onClick={open}>编辑渠道</Button>
                <Button asChild variant="outline"><a href="/canvas">我的画布</a></Button>
            </div>
        </main>
    </AppProviders>;
}
