#!/usr/bin/env bash
# Superstes CLI installer (macOS, Linux, Git Bash on Windows).
#   curl -fsSL {{origin}}/install.sh | bash
# Downloads the CLI tarball from the same site, checks its SHA-256 against /download/checksums.txt, then installs it
# with `npm i -g`. Nothing else is changed. Set SUPERSTES_SITE to install from another copy of the site.
set -euo pipefail

# everything runs from main(), called on the last line: a download cut short runs nothing
main() {
SITE="${SUPERSTES_SITE:-{{origin}}}"
SITE="${SITE%/}"
gold() { printf '\033[38;2;201;164;92m%s\033[0m\n' "$1"; }
fail() { printf 'superstes install: %s\n' "$1" >&2; exit 1; }

gold "✦ superstes · installing from $SITE"
command -v node >/dev/null 2>&1 || fail "Node.js 20 or newer is required (https://nodejs.org)"
command -v npm >/dev/null 2>&1 || fail "npm is required (it ships with Node.js)"
major="$(node -p 'process.versions.node.split(".")[0]')"
[ "$major" -ge 20 ] || fail "Node.js $major found; 20 or newer is required"

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
curl -fsSL "$SITE/download/checksums.txt" -o "$tmp/checksums.txt" || fail "could not fetch $SITE/download/checksums.txt"
line="$(grep -E '^[0-9a-f]{64}  superstes-[0-9]+\.[0-9]+\.[0-9]+\.tgz$' "$tmp/checksums.txt" | tail -n 1)"
[ -n "$line" ] || fail "no CLI tarball listed in checksums.txt"
want="${line%%  *}"
file="${line##*  }"
curl -fsSL "$SITE/download/$file" -o "$tmp/$file" || fail "could not fetch $file"

if command -v sha256sum >/dev/null 2>&1; then got="$(sha256sum "$tmp/$file" | cut -d' ' -f1)"
elif command -v shasum >/dev/null 2>&1; then got="$(shasum -a 256 "$tmp/$file" | cut -d' ' -f1)"
else fail "need sha256sum or shasum to verify the download"; fi
[ "$got" = "$want" ] || fail "SHA-256 mismatch for $file (expected $want, got $got); not installing"
echo "sha256 ok  $got  $file"

npm install --global --ignore-scripts --no-audit --no-fund "$tmp/$file"
gold "✦ installed: $(superstes --version 2>/dev/null || echo "run: npm bin -g")"
echo "next: superstes setup    then: superstes"
}
main "$@"
