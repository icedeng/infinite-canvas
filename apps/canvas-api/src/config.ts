import { z } from "zod";

const seconds = z.coerce.number().int().positive();
export const config = z.object({
    CANVAS_ORIGIN: z.string().url().refine(value => {
        const url = new URL(value);
        return url.origin === value && (url.protocol === "https:" || ["http://localhost", "http://127.0.0.1"].includes(`${url.protocol}//${url.hostname}`));
    }),
    CANVAS_PORT: z.coerce.number().int().positive(),
    CANVAS_REGISTRATION_PROXY: z.literal("caddy").optional(),
    CANVAS_INVITE_SECONDS: seconds,
    CANVAS_RESET_SECONDS: seconds,
    CANVAS_SESSION_SECONDS: seconds,
    CANVAS_PROJECT_BYTES: z.coerce.number().int().positive().optional(),
    CANVAS_PROJECT_CONFLICT: z.enum(["overwrite", "reject"]).optional(),
    CANVAS_LIST_SECONDS: seconds.optional(),
    CANVAS_TEXT_SECONDS: seconds.optional(),
    CANVAS_MODEL_BYTES: z.coerce.number().int().positive().optional(),
}).parse(process.env);
