#!/bin/bash
# Build a signed Multicut installer.
#   VERSION=1.2.4 ./build-scripts/build.sh
# Needs: signing/multicut.p12 + signing/password.txt (your own self-signed cert),
#        ZXPSignCmd 4.1.3 in build-scripts/tools/ (https://github.com/Adobe-CEP/CEP-Resources).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; V="${VERSION:?set VERSION}"
W="$(mktemp -d)"; ID=com.mediumquality.multicut
mkdir -p "$W/src" "$W/pkgs"
rsync -a --exclude .debug --exclude .DS_Store "$ROOT/source/" "$W/src/$ID/"
"$ROOT/build-scripts/tools/ZXPSignCmd" -sign "$W/src/$ID" "$W/Multicut.zxp" "$ROOT/signing/multicut.p12" "$(cat "$ROOT/signing/password.txt")"
E="$W/root/Library/Application Support/Adobe/CEP/extensions/$ID"; mkdir -p "$E"; unzip -q "$W/Multicut.zxp" -d "$E"
sed "s/version=\"[0-9.]*\" onConclusion/version=\"$V\" onConclusion/" "$ROOT/build-scripts/dist.xml" > "$W/dist.xml"
pkgbuild --root "$W/root" --scripts "$ROOT/build-scripts/scripts" --identifier "$ID.pkg" --version "$V" --install-location / "$W/pkgs/multicut.pkg"
productbuild --distribution "$W/dist.xml" --resources "$ROOT/build-scripts/res" --package-path "$W/pkgs" "$ROOT/Multicut-$V.pkg"
cp "$W/Multicut.zxp" "$ROOT/Multicut-$V.zxp"; rm -rf "$W"
echo "Built $ROOT/Multicut-$V.pkg"
