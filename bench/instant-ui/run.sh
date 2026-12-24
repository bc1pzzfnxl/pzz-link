#!/usr/bin/env bash
# Locked proof entry point for wish/instant-ui.
# Measurement notes: see the header of bench/instant-ui/run.ts.
# Do not edit anything in bench/instant-ui/ after the lock commit.
set -uo pipefail

cd "$(dirname "$0")/../.."

if ! bun run check; then
  echo "metric=NaNms equivalence=FAIL"
  exit 1
fi

exec bun bench/instant-ui/run.ts
