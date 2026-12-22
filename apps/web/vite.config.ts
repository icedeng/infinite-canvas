import { defineConfig } from "vite";
import { workbenchViteConfig } from "../../packages/workbench/vite";

export default defineConfig(({ mode, command }) => {
    const config = workbenchViteConfig(new URL("./", import.meta.url));
    if (mode !== "wayvia") return config;

    if (command === "serve") {
        const port = process.env.CANVAS_PORT;
        if (!port || !/^\d+$/.test(port)) throw new Error("请指定本机 Canvas API 的 CANVAS_PORT");
        config.server = { ...config.server, proxy: { "/api/canvas/": `http://127.0.0.1:${port}` } };
    }
    // 在解析入口前分离云端和纯 Web，登录、管理页均不初始化工作台插件。
    config.plugins?.push({
        name: "wayvia-entry",
        transformIndexHtml: {
            order: "pre",
            handler: (html) => html.replace("/src/main.tsx", "/src/wayvia.tsx"),
        },
    });
    return config;
});
