#!/usr/bin/env bash
# 仅读取部署状态和聚合数量。运行此脚本不会执行发布或发起模型请求。
set -euo pipefail
host=${WAYVIA_SSH_HOST:-sub2api-hostodo}
site=https://canvas.wayvia.dev
state=$(ssh -T -o BatchMode=yes -o StrictHostKeyChecking=yes "$host" 'sudo -n bash -se' <<'REMOTE'
set -euo pipefail
cd /opt/infinite-canvas
printf 'web=%s\n' "$(readlink web/current)"
printf 'index_sha256=%s\n' "$(sha256sum web/current/index.html | cut -d' ' -f1)"
configured=$(sed -n 's/^CANVAS_RELEASE=\([a-f0-9]\{7,40\}\)$/\1/p' private/release.env)
image=$(docker inspect --format '{{.Config.Image}}' wayvia-canvas-api-1)
printf 'configured_api=%s\nimage=%s\n' "$configured" "$image"
docker inspect --format '{{.Name}} {{.State.Status}} {{.State.StartedAt}}' wayvia-canvas-api-1 sub2api-postgres sub2api-caddy
volume=$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/var/lib/wayvia/pending-media"}}{{.Name}} rw={{.RW}}{{end}}{{end}}' wayvia-canvas-api-1)
printf 'pending_volume=%s\n' "$volume"
df -h /opt/infinite-canvas /var/lib/docker
if [[ -z "$configured" || "$image" != "wayvia-canvas-api:$configured" || "$volume" != 'wayvia-canvas_pending-media rw=true' ]]; then
    echo 'API 版本或暂存卷与部署约定不一致，先检查现场。' >&2
    exit 1
fi
curl -fsS -o /dev/null -w 'loopback=%{http_code}\n' http://127.0.0.1:3108/api/canvas/site
docker exec -i wayvia-canvas-api-1 node --import tsx --input-type=module <<'JS'
import { db } from './src/db.ts';
import { readdir } from 'node:fs/promises';
try {
    const client = await db.connect();
    try {
        await client.query('BEGIN READ ONLY');
        const { rows: [schema] } = await client.query('SELECT current_database() AS db, current_user AS role, version FROM canvas.schema_version');
        console.log('database', schema);
        if (schema.db !== 'wayvia_canvas' || schema.role !== 'canvas_app') throw new Error();
        const { rows: [jobs] } = await client.query(`SELECT
            count(*) FILTER (WHERE t.status IN ('queued','running','waiting','archiving') OR j.lease IS NOT NULL)::int AS active,
            count(*) FILTER (WHERE t.status IN ('archive_failed','partial','unknown'))::int AS unresolved
            FROM canvas.generation_tasks t LEFT JOIN canvas.media_jobs j ON j.task_id=t.id`);
        console.log('tasks',jobs);
        if (jobs.active) console.log('有在途任务、暂停中的排队任务或未释放的租约，先核实再切换 API。');
        console.log('pending_files', (await readdir(process.env.CANVAS_PENDING_DIR)).length);
    } finally {
        client.release(true);
    }
} catch {
    console.error('数据库或暂存卷检查失败，任务状态未确认。');
    process.exitCode=1;
} finally { await db.end(); }
JS
REMOTE
) || { printf '%s\n' "$state"; echo '生产核查未完成。' >&2; exit 1; }
printf '%s\n' "$state"
expected=$(printf '%s\n' "$state" | sed -n 's/^index_sha256=//p')
actual=$(curl -fsS --compressed "$site/" | shasum -a 256 | cut -d' ' -f1)
[[ -n "$expected" && "$expected" == "$actual" ]] || { echo '公网首页和部署目录摘要不一致，请核对入口和缓存。' >&2; exit 1; }
echo '公网首页与部署目录一致。'
for path in site auth/me; do
    result=$(curl -sS -o /dev/null -w '%{http_code} %{content_type}' "$site/api/canvas/$path")
    printf '/api/canvas/%s %s\n' "$path" "$result"
    case "$path $result" in
        'site 200 application/json'*|'auth/me 401 application/json'*) ;;
        *) exit 1 ;;
    esac
done
