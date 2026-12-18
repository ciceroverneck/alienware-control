#!/usr/bin/env bash
# Disables and removes the GNOME Shell extension of the current user.
set -euo pipefail

uuid="alienware-control@ciceroverneck"
dest="${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions/$uuid"

gnome-extensions disable "$uuid" 2>/dev/null || true
current="$(gsettings get org.gnome.shell enabled-extensions)"
if [[ "$current" == *"'$uuid'"* ]]; then
	updated="$(sed -e "s/, '$uuid'//; s/'$uuid', //; s/'$uuid'//" <<<"$current")"
	[[ "$updated" == "[]" ]] && updated="@as []"
	gsettings set org.gnome.shell enabled-extensions "$updated"
fi
rm -rf "$dest"
echo "removed $uuid"
