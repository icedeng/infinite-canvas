import { z } from "zod";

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
