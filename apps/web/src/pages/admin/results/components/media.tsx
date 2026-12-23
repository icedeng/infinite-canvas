import { useEffect, useRef, useState } from "react";
import { ImageOff, LoaderCircle, Music2, Play, Video } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { mediaKinds, resultMethods, type ResultItem } from "@infinite-canvas/shared/wayvia-results";
import { canvasApi, canvasRequest, errorMessage } from "@/lib/canvas-api";

export function method(item: ResultItem) {
    if (item.kind === "audio") return resultMethods.audio.text;
    return resultMethods[item.kind][item.referenceCount ? "reference" : "text"];
}

export function Thumbnail({ id, reference, video }: { id: string; reference?: string; video?: boolean }) {
    const ref = useRef<HTMLSpanElement>(null);
    const [src, setSrc] = useState<string>();
    const [failed, setFailed] = useState(false);
    useEffect(() => {
        const controller = new AbortController();
        let local: string | undefined;
        async function load() {
            const response = await canvasRequest(`/admin/results/${id}/preview`, { reference }, controller.signal);
            if (!response.ok || response.status === 204) return setFailed(true);
            if (response.headers.get("content-type")?.startsWith("image/")) {
                const blob = await response.blob();
                if (!controller.signal.aborted) setSrc(local = URL.createObjectURL(blob));
            } else setSrc((await response.json()).url);
        }
        const observer = new IntersectionObserver(entries => {
            if (!entries.some(entry => entry.isIntersecting)) return;
            observer.disconnect();
            void load().catch(() => { if (!controller.signal.aborted) setFailed(true); });
        });
        observer.observe(ref.current!);
        return () => {
            observer.disconnect();
            controller.abort();
            if (local) URL.revokeObjectURL(local);
        };
    }, [id, reference]);
    return <span ref={ref} className="grid size-full place-items-center overflow-hidden bg-muted text-muted-foreground">
        {failed ? video ? <Video className="size-5" /> : <ImageOff aria-label="暂无缩略图" className="size-5" />
            : src ? <img alt={reference ? "参考图" : video ? "视频封面" : "生成图片"} className="size-full min-h-0 object-contain" src={src} onError={() => setFailed(true)} />
            : <span className="size-full animate-pulse bg-accent motion-reduce:animate-none" />}
    </span>;
}

export function Media({ item, reference, autoPlay, onInfo }: {
    item: ResultItem; reference?: string; autoPlay?: boolean; onInfo?: (info: string) => void;
}) {
    const [src, setSrc] = useState<string>();
    const [error, setError] = useState("");
    const [version, setVersion] = useState(0);
    useEffect(() => {
        const controller = new AbortController();
        const request = reference ? `/admin/results/${item.id}/preview` : `/admin/tasks/${item.taskId}/outputs/${item.id}/preview`;
        void canvasApi<{ url: string }>(request, reference ? { reference, original: true } : {}, controller.signal)
            .then(data => { if (!controller.signal.aborted) setSrc(data.url); })
            .catch(reason => { if (!controller.signal.aborted) setError(errorMessage(reason)); });
        return () => controller.abort();
    }, [item.id, item.taskId, reference, version]);
    if (error) return <div className="p-3 text-center text-sm" role="alert">{error}
        <Button className="ml-2" variant="outline" onClick={() => { setError(""); setSrc(undefined); setVersion(v => v + 1); }}>重新获取</Button>
    </div>;
    if (!src) return <LoaderCircle aria-label="正在读取媒体" className="m-auto size-5 animate-spin motion-reduce:animate-none" />;
    const onError = () => setError("媒体无法加载或格式不受支持");
    if (reference || item.kind === "image") return <a className="block size-full min-h-0 cursor-zoom-in" href={src} target="_blank" rel="noreferrer" aria-label="新窗口查看原图">
        <img src={src} alt={reference ? "参考图原件" : "生成图片原件"} className="size-full object-contain" onError={onError}
            onLoad={({ currentTarget: image }) => { if (!reference) onInfo?.(`${image.naturalWidth} × ${image.naturalHeight}`); }} />
    </a>;
    const props = { src, controls: true, autoPlay, onError, onLoadedMetadata: ({ currentTarget: el }: React.SyntheticEvent<HTMLMediaElement>) => {
        const size = el instanceof HTMLVideoElement ? `${el.videoWidth} × ${el.videoHeight} · ` : "";
        onInfo?.(size + (Number.isFinite(el.duration) ? `${el.duration.toFixed(1)} 秒` : "时长未知"));
    } };
    return item.kind === "video" ? <video {...props} className="size-full object-contain" playsInline />
        : <audio {...props} className="w-full min-w-0 max-w-xl" />;
}

export function Cover({ item, open, playing, play }: { item: ResultItem; open: () => void; playing: boolean; play: () => void }) {
    if (item.kind === "audio") return playing ? <Media item={item} autoPlay /> :
        <Button variant="outline" className="h-11" onClick={play}><Music2 />试听</Button>;
    const video = item.kind === "video";
    const total = Math.max(item.requested, item.received ?? 0, item.ordinal + 1);
    return <div className={`relative grid overflow-hidden rounded-lg bg-muted ${video ? "aspect-video" : "aspect-square"}`}>
        {playing ? <div className="absolute inset-0 grid place-items-center"><Media item={item} autoPlay /></div> : <>
            <button type="button" className="absolute inset-0 cursor-pointer focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                onClick={video ? play : open} aria-label={`${video ? "播放" : "查看"}${item.username}的${mediaKinds[item.kind]}`}>
                <Thumbnail id={item.id} video={video} />
                {video && <span className="absolute inset-0 grid place-items-center"><span className="rounded-full bg-background/90 p-3"><Play className="size-5 fill-current" /></span></span>}
            </button>
            {total > 1 && <span className="pointer-events-none absolute right-2 bottom-2 rounded bg-background/90 px-1.5 py-0.5 text-xs tabular-nums">{item.ordinal + 1} / {total}</span>}
            {video && item.options.seconds && <span className="pointer-events-none absolute bottom-2 left-2 rounded bg-background/90 px-1.5 py-0.5 text-xs">请求 {item.options.seconds} 秒</span>}
        </>}
    </div>;
}
