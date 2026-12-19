#!/bin/bash
# 打 Mac 安装包：先打出 .app，再用 hdiutil 直接从文件夹生成 dmg（避开 electron-builder 卸载临时磁盘时「资源忙」的问题）
# 用法：scripts/mac-dmg.sh → dist/Backup-<版本>-mac-arm64.dmg、dist/Backup-<版本>-mac-x64.dmg
set -euo pipefail
cd "$(dirname "$0")/.."
VERSION="$(node -p "require('./package.json').version")"
# Mac 用系统的苹方，不带 Windows 用的字体：打包时先把 ui/fonts 挪开，打完放回
if [ -d ui/fonts ]; then mv ui/fonts .fonts-aside; trap 'mv .fonts-aside ui/fonts' EXIT; fi
npx electron-builder --mac dir --arm64 --x64
for pair in "arm64:dist/mac-arm64" "x64:dist/mac"; do
  arch="${pair%%:*}"
  dir="${pair#*:}"
  app="$dir/自动备份.app"
  [ -d "$app" ] || { echo "找不到 $app"; exit 1; }
  stage="$(mktemp -d)"
  cp -R "$app" "$stage/"
  ln -s /Applications "$stage/Applications"
  out="dist/Backup-$VERSION-mac-$arch.dmg"
  rm -f "$out" "$out.blockmap"
  hdiutil create -volname "自动备份 $VERSION" -srcfolder "$stage" -fs HFS+ -format UDZO -imagekey zlib-level=9 -ov "$out"
  rm -rf "$stage"
  echo "✓ $out"
done
