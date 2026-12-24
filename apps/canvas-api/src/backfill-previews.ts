import { db } from "./db.js";
import { timing } from "./media.js";
import { missingPreviews, savePreview } from "./output-previews.js";

try {
    const apply = process.argv[2] === "--apply" && process.argv.length === 3;
    const rows = await missingPreviews();
    const images = rows.filter(row => row.kind === "image").length;
    console.log(apply ? "补录" : "预演", { images, videos: rows.length - images });
    if (apply) {
        let failed = 0;
        for (const row of rows) {
            if (!await savePreview(row, AbortSignal.timeout(timing.CANVAS_MEDIA_SECONDS * 1000))) failed++;
        }
        console.log({ completed: rows.length - failed, failed });
        if (failed) process.exitCode = 1;
    }
} finally { await db.end(); }
