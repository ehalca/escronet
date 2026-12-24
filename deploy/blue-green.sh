#!/usr/bin/env bash
# Blue/green deploy of the escronet stack on the prod host (docs/ci-cd.md, section 6).
# Run by .github/workflows/server.yml on the self-hosted runner, from a checkout of
# the repo. Usage:
#
#   deploy/blue-green.sh <tag>      e.g. sha-1a2b3c4 (images ehalca/escronet:backend-<tag> …)
#
# Environment:
#   DEPLOY_DIR       stack directory on the host (default ~/escronet)
#   BACKUP_KEY       passphrase for the encrypted pg_dump (required)
#   WATCH_SECONDS    how long to watch the new colour before stopping the old (default 600)
#   SKIP_TRANSCRIBER set to 1 to leave the transcriber as it is
#
# Steps: sync config → backup → pull → migrations → start the idle colour → smoke
# test → switch nginx → watch (roll back on failure) → stop the old colour →
# transcriber → prune old images.
set -euo pipefail

TAG="${1:?usage: blue-green.sh <tag>}"
REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
DEPLOY_DIR="${DEPLOY_DIR:-$HOME/escronet}"
WATCH_SECONDS="${WATCH_SECONDS:-600}"
REGISTRY="ehalca/escronet"
BACKEND_IMAGE="$REGISTRY:backend-$TAG"
FRONTEND_IMAGE="$REGISTRY:frontend-$TAG"
TRANSCRIBER_IMAGE_NEW="$REGISTRY:transcriber-$TAG"
: "${BACKUP_KEY:?BACKUP_KEY is required}"

log() { printf '\n[%s] %s\n' "$(date -u +%H:%M:%S)" "$*"; }
cd "$DEPLOY_DIR"
dc() { docker compose -f prod-docker-compose.yml "$@"; }

# ── state ────────────────────────────────────────────────────────────────────
# .env holds the image of each colour; nginx/upstreams/active holds the live colour.
touch .env
mkdir -p nginx/upstreams backups
get_env() { grep -E "^$1=" .env | tail -1 | cut -d= -f2- || true; }
set_env() {
  if grep -qE "^$1=" .env; then sed -i "s|^$1=.*|$1=$2|" .env; else echo "$1=$2" >> .env; fi
}
ACTIVE="$(cat nginx/upstreams/active 2>/dev/null || echo blue)"
if [ "$ACTIVE" = blue ]; then IDLE=green; else IDLE=blue; fi
IDLE_UP="$(echo "$IDLE" | tr a-z A-Z)"
log "live colour: $ACTIVE, deploying $TAG to $IDLE"

write_upstreams() {
  local colour="$1"
  printf 'upstream escronet_backend { server backend-%s:3010; }\n' "$colour" > nginx/upstreams/backend.conf
  printf 'upstream escronet_frontend { server frontend-%s:3011; }\n' "$colour" > nginx/upstreams/frontend.conf
}
switch_to() {
  local colour="$1"
  write_upstreams "$colour"
  if ! dc exec -T nginx nginx -t -q; then
    write_upstreams "$ACTIVE"
    echo "nginx rejected the config for $colour" >&2
    return 1
  fi
  dc exec -T nginx nginx -s reload
  echo "$colour" > nginx/upstreams/active
}

# ── 1. config from the repo ──────────────────────────────────────────────────
log "syncing compose file and nginx config"
cp "$REPO_DIR/prod-docker-compose.yml" prod-docker-compose.yml
cp "$REPO_DIR/nginx/conf.d/app.conf" nginx/conf.d/app.conf

# ── 2. backup ────────────────────────────────────────────────────────────────
STAMP="$(date -u +%Y%m%d-%H%M%S)"
BACKUP="backups/escronet-$STAMP-$TAG.dump.enc"
log "backup → $BACKUP"
dc exec -T postgres pg_dump -U escronet -d escronet -Fc \
  | openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -pass env:BACKUP_KEY > "$BACKUP"
if [ "$(stat -c %s "$BACKUP")" -lt 1024 ]; then echo "backup is suspiciously small" >&2; exit 1; fi
find backups -name 'escronet-*.dump.enc' -mtime +14 -delete
# Restore: openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass env:BACKUP_KEY -in FILE \
#          | docker compose -f prod-docker-compose.yml exec -T postgres pg_restore -U escronet -d escronet --clean

# ── 3. images ────────────────────────────────────────────────────────────────
log "pulling $TAG images"
# The runner builds on this host, so the image is usually here already.
pull() { docker pull -q "$1" || docker image inspect "$1" >/dev/null; }
pull "$BACKEND_IMAGE"
pull "$FRONTEND_IMAGE"
[ "${SKIP_TRANSCRIBER:-0}" = 1 ] || pull "$TRANSCRIBER_IMAGE_NEW"

# ── 4. migrations (one-shot, before any new code serves traffic) ─────────────
# Outside a contract (step C) release they only add things, so the live colour
# keeps working on the new schema.
set_env "BACKEND_${IDLE_UP}_IMAGE" "$BACKEND_IMAGE"
set_env "FRONTEND_${IDLE_UP}_IMAGE" "$FRONTEND_IMAGE"
log "running migrations"
dc run --rm --no-deps "backend-$IDLE" node node_modules/typeorm/cli.js migration:run -d dist/database/data-source.js

# ── 5. start the idle colour ─────────────────────────────────────────────────
log "starting backend-$IDLE and frontend-$IDLE"
dc up -d --no-deps --force-recreate "backend-$IDLE" "frontend-$IDLE"

probe() { dc exec -T nginx wget -q -O /dev/null -T 5 "$1"; }
log "smoke test"
ok=0
for _ in $(seq 1 45); do
  if probe "http://backend-$IDLE:3010/api/health" && probe "http://frontend-$IDLE:3011/"; then ok=1; break; fi
  sleep 2
done
if [ "$ok" != 1 ]; then
  echo "backend-$IDLE / frontend-$IDLE did not become healthy; the live colour is untouched" >&2
  dc logs --tail 50 "backend-$IDLE" "frontend-$IDLE" >&2 || true
  dc stop "backend-$IDLE" "frontend-$IDLE"
  exit 1
fi

# ── 6. switch ────────────────────────────────────────────────────────────────
log "switching nginx to $IDLE"
switch_to "$IDLE"

# ── 7. watch, roll back on failure ───────────────────────────────────────────
public() {
  curl -fsS -o /dev/null --max-time 10 --resolve escronet.com:443:127.0.0.1 "https://escronet.com$1"
}
log "watching $IDLE for ${WATCH_SECONDS}s"
fails=0
end=$(( $(date +%s) + WATCH_SECONDS ))
while [ "$(date +%s)" -lt "$end" ]; do
  if public /api/health && public /; then fails=0; else fails=$((fails + 1)); echo "check failed ($fails)"; fi
  if [ "$fails" -ge 3 ]; then
    log "ROLLBACK: $IDLE failed 3 checks in a row, switching back to $ACTIVE"
    switch_to "$ACTIVE"
    dc logs --tail 80 "backend-$IDLE" >&2 || true
    dc stop "backend-$IDLE" "frontend-$IDLE"
    echo "rolled back to $ACTIVE; migrations stay applied (backup: $BACKUP)" >&2
    exit 1
  fi
  sleep 20
done

# ── 8. stop the old colour ───────────────────────────────────────────────────
log "stopping backend-$ACTIVE and frontend-$ACTIVE"
dc stop "backend-$ACTIVE" "frontend-$ACTIVE" || true

# ── 9. transcriber ───────────────────────────────────────────────────────────
# One GPU, one worker: recreate it. stop_grace_period lets it finish the chunk in
# hand; queued jobs wait for the new worker (the backend gives a job 120 s).
if [ "${SKIP_TRANSCRIBER:-0}" != 1 ]; then
  log "updating transcriber"
  set_env TRANSCRIBER_IMAGE "$TRANSCRIBER_IMAGE_NEW"
  dc up -d --no-deps transcriber
fi

# ── 10. prune ────────────────────────────────────────────────────────────────
# Keep the images named in .env (live and previous colour); drop older escronet tags.
log "pruning old escronet images"
keep="$(cut -d= -f2- .env | sort -u)"
docker images "$REGISTRY" --format '{{.Repository}}:{{.Tag}}' | grep -E ':(backend|frontend|transcriber)-sha-' \
  | while read -r img; do echo "$keep" | grep -qxF "$img" || docker rmi "$img" >/dev/null || true; done
docker image prune -f >/dev/null

log "done: $IDLE is live with $TAG"
