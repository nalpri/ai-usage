#!/bin/sh
# Starts one program of the last `bun run build` in the place of this shell:
# `sh tools/start-production-program.sh <program> [arguments]`.
# Standard output is for what the program answers, so nothing is written there.
root=$(cd "$(dirname "$0")/.." && pwd) || exit 1
program="$root/.output-build/app/bin/$1"
shift
if [ ! -x "$program" ]; then
  echo "There is no $program yet. Build the application with: bun run build" >&2
  exit 1
fi
exec "$program" "$@"
