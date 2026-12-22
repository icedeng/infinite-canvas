import { z } from "zod";
import type { CanvasDocument } from "./canvas/schema/canvas.js";
import type { ModelChannel } from "./channels.js";

export const cloudScripts = ["openai-text", "openai-chat-text"] as const;
export const channelDefaults = z.object({
    textModel: z.string(), imageModel: z.string(), videoModel: z.string(), audioModel: z.string(),
}).partial().strict();
export type ChannelDefaults = z.infer<typeof channelDefaults>;
export type CloudChannels = { channels: ModelChannel[]; revision: number; defaults: ChannelDefaults };
export type ModelPolicy = {
    version: number;
    allowHosts: string[];
    denyHosts: string[];
    disabledModels: string[];
    disabledScripts: string[];
};

export const accountName = z.string().trim().min(1).regex(/^[\p{L}\p{N}_.@-]+$/u);
export const userAction = z.enum(["invite", "reset", "revoke", "disable", "enable", "logout", "promote", "demote"]);
export type UserAction = z.infer<typeof userAction>;
export type WayviaAccount = { id: string; username: string; admin: boolean };
export type ManagedUser = WayviaAccount & {
    status: "pending" | "active" | "disabled";
    lastLogin: string | null;
    sessions: number;
    linkExpires: string | null;
};
export type AccountLink = { url: string; expires: string };

export type StorageProfile = {
    id: string;
    name: string;
    endpoint: string;
    region: string;
    bucket: string;
    prefix: string;
    pathStyle: boolean;
    keyHint: string | null;
    status: "active" | "history" | "draft";
    checkedAt: string | null;
    problem: string | null;
    references: number;
};
export type StorageProbe = { id: string; put: string; get: string; content: string };

export type ProjectSummary = Pick<CanvasDocument, "id" | "title" | "createdAt" | "updatedAt"> & {
    revision: number;
    nodeCount: number;
};
export type CloudProject = { document: CanvasDocument; revision: number };
export type ProjectList = { items: ProjectSummary[]; next: string | null };

export type ManagedSession = { id: string; createdAt: string; expiresAt: string; current: boolean };
export type AccountUsage = {
    username: string;
    projects: number;
    originals: number;
    previews: number;
    pending: number;
    bytes: string;
};
export type AdminOverview = {
    at: string;
    active: number;
    pending: number;
    disabled: number;
    sessions: number;
    storage: string | null;
    storageConfigured: boolean;
    usage: AccountUsage[];
};
export type AuditEvent = {
    id: string;
    actor: string | null;
    subject: string | null;
    action: string;
    resourceId: string | null;
    outputId: string | null;
    requestId: string;
    createdAt: string;
};

export type GenerationSummary = {
    id: string; username: string; projectId: string; kind: "chat" | "text" | "image" | "video" | "audio";
    model: string; scriptId: string; status: string; problem: string | null;
    createdAt: string; endedAt: string | null; requestId: string;
};
export type GenerationOutput = { id: string; ordinal: number; mime: string | null; bytes: string | null };
export type GenerationDetail = GenerationSummary & { outputs: GenerationOutput[] };
