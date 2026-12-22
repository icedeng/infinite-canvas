import { randomUUID } from "node:crypto";
import express, { type ErrorRequestHandler } from "express";
import { ZodError } from "zod";
import { auth } from "./auth.js";
import { config } from "./config.js";
import { db } from "./db.js";
import { ApiError } from "./session.js";
import { users } from "./users.js";
import { projects } from "./projects.js";
import { library } from "./library.js";
import { overview } from "./overview.js";

const app = express();
app.disable("x-powered-by");
app.use((req, res, next) => {
    res.locals.requestId = randomUUID();
    res.set({ "Cache-Control": "private, no-store", "X-Request-Id": res.locals.requestId });
    if (!["HEAD", "GET"].includes(req.method) && (req.get("origin") !== config.CANVAS_ORIGIN || !req.is("application/json"))) {
        throw new ApiError(403, "请求来源或格式无效");
    }
    next();
});
app.use("/api/canvas/projects", express.json({ limit: config.CANVAS_PROJECT_BYTES }), projects);
app.use("/api/canvas/library", express.json({ limit: config.CANVAS_PROJECT_BYTES }), library);
app.use(express.json());
app.use("/api/canvas/auth", auth);
app.use("/api/canvas/admin/users", users);
app.use("/api/canvas/admin", overview);
if (process.env.CANVAS_MASTER_KEY_FILE) {
    await db.query("SELECT 1 FROM canvas.channel_settings, canvas.channel_keys, canvas.model_policy LIMIT 0");
    const { channels, policies } = await import("./channels.js");
    app.use("/api/canvas/channels", channels);
    app.use("/api/canvas/admin/model-policies", policies);
}
if (process.env.CANVAS_MASTER_KEY_FILE && process.env.CANVAS_S3_ORIGINS) {
    await db.query("SELECT 1 FROM canvas.storage_profiles, canvas.assets LIMIT 0");
    const { profiles } = await import("./profiles.js");
    const { assets } = await import("./assets.js");
    app.use("/api/canvas/admin/storage-profiles", profiles);
    app.use("/api/canvas/assets", assets);
}
app.use((_req, res) => res.status(404).json({ error: "接口不存在" }));
const handleError: ErrorRequestHandler = (error, _req, res, _next) => {
    if (error instanceof ApiError) res.status(error.status).json({ error: error.message });
    else if (error instanceof ZodError || error.type === "entity.parse.failed") res.status(400).json({ error: "请检查提交内容和格式" });
    else if (error.type === "entity.too.large") res.status(413).json({ error: "请求内容超过服务允许的大小" });
    else {
        console.error("画布服务请求失败", res.locals.requestId, error.code ?? error.name);
        res.status(500).json({ error: "服务暂不可用，请稍后重试", requestId: res.locals.requestId });
    }
};
app.use(handleError);

await db.query("SELECT 1 FROM canvas.users, canvas.sessions, canvas.invitations, canvas.projects, canvas.project_assets, canvas.libraries, canvas.library_assets LIMIT 0");
await db.query("SELECT 'canvas.audit_logs'::regclass");
const server = app.listen(config.CANVAS_PORT, "127.0.0.1", () => console.log(`Canvas API 启动于 127.0.0.1:${config.CANVAS_PORT}`));
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => server.close(() => void db.end()));
