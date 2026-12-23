#!/bin/sh
# Builds the production web application of a source copy, at one fixed path whatever the host.
# Runs as root of a new user, mount and network namespace: the mounts below never reach the host, and the build
# downloads nothing.
# Arguments: <source copy> <empty directory> <bun>.
set -eu
source=$1
staging=$2
bun=$3

mount --make-rprivate /
mount -t tmpfs -o mode=0700 tmpfs "$staging"
mkdir "$staging/reference" "$staging/home" "$staging/bin"
mount --bind "$source" "$staging/reference"
ln -s "$bun" "$staging/bin/bun"
ln -s "$bun" "$staging/bin/node"
# Scoped style names derive from absolute paths, so the path is part of the output.
mount --move "$staging" /tmp

export HOME=/tmp/home TMPDIR=/tmp PATH="/tmp/bin:$PATH"
cd /tmp/reference
bun --no-env-file run --filter @ai-usage/design-system build
cd apps/web
exec bun --no-env-file run build
