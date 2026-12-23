#!/bin/sh
set -eu

TAG="v0.2.4"
SPEC="${MCA_INSTALL_SPEC:-github:manguito-code-agency/manguito-code-agency#${TAG}}"

fail() {
  printf 'mca install: %s\n' "$1" >&2
  exit 1
}

command -v node >/dev/null 2>&1 || fail "Node.js 22 or newer is required; install it from https://nodejs.org and run again"
node_major=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)
[ "$node_major" -ge 22 ] 2>/dev/null || fail "Node.js 22 or newer is required (found $(node -v 2>/dev/null || echo unknown)); upgrade it and run again"
command -v npx >/dev/null 2>&1 || fail "npx is required; it ships with Node.js, reinstall Node.js 22 or newer"

command_name=init
if [ "${1:-}" = "update" ]; then
  command_name=update
  shift
fi

target=""
previous=""
for arg in "$@"; do
  if [ "$previous" = "--workspace" ]; then
    target=$arg
  fi
  case "$arg" in
    --workspace=*) target=${arg#--workspace=} ;;
  esac
  previous=$arg
done

if [ "$command_name" = "init" ] && command -v git >/dev/null 2>&1; then
  if git_root=$(git -C "${target:-.}" rev-parse --show-toplevel 2>/dev/null); then
    fail "Refusing to install inside the git work tree ${git_root}; run it from the workspace folder that holds your repos"
  fi
fi

if [ "$command_name" = "update" ]; then
  exec npx -y "$SPEC" update "$@"
fi

exec npx -y "$SPEC" init "$@"
