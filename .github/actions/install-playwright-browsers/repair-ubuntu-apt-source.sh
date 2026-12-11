#!/usr/bin/env bash
# Repair an EMPTY Ubuntu apt source before anything installs a package.
#
# Some ubuntu-26.04 runners on image 20261207.23.1 boot with a zero-byte
# /etc/apt/sources.list.d/ubuntu.sources (actions/runner-images#15501). Their
# `apt-get update` then reads only packages.microsoft.com and succeeds, and
# every Ubuntu package is "Unable to locate package". On 2026-12-10 that failed
# the webkit install of a release-candidate e2e job twice (cms-platform runs
# 48636928068 and 48649391544, refusing v0.1.217 and v0.1.218 until re-run).
#
# When the runner has NO uncommented Ubuntu archive source, this writes the
# standard deb822 file for the running release. A runner whose source is
# intact is left alone. It never fails the job: a repair it cannot make leaves
# the install to fail with apt's own message, which names the packages.
#
# APT_REPAIR_ROOT prefixes every path (a test seam; empty on a runner).
set -uo pipefail

root="${APT_REPAIR_ROOT:-}"
os_release="${root}/etc/os-release"
sources_dir="${root}/etc/apt/sources.list.d"
sources="${sources_dir}/ubuntu.sources"
legacy="${root}/etc/apt/sources.list"
mirrors="${root}/etc/apt/apt-mirrors.txt"
keyring="${root}/usr/share/keyrings/ubuntu-archive-keyring.gpg"

if [ ! -r "$os_release" ]; then
  echo "apt source check: no os-release; leaving apt sources alone."
  exit 0
fi
# shellcheck disable=SC1090 # os-release is a key=value file by specification.
os_id="$(. "$os_release" && printf '%s' "${ID:-}")"
codename="$(. "$os_release" && printf '%s' "${VERSION_CODENAME:-}")"
if [ "$os_id" != "ubuntu" ] || [ -z "$codename" ]; then
  echo "apt source check: not Ubuntu (ID=${os_id:-unset}); leaving apt sources alone."
  exit 0
fi

# An uncommented line that names an Ubuntu archive: a deb822 `URIs:` line in any
# *.sources file, or a one-line `deb` entry in any *.list file. Matched on the
# archive host or the runner's mirror list, NOT the word "ubuntu": the image's
# packages.microsoft.com/ubuntu/... source would otherwise count as one.
archive_re='(archive\.ubuntu\.com|ports\.ubuntu\.com|apt-mirrors\.txt)'
has_ubuntu_source() {
  local f
  for f in "$sources_dir"/*.sources; do
    [ -r "$f" ] || continue
    grep -Eqi "^[[:space:]]*URIs:.*${archive_re}" "$f" && return 0
  done
  for f in "$legacy" "$sources_dir"/*.list; do
    [ -r "$f" ] || continue
    grep -Eqi "^[[:space:]]*deb[[:space:]].*${archive_re}" "$f" && return 0
  done
  return 1
}

if has_ubuntu_source; then
  echo "apt source check: an Ubuntu archive source is configured."
  exit 0
fi

# The runner images point apt at a mirror list; keep that when it has entries,
# so a slow mirror still fails over. Otherwise use the public archive.
if [ -s "$mirrors" ]; then
  archive_uri="mirror+file:/etc/apt/apt-mirrors.txt"
else
  archive_uri="http://archive.ubuntu.com/ubuntu/"
fi
signed_by=""
[ -r "$keyring" ] && signed_by="Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg"

body="$(printf '%s\n' \
  "Types: deb" \
  "URIs: ${archive_uri}" \
  "Suites: ${codename} ${codename}-updates ${codename}-backports" \
  "Components: main restricted universe multiverse" \
  ${signed_by:+"$signed_by"} \
  "" \
  "Types: deb" \
  "URIs: http://security.ubuntu.com/ubuntu/" \
  "Suites: ${codename}-security" \
  "Components: main restricted universe multiverse" \
  ${signed_by:+"$signed_by"})"

SUDO=()
if [ ! -w "$sources_dir" ] && [ "$(id -u)" -ne 0 ]; then SUDO=(sudo); fi
if printf '%s\n' "$body" | "${SUDO[@]}" tee "$sources" >/dev/null; then
  echo "::warning::This runner had no Ubuntu apt source (an empty ubuntu.sources, actions/runner-images#15501). Wrote ${sources} for ${codename}; the next apt-get update reads it."
else
  echo "::warning::This runner has no Ubuntu apt source (actions/runner-images#15501) and ${sources} could not be written; Ubuntu packages will not install."
fi
exit 0
