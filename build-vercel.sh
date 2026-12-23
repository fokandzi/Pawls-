#!/usr/bin/env bash
# PRODUCTION BUILD HELPER (called only by go-live.sh; not a standalone deploy).
# Produce a Vercel Build Output API bundle (.vercel/output) for this site, then
# deploy it with:  bunx vercel deploy --prebuilt
#
# Why Build Output API instead of Vercel's Vite/framework detection:
#  - TanStack Start emits a host-agnostic fetch handler (dist/server/server.js)
#    that dynamic-imports its own ./assets chunks and externalizes node deps.
#    Letting Vercel trace/detect that is fragile.
#  - Bundling it into one self-contained file (deps + dynamic chunks inlined) in a
#    single render.func removes all tracing/detection risk. vercel-entry.ts adapts
#    the Node (req,res) launcher to the web fetch handler.
set -euo pipefail
cd "$(dirname "$0")"
umask 002

echo "[1/3] vite build (light — safe under the sandbox memory cap)"
# The workspace starts as sources only (deps live with the image's pre-built
# placeholder copy); no-op once node_modules is current.
bun install
# TanStack's client + SSR passes need a larger V8 heap than the sandbox default.
# Preserve an explicitly supplied value, but default to 512 MB for production builds.
export NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=512}"
bun run build

echo "[2/3] assemble .vercel/output (Build Output API v3)"
rm -rf .vercel/output
mkdir -p .vercel/output/functions/render.func
cp -R dist/client .vercel/output/static
rm -f .vercel/output/static/index.html   # SSR owns "/", not a static shell

echo "[3/3] bundle SSR handler + deps into the render function"
bun build vercel-entry.ts --target node \
  --outfile .vercel/output/functions/render.func/index.mjs

cat > .vercel/output/functions/render.func/.vc-config.json <<'JSON'
{ "runtime": "nodejs22.x", "handler": "index.mjs", "launcherType": "Nodejs", "supportsResponseStreaming": true }
JSON
# crons: daily mail_log retention sweep. Vercel calls the path with
# `Authorization: Bearer $CRON_SECRET`; the handler is fail-closed while
# CRON_SECRET is unset AND while MAIL_LOG_PURGE_ENABLED is not "1" (default:
# off — the 264 existing rows are SEC-2026-001 / CNIL evidence). The sweep also
# runs hourly inside sendMail under the same gate, so this schedule is a
# backstop, not the only trigger.
cat > .vercel/output/config.json <<'JSON'
{ "version": 3, "routes": [ { "handle": "filesystem" }, { "src": "/(.*)", "dest": "/render" } ], "crons": [ { "path": "/api/cron/purge-mail-log", "schedule": "0 3 * * *" } ] }
JSON

echo "done -> .vercel/output ready for: bunx vercel deploy --prebuilt"
