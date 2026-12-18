#!/usr/bin/env bash
# Runs the helper against a fake sysfs tree: every profile, the full-speed
# detection, invalid input and the fallback to balanced on a failed write.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

sys="$tmp/sys"
mkdir -p "$sys/firmware/acpi" "$sys/class/hwmon/hwmon3" "$sys/class/hwmon/hwmon5"
echo dell_smm >"$sys/class/hwmon/hwmon3/name"
echo alienware_wmi >"$sys/class/hwmon/hwmon5/name"
echo 0 >"$sys/class/hwmon/hwmon5/fan1_boost"
echo 0 >"$sys/class/hwmon/hwmon5/fan2_boost"
echo balanced >"$sys/firmware/acpi/platform_profile"

# Same script with the sysfs root moved into the fake tree and the root
# check disabled.
helper="$tmp/alienware-profile"
sed -e "s|/sys/|$sys/|g" -e 's/\[\[ \$EUID -eq 0 \]\]/true/' "$root/helper/alienware-profile" >"$helper"
chmod +x "$helper"

fail() { echo "FAIL: $*" >&2; exit 1; }
profile() { cat "$sys/firmware/acpi/platform_profile"; }
boosts() { echo "$(cat "$sys/class/hwmon/hwmon5/fan1_boost") $(cat "$sys/class/hwmon/hwmon5/fan2_boost")"; }

"$helper" set full-speed >/dev/null
[[ "$(profile)" == performance && "$(boosts)" == "255 255" ]] || fail "full-speed: $(profile) $(boosts)"
[[ "$("$helper" get)" == full-speed ]] || fail "get after full-speed"

for p in quiet performance balanced; do
	"$helper" set "$p" >/dev/null
	[[ "$(profile)" == "$p" && "$(boosts)" == "0 0" ]] || fail "$p: $(profile) $(boosts)"
	[[ "$("$helper" get)" == "$p" ]] || fail "get after $p"
done

if "$helper" set turbo 2>/dev/null; then fail "accepted unknown profile"; fi
if "$helper" set 2>/dev/null; then fail "accepted missing profile"; fi
[[ "$(profile)" == balanced ]] || fail "invalid input changed the profile"

# A boost write that fails must fall back to balanced with boost 0.
"$helper" set performance >/dev/null
rm "$sys/class/hwmon/hwmon5/fan2_boost"
mkdir "$sys/class/hwmon/hwmon5/fan2_boost" # writes to it now fail
if "$helper" set full-speed 2>/dev/null; then fail "full-speed succeeded with a broken fan"; fi
[[ "$(profile)" == balanced ]] || fail "no fallback to balanced: $(profile)"
[[ "$(cat "$sys/class/hwmon/hwmon5/fan1_boost")" == 0 ]] || fail "boost not reset on fallback"

echo "helper tests passed"
