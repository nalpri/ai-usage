#!/bin/sh
# Builds the production web application of a source copy, at one fixed path whatever the host.
# Runs as root of a new user, mount, PID and network namespace: the mounts below never reach the host, no process
# outlives the build, and it downloads nothing.
# Arguments: <source copy> <empty directory> <bun> <home directory of the operator>.
set -eu
source=$1
staging=$2
bun=$3
operator=$4

mount --make-rprivate /
mount -t tmpfs -o mode=0700 tmpfs "$staging"
mkdir "$staging/reference" "$staging/home" "$staging/bin"
mount --bind "$source" "$staging/reference"
# Mounted and not linked: whatever hides its place below does not hide it here.
: > "$staging/bin/bun"
mount --bind "$bun" "$staging/bin/bun"
ln -s bun "$staging/bin/node"
# Scoped style names derive from absolute paths, so the path is part of the output.
mount --move "$staging" /tmp
# The build runs the code of hundreds of packages. None of it needs a file of the operator.
mount -t tmpfs -o mode=0700,ro tmpfs "$operator"

export HOME=/tmp/home TMPDIR=/tmp PATH="/tmp/bin:$PATH"
cd /tmp/reference
bun --no-env-file run --filter @ai-usage/design-system build
cd apps/web
exec bun --no-env-file run build
