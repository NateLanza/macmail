#!/bin/bash
# Installs or updates MacMail from the folder this script was unpacked into.
#
#   install.sh [--no-open] [folder to install into, /Applications by default]
#
# The app is not signed by a registered Apple developer, so this script signs it on this Mac with
# a local signature. That is enough for macOS to run it here, and nowhere else.
# Mail and settings live in ~/Library/Application Support/MacMail and are not touched.
set -euo pipefail

name="MacMail"
bundle_id="io.github.natelanza.macmail"
open_after=yes
if [ "${1:-}" = "--no-open" ]; then
  open_after=no
  shift
fi
destination="${1:-/Applications}"

stop() {
  echo "MacMail was not installed: $1" >&2
  exit 1
}

source_app="$(cd "$(dirname "$0")" && pwd)/$name.app"

[ "$(uname -s)" = "Darwin" ] || stop "this is not a Mac."
[ "$(uname -m)" = "arm64" ] || stop "this Mac does not have Apple Silicon."
[ -d "$source_app" ] || stop "$name.app is not next to this script."
[ -d "$destination" ] || stop "$destination is not a folder."
[ -w "$destination" ] || stop "you cannot write to $destination."

# The full path without a trailing slash, as the list of running programs shows it.
destination="$(cd "$destination" && pwd)"
installed="$destination/$name.app"
incoming="$destination/.$name-incoming.app"

identifier() {
  /usr/bin/plutil -extract CFBundleIdentifier raw "$1/Contents/Info.plist" 2>/dev/null || true
}

if [ -e "$installed" ] && [ "$(identifier "$installed")" != "$bundle_id" ]; then
  stop "$installed is a different app with the same name."
fi
if /usr/bin/pgrep -qf "^$installed/Contents/MacOS/$name"; then
  stop "MacMail is open. Quit it, then run the same command again."
fi

# The new copy is complete, signed and checked before the old one is removed.
trap 'rm -rf "$incoming"' EXIT
rm -rf "$incoming"
/usr/bin/ditto "$source_app" "$incoming"
/usr/bin/xattr -cr "$incoming"
/usr/bin/codesign --force --deep --sign - "$incoming"
/usr/bin/codesign --verify --deep --strict "$incoming"
rm -rf "$installed"
mv "$incoming" "$installed"

echo "MacMail is installed in $destination."
if [ "$open_after" = yes ]; then
  /usr/bin/open "$installed"
fi
