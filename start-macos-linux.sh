#!/bin/sh
set -eu
side_input_root=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
if ! command -v node >/dev/null 2>&1; then
  printf '%s\n' 'Node.js 22 or newer is required. Ask your agent to install it first.' >&2
  exit 1
fi
exec node "$side_input_root/bin/side-input.mjs" start
