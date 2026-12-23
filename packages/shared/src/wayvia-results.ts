import type { GenerationSummary, ManagedUser, reviewStates } from "./wayvia.js";

export const mediaKinds = { image: "图片", video: "视频", audio: "音频" };
export type MediaKind = keyof typeof mediaKinds;
export const resultMethods = {
    image: { text: "文生图", reference: "图生图" },
    video: { text: "文生视频", reference: "图生视频" },
    audio: { text: "文字转语音" },
};
export type ResultItem = {
    id: string; taskId: string; kind: MediaKind; userId: string; username: string; model: string; platform: boolean;
    createdAt: string; projectId: string | null; status: string; review: keyof typeof reviewStates | null;
    ordinal: number; requested: number; received: number | null; referenceCount: number;
    prompt: string; mime: string; bytes: string;
    options: { count?: number; size?: string; quality?: string; background?: string; seconds?: string;
        voice?: string; format?: string; speed?: string; instructions?: string };
};
export type ResultPage = { items: ResultItem[]; counts: Record<MediaKind, number>; next: string | null };
export type ResultFilters = { users: { id: string; username: string }[]; models: string[] };
export type ResultDetail = ResultItem & Pick<GenerationSummary, "scriptId" | "requestId" | "problem" | "endedAt"> & {
    user: Pick<ManagedUser, "admin" | "duty" | "status" | "createdAt"> & { group: string | null };
    host: string | null; channel: string | null; baseUrl: string | null; remoteId: string | null;
    nodeId: string | null; recordId: string | null; project: string | null; archivedAt: string;
    references: { id: string | null; ordinal: number }[];
    outputs: { id: string; ordinal: number }[];
};
