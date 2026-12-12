#!/bin/bash
# Run a command with the operator's credentials loaded from ~/.config (never copied into this tree), e.g.
#   scripts/with-env.sh npx next dev -p 3101
set -euo pipefail
load() { [ -f "$1" ] && { set -a; . "$1"; set +a; } || true; }
load ~/.config/coingecko/coingecko.env
if [ -f ~/.config/rpcfast/env ]; then
  eval "$(grep -E '^(export )?RPC_(URL|TOKEN)=' ~/.config/rpcfast/env | sed -E 's/^(export )?RPC_/export SOLANA_RPC_/')"
fi
[ "${LANDED_NO_UPSTASH:-}" = "1" ] || load ~/.config/upstash/rekindle.env
exec "$@"
