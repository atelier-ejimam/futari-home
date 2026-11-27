#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"

if command -v node >/dev/null 2>&1; then
  NODE_BIN="$(command -v node)"
else
  printf '%s\n' 'Node.js was not found. Install Node.js 24 or later.' >&2
  exit 127
fi

if command -v pnpm >/dev/null 2>&1; then
  PNPM_BIN="$(command -v pnpm)"
else
  printf '%s\n' 'pnpm was not found. Enable Corepack (`corepack enable`) or install pnpm.' >&2
  exit 127
fi

export WRANGLER_SEND_METRICS=false

cd "$ROOT"
command_name="${1:-help}"
if (($#)); then shift; fi

WRANGLER=("$PNPM_BIN" exec wrangler)

case "$command_name" in
  install)
    exec "$PNPM_BIN" install --frozen-lockfile "$@"
    ;;
  local-migrate)
    exec "$PNPM_BIN" run db:migrate:local "$@"
    ;;
  typecheck|test)
    exec "$PNPM_BIN" run "$command_name" "$@"
    ;;
  dev)
    exec "$PNPM_BIN" run dev "$@"
    ;;
  check)
    if (($#)); then printf '%s\n' 'check takes no extra arguments.' >&2; exit 2; fi
    "$PNPM_BIN" run typecheck
    exec "$PNPM_BIN" run test
    ;;
  build)
    if (($#)); then printf '%s\n' 'build takes no extra arguments.' >&2; exit 2; fi
    "$PNPM_BIN" run typecheck
    exec "$PNPM_BIN" run build
    ;;
  backup)
    if (($#)); then printf '%s\n' 'backup takes no extra arguments.' >&2; exit 2; fi
    umask 077
    mkdir -p .local/backups
    chmod 700 .local .local/backups 2>/dev/null || true
    backup_file=".local/backups/futari-home-$(date '+%Y%m%d-%H%M%S')-$$.sql"
    "${WRANGLER[@]}" d1 export futari-home-db --remote --output "$backup_file"
    chmod 600 "$backup_file"
    printf 'Backup saved: %s\n' "$backup_file"
    ;;
  migrate)
    if (($#)); then printf '%s\n' 'migrate takes no extra arguments.' >&2; exit 2; fi
    "$ROOT/scripts/app.sh" backup
    exec "${WRANGLER[@]}" d1 migrations apply futari-home-db --remote
    ;;
  deploy)
    if (($#)); then printf '%s\n' 'deploy takes no extra arguments.' >&2; exit 2; fi
    if [[ "${FUTARI_ACCESS_READY:-}" != "1" ]]; then
      printf '%s\n' 'Set FUTARI_ACCESS_READY=1 only after confirming Cloudflare Access protects the Worker and its production/preview URLs.' >&2
      exit 2
    fi
    "$ROOT/scripts/app.sh" build
    exec "${WRANGLER[@]}" deploy
    ;;
  bootstrap)
    if (($#)); then printf '%s\n' 'bootstrap takes no extra arguments.' >&2; exit 2; fi
    exec "${WRANGLER[@]}" deploy --config wrangler.bootstrap.jsonc
    ;;
  configure-secrets)
    if (($#)); then printf '%s\n' 'configure-secrets takes no extra arguments.' >&2; exit 2; fi
    exec "$NODE_BIN" "$ROOT/scripts/configure-secrets.mjs"
    ;;
  cf)
    exec "${WRANGLER[@]}" "$@"
    ;;
  help|-h|--help)
    cat <<'HELP'
Usage: scripts/app.sh <dev|check|build|backup|migrate|deploy|bootstrap|configure-secrets|cf>

  dev      Run Vite and the local Worker
  check    Run typecheck and the focused Vitest suite
  build    Typecheck and build the production assets
  backup   Export the remote D1 database to a private .local/backups file
  migrate  Back up the remote D1 database, then apply migrations
  deploy   Build, then deploy after Access is confirmed (requires FUTARI_ACCESS_READY=1)
  bootstrap Deploy the closed 503-only Worker used for initial Access setup
  configure-secrets Configure production secrets from private .local files
  cf       Run wrangler with the project config (pass-through)

Before the first deployment, set FUTARI_APP_URL to the app's HTTPS URL
(e.g. https://futari-home.<your-subdomain>.workers.dev) for
configure-secrets and detect-access.
HELP
    ;;
  *)
    printf 'Unknown command: %s\n' "$command_name" >&2
    exit 2
    ;;
esac
