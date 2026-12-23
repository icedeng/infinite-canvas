import { useEffect, useRef, useState } from "react";
import { Download, Upload } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { canvasApi, errorMessage } from "@/lib/canvas-api";

type WorkSummary = { id: string; title: string; owner: string; updatedAt: string };
export function StandaloneWorks({ userId, readOnly }: { userId: string; readOnly: boolean }) {
    const fileInput = useRef<HTMLInputElement>(null);
    const [works,setWorks] = useState<WorkSummary[]>([]);
    const [notice,setNotice] = useState("");
    const [pending, setPending] = useState(false);
    const [error, setError] = useState("");
    const load = () => canvasApi<WorkSummary[]>("/works?summary=1").then(setWorks, reason => setError(errorMessage(reason)));
    useEffect(() => { void load(); }, []);

    async function transfer(input: File | { id: string; title: string; kind: "canvas" | "work" }) {
        setPending(true);
        setError("");
        setNotice(input instanceof File ? "正在校验并导入作品包…" : "正在整理作品与附件…");
        try {
            const { importBundle,exportBundle } = await import("@/lib/cloud-archive");
            if (input instanceof File) {
                const count = await importBundle(userId,input);
                await load();
                setNotice(`已导入 ${count} 部作品，原有作品未改动。`);
            } else {
                const url = URL.createObjectURL(await exportBundle(userId,[input.id],input.kind));
                const link = document.createElement("a");
                link.href = url;
                link.download = `${input.title.replace(/[\\/:*?"<>|]/g,"_") || "作品"}.zip`;
                link.click();
                requestAnimationFrame(() => URL.revokeObjectURL(url));
                setNotice("已发起下载。作品包可能包含聊天内容和私人附件，请妥善保管。");
            }
        } catch (reason) {
            setNotice("");
            setError(reason instanceof Error && reason.message.startsWith("已导入") ? reason.message : "操作未完成，请检查作品包格式和附件访问权限。");
        } finally { setPending(false); }
    }
    return <section className="mx-auto w-full max-w-2xl px-5 pb-10 sm:px-10">
        <input hidden ref={fileInput} type="file" accept=".zip" onChange={event => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) void transfer(file);
        }} />
        <Button variant="outline" disabled={pending || readOnly} onClick={() => fileInput.current?.click()}><Upload />导入作品包</Button>
        {notice && <p role="status" className="mt-3 text-sm">{notice}</p>}
        {error && <p role="alert" className="mt-3 text-sm text-destructive">{error}</p>}
        {works.length > 0 && <section className="mt-9">
            <h2 className="text-lg font-semibold">独立作品</h2>
            <p className="mt-2 text-sm text-muted-foreground">这里保留作品与附件，导入作品包不会安装或运行插件。</p>
            <ul className="mt-4 divide-y border-y">{works.map(work => <li key={work.id} className="flex items-center justify-between gap-3 py-4">
                <a href={`/works?id=${encodeURIComponent(work.id)}`} className="min-w-0 flex-1 hover:underline"><p className="truncate font-medium">{work.title}</p><p className="truncate text-sm text-muted-foreground">{work.owner} · {new Date(work.updatedAt).toLocaleString("zh-CN")}</p></a>
                <Button disabled={pending} variant="ghost" onClick={() => void transfer({ ...work,kind: "work" })}><Download />导出</Button>
            </li>)}</ul>
        </section>}
    </section>;
}
