#!/usr/bin/env bash
# Installs (or updates) the GNOME Shell extension for the current user and
# enables it. On Wayland the Shell only discovers a new extension at login:
# when `gnome-extensions enable` cannot see it yet, the UUID goes straight
# into org.gnome.shell enabled-extensions so it loads after the next login.
set -euo pipefail

uuid="alienware-control@ciceroverneck"
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
src="$root/extension/$uuid"
dest="${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions/$uuid"

mkdir -p "$dest/icons"
install -m 0644 "$src/metadata.json" "$src/extension.js" "$src/sensors.js" "$src/stylesheet.css" "$dest/"
install -m 0644 "$src/icons/"*.svg "$dest/icons/"
echo "installed $uuid in $dest"

if gnome-extensions enable "$uuid" 2>/dev/null; then
	echo "enabled with gnome-extensions"
else
	current="$(gsettings get org.gnome.shell enabled-extensions)"
	if [[ "$current" != *"'$uuid'"* ]]; then
		case "$current" in
		"@as []" | "[]") updated="['$uuid']" ;;
		*) updated="${current%]}, '$uuid']" ;;
		esac
		gsettings set org.gnome.shell enabled-extensions "$updated"
	fi
	echo "the running Shell does not know $uuid yet: enabled in gsettings; log out and back in (Wayland) to load it"
fi
