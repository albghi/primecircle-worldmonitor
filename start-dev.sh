#!/bin/bash
# World Monitor — Local dev launcher
# Usage: ./start-dev.sh

set -e
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR"

echo "🚀 Starting World Monitor dev environment..."

# 1. Ensure Redis is running
if ! redis-cli ping 2>/dev/null | grep -q PONG; then
  echo "▶  Starting Redis..."
  brew services start redis
  sleep 1
fi
echo "✅ Redis: running"

# 2. Start the Redis REST proxy (Upstash-compatible HTTP layer)
if lsof -ti:8079 > /dev/null 2>&1; then
  echo "✅ Redis REST proxy: already running on :8079"
else
  echo "▶  Starting Redis REST proxy on :8079..."
  SRH_TOKEN=local-dev-token PORT=8079 REDIS_URL=redis://127.0.0.1:6379 \
    node docker/redis-rest-proxy.mjs &
  sleep 1
  echo "✅ Redis REST proxy: started"
fi

# 3. Start Vite dev server
echo "▶  Starting Vite dev server..."
npm run dev
