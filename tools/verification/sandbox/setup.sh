#!/bin/sh
# Builds the file system one sandbox sees, then becomes its first process.
# Runs as root of a new user, mount, PID, network, UTS and IPC namespace: none of it reaches the host.
# Arguments: <root> <spec>. Each spec line is `ro <host path> <inner path>` or `rw <host path> <inner path>`.
# Standard input is a pipe the runner holds: the sandbox ends when the runner does, however that happens.
set -eu
root=$1
spec=$2
tab=$(printf '\t')

mount --make-rprivate /
mount -t tmpfs -o mode=0755,size=1m tmpfs "$root"
mkdir -p "$root/proc" "$root/dev" "$root/etc" "$root/mnt"

while IFS="$tab" read -r access source target; do
  if [ -d "$source" ]; then
    mkdir -p "$root$target"
  else
    mkdir -p "$root${target%/*}"
    # A file that replaces another one of a read-only mount finds its place taken.
    [ -e "$root$target" ] || : > "$root$target"
  fi
  # Not recursive: a mount below the source would keep its own, possibly writable, access.
  mount --bind "$source" "$root$target"
  if [ "$access" = ro ]; then
    mount -o remount,bind,ro "$root$target"
  fi
done < "$spec"

mount -t proc proc "$root/proc"
for device in null zero urandom; do
  : > "$root/dev/$device"
  mount --bind "/dev/$device" "$root/dev/$device"
done
printf 'fixture:x:0:0:fixture:/work/home:/bin/sh\n' > "$root/etc/passwd"
printf 'fixture:x:0:\n' > "$root/etc/group"
printf '127.0.0.1 localhost\n' > "$root/etc/hosts"
hostname fixture-host
ip link set lo up
# A process could otherwise leave this process table for a nested one of its own.
echo 0 > "$root/proc/sys/user/max_user_namespaces"

cd "$root"
pivot_root . mnt
umount -l /mnt
mount -o remount,bind,ro /

# The empty bounding set makes the mounts above final: no process started here can change them.
# It inherits every orphan and never waits for one. Ignoring their signal makes the kernel reap them: a process that
# ended is then gone, as on any host, instead of answering to its number for ever. Not every shell can ignore it.
echo ready
exec env --ignore-signal=CHLD setpriv --bounding-set=-all --inh-caps=-all --no-new-privs cat
