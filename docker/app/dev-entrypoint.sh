#!/bin/sh
# Development entrypoint: keeps the node_modules volume in sync with the
# bind-mounted package.json / package-lock.json, generates the Prisma clients,
# then runs the given command.
set -eu

cd /app

if [ ! -f package.json ]; then
  echo "[dev] /app/package.json not found. Is the project bind-mounted at /app?" >&2
  exit 1
fi

manifest_hash() {
  if [ -f package-lock.json ]; then
    cat package.json package-lock.json | sha256sum | cut -d' ' -f1
  else
    sha256sum package.json | cut -d' ' -f1
  fi
}

stamp=node_modules/.manifest-hash

if [ ! -f "$stamp" ] || [ "$(cat "$stamp")" != "$(manifest_hash)" ]; then
  if [ -f package-lock.json ]; then
    echo "[dev] Dependencies changed; running npm ci..."
    npm ci --no-audit --no-fund
  else
    echo "[dev] No package-lock.json; running npm install to create one..."
    npm install --no-audit --no-fund
  fi
  # Hash again afterwards: npm install may have just written the lockfile.
  manifest_hash > "$stamp"
  echo "[dev] Dependencies are up to date."
fi

# The Prisma clients are generated code and git-ignored, so a fresh checkout
# has none. Secondary dev containers (e.g. `ws`) skip regenerating once `app`
# has generated them so Turbopack's file watcher never sees churn on startup.
if [ "${SKIP_DEV_DB_GENERATE:-false}" != "true" ] || [ ! -f src/generated/prisma/control/client.ts ] || [ ! -f src/generated/prisma/tenant/client.ts ]; then
  echo "[dev] Generating Prisma clients..."
  npm run --silent db:generate
fi

exec "$@"
