#!/bin/sh
# Builds the file system one sandbox sees, then becomes its first process.
# Runs as root of a new user, mount, PID, network, UTS and IPC namespace: none of it reaches the host.
# Arguments: <root> <spec>. Each spec line is `ro <host path> <inner path>` or `rw <host path> <inner path>`.
set -eu
root=$1
spec=$2
tab=$(printf '\t')

mount --make-rprivate /
mount -t tmpfs -o mode=0755,size=1m tmpfs "$root"
mkdir -p "$root/proc" "$root/dev" "$root/etc" "$root/.host"

while IFS="$tab" read -r access source target; do
  if [ -d "$source" ]; then
    mkdir -p "$root$target"
  else
    mkdir -p "$root${target%/*}"
    : > "$root$target"
  fi
  mount --rbind "$source" "$root$target"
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

cd "$root"
pivot_root . .host
umount -l /.host
rmdir /.host
mount -o remount,bind,ro /

# The empty bounding set makes the mounts above final: no process started here can change them.
echo ready
exec setpriv --bounding-set=-all --inh-caps=-all --no-new-privs sleep 2147483647
