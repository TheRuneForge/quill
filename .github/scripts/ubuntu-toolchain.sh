#!/bin/sh
# Installs toolchain packages from the Ubuntu APT repositories and puts them
# first on PATH.
#
#   sh .github/scripts/ubuntu-toolchain.sh nodejs npm python3
#
# The runner is ubuntu-latest, which follows the Ubuntu LTS. Ubuntu changes the
# packages of a release only through the maintenance and security updates it
# publishes for it (<release>-updates and <release>-security): fixes within the
# series for most packages, and for some, such as Rust, newer versions as well.
# Updating the package index and installing the unversioned packages gives the
# newest versions Ubuntu has published for the release of those packages, and of
# any dependency that version needs. It does not upgrade other installed packages,
# nor dependencies that are already satisfied, which `apt upgrade` would; for the
# requested packages the result is the same. When GitHub moves the label, the next
# release's series arrives on its own. Do not use packages whose names carry a
# version (python3.14, rustc-1.93) or pin a version.
#
# The runner image also has third-party APT sources (for example NodeSource).
# Only the Ubuntu archive is trusted here. After the install the script checks every
# source apt-cache policy lists for each installed version (the dpkg status row
# aside) and fails unless all of them have Origin: Ubuntu in their Release file. A
# third-party source that offers the same version fails the check even if APT
# took the package from Ubuntu, because which of two same-version sources APT uses
# depends on the order of the source files and not only on priority.
set -eu
set -f

. /etc/os-release
if [ "${ID:-}" != ubuntu ]; then
  echo "This needs an Ubuntu runner, but the system is ${PRETTY_NAME:-unknown}." >&2
  exit 1
fi
if [ "$#" -eq 0 ]; then
  echo "usage: ubuntu-toolchain.sh <package> ..." >&2
  exit 2
fi

sudo=
[ "$(id -u)" -eq 0 ] || sudo=sudo
$sudo apt-get update
$sudo apt-get install --yes --no-install-recommends "$@"

# The sources whose Release file says Origin: Ubuntu, as "<uri> <suite>/<component>
# <arch> Packages". The URI is not enough to recognise them: the runner image
# reaches the Ubuntu archive through a mirror list (mirror+file:...).
ubuntu_sources=$(mktemp)
apt-cache policy | awk '
  /^ +[0-9]+ / { source = $0; sub(/^ +[0-9]+ /, "", source); next }
  /^ +release / { if ($0 ~ /[ ,]o=Ubuntu(,|$)/) print source }' >"$ubuntu_sources"

for package in "$@"; do
  installed=$(dpkg-query --showformat='${Version}' --show "$package")
  # apt-cache policy lists the sources of the installed version below its line.
  if ! apt-cache policy "$package" | awk -v v="$installed" '
      FNR == NR { ubuntu[$0] = 1; next }
      $1 == "***" && $2 == v { listing = 1; count = 0; next }
      listing && /^ {8}[0-9]+ / {
        source = $0; sub(/^ +[0-9]+ /, "", source)
        if (source !~ /^\/var\/lib\/dpkg\/status/) { count++; if (!(source in ubuntu)) bad = 1 }
        next }
      listing { listing = 0 }
      END { exit !(count > 0 && !bad) }' "$ubuntu_sources" -; then
    echo "$package $installed was not installed from the Ubuntu archive." >&2
    apt-cache policy "$package" >&2
    exit 1
  fi
done
rm -f "$ubuntu_sources"

# The runner image ships its own toolchains earlier on PATH; the packages
# installed here must win.
if [ -n "${GITHUB_PATH:-}" ]; then
  echo /usr/bin >>"$GITHUB_PATH"
fi
