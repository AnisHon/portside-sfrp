#!/usr/bin/env bash
set -euo pipefail

args=("--$TARGET")
if [[ "$WARM_ONLY" == true ]]; then
  args+=(--dir)
else
  case "$TARGET" in
    mac)
      args+=(dmg)
      if [[ "$MAC_ZIP" == true ]]; then args+=(zip); fi ;;
    win)
      args+=(nsis)
      if [[ "$PORTABLE" == true ]]; then args+=(portable); fi ;;
    linux) args+=(AppImage) ;;
    *) exit 1 ;;
  esac
  if [[ "$FAST" == true && "$TARGET" != linux ]]; then args+=("-c.$TARGET.compression=store"); fi
fi

start=$SECONDS
pnpm exec electron-builder "${args[@]}" "--$ARCH" --config electron-builder.yml --publish never
if [[ "$WARM_ONLY" == true ]]; then exit 0; fi

shopt -s nullglob
if [[ "$TARGET" == mac ]]; then
  case "$ARCH" in
    arm64) chip=Apple-Silicon ;;
    x64) chip=Intel ;;
    *) exit 1 ;;
  esac
  for file in release/*-mac-"$ARCH".{dmg,zip}; do
    mv "$file" "${file%-mac-*}-mac-$chip-${ARCH}.${file##*.}"
  done
fi

{
  echo "### $TARGET $ARCH · $((SECONDS - start)) s"
  for file in release/*.{AppImage,exe,dmg,zip}; do
    echo "- ${file##*/} ($(du -h "$file" | cut -f1))"
  done
} >> "$GITHUB_STEP_SUMMARY"
