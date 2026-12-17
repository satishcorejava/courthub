#!/bin/sh
# Runs (or rolls back to) a CourtHub version on this server:   ./deploy.sh v1.2.0
# The release workflow calls it over SSH; you can also run it by hand.
# Order: backend first (it applies any database migrations as it starts), then the web image.
set -eu

VERSION="${1:-}"
case "$VERSION" in
  v[0-9]*) ;;
  *) echo "usage: $0 vX.Y.Z" >&2; exit 2 ;;
esac
cd "$(dirname "$0")"

for f in .env backend.env web.env Caddyfile docker-compose.yml; do
  [ -f "$f" ] || { echo "missing $f in $(pwd): see deploy/README.md" >&2; exit 1; }
done

PREVIOUS=$(sed -n 's/^COURTHUB_VERSION=//p' .env)
if grep -q '^COURTHUB_VERSION=' .env; then
  sed -i "s/^COURTHUB_VERSION=.*/COURTHUB_VERSION=$VERSION/" .env
else
  echo "COURTHUB_VERSION=$VERSION" >> .env
fi
echo "Deploying $VERSION (was ${PREVIOUS:-none})"

if ! docker compose pull backend web; then
  echo "Could not pull $VERSION; keeping ${PREVIOUS:-the current version}" >&2
  [ -n "$PREVIOUS" ] && sed -i "s/^COURTHUB_VERSION=.*/COURTHUB_VERSION=$PREVIOUS/" .env
  exit 1
fi

docker compose up -d --wait --wait-timeout 300 backend
docker compose up -d --wait --wait-timeout 120 web caddy

docker image prune -f >/dev/null
echo "$VERSION is running. To go back: $0 ${PREVIOUS:-<previous version>}"
