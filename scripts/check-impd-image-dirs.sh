#!/usr/bin/env bash
# Check that each image record impd holds on the host has its build folder. switch-geoffcloud.sh
# runs it after nixie reports ready, so impd answers, and before it moves deployed/host:
#
#   bash scripts/check-impd-image-dirs.sh <host>
#
# impd 8.18.0 and later keeps an image it adds in /var/lib/imp/artifacts/<id>/rootfs.ext4 inside
# imp-host, where <id> is the record's id, and keeps each image from before that release in
# /var/lib/imp/images/<folder>/rootfs.ext4, where the folder is the record's digest without a
# leading `sha256:` (buildImagePaths and toDigestHex in
# zgeoff/impz packages/daemon/src/vm/storage/data-layout.ts, the same at v4.2.4, v5.0.0 and v6.0.1). Each
# kind of record has its own digest form, at both releases: `sha256:<hex>` for an OCI image,
# `imp-build-<hex>` for an image a builder imp adds or builds
# (packages/daemon/src/imps/images/build/guest-build.ts), and `imp-<uuid>` for a template made
# from an imp (packages/daemon/src/imps/images/template-service.ts). A database restored across a preview-image change can name an image whose folder a
# later impd removed, and the preview-image unit sees the name at its reference and adds nothing,
# so every imp boot from it fails with ENOENT on rootfs.ext4. The check lists the records with
# `impz image ls --json` and the folders that hold a rootfs.ext4 with one `podman exec`, both over
# ssh.
# It prints one line and exits 0 when every record has its folder. It exits 1 and names each record
# without one, or a record whose digest names no folder name, such as one that holds a `/`; an ssh
# failure stops it with ssh's exit code.
set -euo pipefail

if [ "$#" -ne 1 ]; then
  echo "usage: check-impd-image-dirs.sh <host>" >&2
  exit 2
fi
host="$1"
data_dir=/var/lib/imp

records="$(ssh -o BatchMode=yes "$host" "podman exec imp-host impz image ls --json")"
# one `<name> <digest> <id>` line per record
pairs="$(jq -r '.[] | "\(.name) \(.digest) \(.id)"' <<< "$records")"
if [ -z "$pairs" ]; then
  echo "== impd holds no image"
  exit 0
fi
# the folders that hold a rootfs.ext4, one folder name a line: a digest hex under images/, or an
# artifact id under artifacts/
dirs="$(ssh -o BatchMode=yes "$host" "podman exec imp-host sh -c 'cd $data_dir && for d in images/* artifacts/*; do if [ -f \"\$d/rootfs.ext4\" ]; then echo \"\${d#*/}\"; fi; done'")"

problems=()
names=()
while read -r name digest id; do
  if [[ ! "$digest" =~ ^(sha256:)?([A-Za-z0-9][A-Za-z0-9._-]*)$ ]]; then
    problems+=("impd's image $name has the digest '$digest', which names no image folder")
  elif ! grep -qxF "${BASH_REMATCH[2]}" <<< "$dirs" && ! grep -qxF "$id" <<< "$dirs"; then
    problems+=("impd's image $name has no rootfs.ext4 in $data_dir/images/${BASH_REMATCH[2]} or $data_dir/artifacts/$id")
  fi
  names+=("$name")
done <<< "$pairs"
if [ "${#problems[@]}" != 0 ]; then
  printf '%s\n' "${problems[@]}" >&2
  echo "re-add each image from its reference with \`impz image add <ref> --name <name>\`" \
    "(docs/runbooks/restore-geoff-cloud.md, Roll impd's database back)" >&2
  exit 1
fi
listed="${names[*]}"
echo "== impd's images have their build folders: ${listed// /, }"
