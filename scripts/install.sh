#!/bin/bash
# Installs or updates MacMail from the folder this script was unpacked into.
#
#   install.sh [--no-open] [folder to install into, /Applications by default]
#
# The option may stand before or after the folder.
#
# The app is not signed by a registered Apple developer, so this script signs it on this Mac with
# a local signature. That is enough for macOS to run it here, and nowhere else.
# Mail and settings live in ~/Library/Application Support/MacMail and are not touched.
set -euo pipefail

name="MacMail"
bundle_id="io.github.natelanza.macmail"

stop() {
  echo "MacMail was not installed: $1" >&2
  exit 1
}

open_after=yes
destination=""
for argument in "$@"; do
  case "$argument" in
    --no-open) open_after=no ;;
    -*) stop "it does not know the option $argument. The only option is --no-open." ;;
    "") stop "the folder to install into has no name." ;;
    *)
      [ -z "$destination" ] || stop "it can install into one folder only."
      destination="$argument"
      ;;
  esac
done
destination="${destination:-/Applications}"

source_app="$(cd "$(dirname "$0")" && pwd)/$name.app"

[ "$(uname -s)" = "Darwin" ] || stop "this is not a Mac."
[ "$(uname -m)" = "arm64" ] || stop "this Mac does not have Apple Silicon."
[ -d "$source_app" ] || stop "$name.app is not next to this script."
[ -d "$destination" ] || stop "$destination is not a folder."
[ -w "$destination" ] || stop "you cannot write to $destination."

# The path without links. The list of running programs shows an opened app under this path.
real_path() {
  (cd "$1" && /bin/pwd -P)
}

destination="$(real_path "$destination")"
installed="$destination/$name.app"
incoming="$destination/.$name-incoming.app"
previous="$destination/.$name-previous.app"

identifier() {
  /usr/bin/plutil -extract CFBundleIdentifier raw "$1/Contents/Info.plist" 2>/dev/null || true
}

if [ -e "$installed" ] && [ "$(identifier "$installed")" != "$bundle_id" ]; then
  stop "$installed is a different app with the same name."
fi

# Compares whole paths as plain text. Each line is a program's path and then its arguments, and
# "ww" keeps ps from cutting long lines.
is_open() {
  local program programs line
  program="$(real_path "$installed/Contents/MacOS")/$name" || stop "$installed cannot be read."
  programs="$(/bin/ps -axww -o command=)" || stop "the list of running programs cannot be read."
  while IFS= read -r line; do
    case "$line" in
      "$program" | "$program "*) return 0 ;;
    esac
  done <<<"$programs"
  return 1
}

if [ -d "$installed/Contents/MacOS" ] && is_open; then
  stop "MacMail is open. Quit it, then run the same command again."
fi

# Runs however the script ends. An old app that was moved aside goes back if no new one took its
# place.
clean_up() {
  if [ -e "$previous" ] && [ ! -e "$installed" ]; then
    mv "$previous" "$installed" || echo "The app you had is now at $previous." >&2
  fi
  rm -rf "$incoming" || true
}
trap clean_up EXIT

# The new copy is complete, signed and checked before the old one is touched.
rm -rf "$incoming"
/usr/bin/ditto "$source_app" "$incoming"
/usr/bin/xattr -cr "$incoming"
/usr/bin/codesign --force --deep --sign - "$incoming"
/usr/bin/codesign --verify --deep --strict "$incoming"

# The old app is moved aside first and deleted last. If a step fails, one of the two is in place.
if [ -e "$installed" ]; then
  rm -rf "$previous" || stop "$previous is in the way and cannot be deleted."
  mv "$installed" "$previous" || stop "the app you have cannot be moved aside."
fi
mv "$incoming" "$installed" || stop "the new app cannot be moved into $destination."
rm -rf "$previous" || echo "The old app is still at $previous. You can delete it." >&2

echo "MacMail is installed in $destination."
if [ "$open_after" = yes ]; then
  /usr/bin/open "$installed"
fi
