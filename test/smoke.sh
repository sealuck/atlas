#!/usr/bin/env bash
# Smoke test: every script parses, and Atlas can build a map of its own repo.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

for f in "$root"/skills/atlas/*.mjs "$root"/skills/atlas/{flow,codex}/*.mjs "$root"/skills/flow/*.mjs "$root"/demo/*.mjs; do node --check "$f"; done

repo="$root"
if command -v cygpath >/dev/null 2>&1; then repo="$(cygpath -m "$root")"; fi
mkdir -p "$tmp/.atlas"
cat > "$tmp/.atlas/model.json" <<JSON
{"name":"atlas-self","repo":"$repo","root":{"id":"w","kind":"world","name":"atlas","children":[
  {"id":"skill","name":"Skill","paths":["skills/**"]},
  {"id":"demo","name":"Demo","paths":["demo/**"]}]}}
JSON
node "$root/skills/atlas/build.mjs" "$tmp/.atlas/model.json" --out "$tmp/out.html" --summary
test -s "$tmp/out.html"
grep -q "atlas-self" "$tmp/out.html"
echo "smoke ok"
