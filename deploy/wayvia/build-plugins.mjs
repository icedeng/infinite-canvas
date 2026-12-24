import { execFileSync } from "node:child_process";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

// 每次使用新目录。只执行本批已核对的插件构建脚本，不扫描开发目录。
const output = resolve(process.argv[2]);
await mkdir(output);
const records = [];
for (const id of ["director-desk", "panorama", "multi-format-renderer", "api-stats", "themes", "template"]) {
    execFileSync(process.execPath, ["build.mjs", "--wayvia"], {
        cwd: new URL(`../../plugins/${id}/`, import.meta.url),
        env: { ...process.env, CANVAS_PLUGIN_BUILD_DIR: output }, stdio: "inherit",
    });
    const pointer = join(output, id, "development.json");
    const record = JSON.parse(await readFile(pointer, "utf8"));
    if (record.package.infiniteCanvas.id !== id) throw new Error(`插件身份不符 ${id}`);
    records.push({ ...record, pluginApi: 3, dependencies: [] });
    await unlink(pointer);
    console.log(id, record.package.version, record.clientFiles.generation);
}
await writeFile(join(output, "reviewed.json"), JSON.stringify(records, null, 2));
