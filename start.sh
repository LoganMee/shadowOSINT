#!/bin/sh
cd "$(dirname "$0")"
( sleep 1; (xdg-open http://localhost:8765/ || open http://localhost:8765/) >/dev/null 2>&1 ) &
exec node tools/serve.js 8765
