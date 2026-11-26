#!/bin/sh
set -eu

platform=${1:?Usage: build-release.sh mac|linux [electron-builder options]}
shift
case "$platform" in
  mac) target=dmg ;;
  linux) target=deb ;;
  *) echo "Unknown release platform: $platform" >&2; exit 1 ;;
esac

root=$(git rev-parse --show-toplevel)
cd "$root"
if [ -n "$(git status --porcelain)" ]; then
  echo 'Release builds require a clean Git checkout.' >&2
  exit 1
fi
tag=${AGENT_TIMER_RELEASE_TAG:-$(git describe --tags --exact-match --match 'v[0-9]*' HEAD 2>/dev/null || true)}
if ! printf '%s\n' "$tag" | grep -Eq '^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'; then
  echo 'Check out a release tag such as v0.2.0 before building.' >&2
  exit 1
fi
commit=$(git rev-parse --verify --quiet "refs/tags/$tag^{commit}" || true)
if [ "$commit" != "$(git rev-parse HEAD)" ]; then
  echo "The release tag $tag must point to the checked-out commit." >&2
  exit 1
fi

mkdir -p "$root/.release"
stage=$(mktemp -d "$root/.release/build.XXXXXX")
trap 'rm -rf "$stage"' EXIT
git archive --format=tar --output="$stage/source.tar" "$commit"
tar -xf "$stage/source.tar" -C "$stage"
rm "$stage/source.tar"
cd "$stage"

node - "${tag#v}" "$commit" <<'JS'
const fs = require('node:fs')
const [version, sourceCommit] = process.argv.slice(2)
const manifest = require('./package.json')
const lock = require('./package-lock.json')
Object.assign(manifest, { version, sourceCommit })
lock.version = lock.packages[''].version = version
fs.writeFileSync('package.json', JSON.stringify(manifest, null, 2) + '\n')
fs.writeFileSync('package-lock.json', JSON.stringify(lock, null, 2) + '\n')
JS

echo "Building $tag from $commit"
npm ci
npm test
./node_modules/.bin/electron-builder "--$platform" "$target" --publish never "$@" "--config.directories.output=$root/dist"
