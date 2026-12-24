import { useState } from "react";
import { Eye } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import type { GenerationDetail } from "@infinite-canvas/shared/wayvia";
import { canvasApi, errorMessage } from "@/lib/canvas-api";

const labels: Record<string, string> = {
    reasoningEffort: "推理强度", count: "生成数量", size: "尺寸", quality: "质量", background: "背景",
    seconds: "时长（秒）", voice: "音色", speed: "语速", format: "格式", instructions: "语音指令",
};

export function TaskSubmission({ data }: { data: GenerationDetail }) {
    const [image, setImage] = useState<{ index: number; url: string }>();
    const [pending, setPending] = useState(false);
    const [error, setError] = useState("");
    async function preview(id: string, index: number) {
        setPending(true);
        setError("");
        setImage(undefined);
        try {
            const { url } = await canvasApi<{ url: string }>(`/admin/tasks/${data.id}/references/${id}/preview`, {});
            setImage({ index, url });
        } catch (reason) { setError(errorMessage(reason)); }
        finally { setPending(false); }
    }
    const input = data.submission;
    const label = data.kind === "chat" ? "本轮用户消息" : data.kind === "audio" ? "朗读文本" : "提示词";
    return <section className="mb-6 space-y-3 border-y py-5 text-sm">
        <h2 className="text-lg font-semibold">提交内容</h2>
        {!input ? <p className="text-muted-foreground">此任务未留存提交内容。</p> : <>
            <dl className="space-y-2">
                {Object.entries({ [label]: input.prompt || "未提交文本", ...input.options }).map(([key, value]) =>
                    value != null && value !== "" && <div key={key} className="grid gap-2 sm:grid-cols-[6rem_minmax(0,1fr)]">
                        <dt className="text-muted-foreground">{labels[key] ?? key}</dt>
                        <dd className="max-h-80 overflow-y-auto whitespace-pre-wrap break-words leading-6">{value}</dd>
                    </div>)}
            </dl>
            {input.references.length > 0 && <div className="flex flex-wrap items-center gap-2">
                {input.references.map((id, index) => id ? <Button key={index} variant="outline" size="sm" disabled={pending}
                    onClick={() => void preview(id, index)}><Eye />查看参考图 {index + 1}</Button>
                    : <span key={index}>参考图 {index + 1} 不可用</span>)}
            </div>}
            {pending && <p role="status">正在获取参考图…</p>}
            {error && <p role="alert" className="text-destructive">{error}</p>}
            {image && <img src={image.url} alt={`参考图 ${image.index + 1}`} className="max-h-[60vh] max-w-full object-contain"
                onError={() => { setImage(undefined); setError("参考图加载失败，请重新获取。"); }} />}
        </>}
    </section>;
}
