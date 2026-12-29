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

if [[ "${SIGNED:-false}" == true ]]; then
  : "${CSC_LINK:?Missing certificate}" "${CSC_KEY_PASSWORD:?Missing certificate password}"
  export CSC_IDENTITY_AUTO_DISCOVERY=true
  args+=("-c.forceCodeSigning=true" "-c.extraMetadata.signedUpdates=enabled")
  if [[ "$TARGET" == mac ]]; then
    : "${APPLE_ID:?}" "${APPLE_APP_SPECIFIC_PASSWORD:?}" "${APPLE_TEAM_ID:?}"
    if [[ "$MAC_ZIP" != true ]]; then args=(--mac dmg zip "${args[@]:2}"); fi
    args+=("-c.mac.notarize=true")
  fi
else
  unset CSC_LINK CSC_KEY_PASSWORD APPLE_ID APPLE_APP_SPECIFIC_PASSWORD APPLE_TEAM_ID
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
  if [[ "${SIGNED:-false}" == true ]]; then
    test -s release/latest-mac.yml
    sed "s/-mac-$ARCH.dmg/-mac-$chip-$ARCH.dmg/g" release/latest-mac.yml > "release/latest-$ARCH-mac.yml"
    rm release/latest-mac.yml
  else
    rm -f release/latest-mac.yml
  fi
  for file in release/*-mac-"$ARCH".{dmg,zip}; do
    if [[ "${SIGNED:-false}" == true && "$file" == *.zip ]]; then continue; fi
    mv "$file" "${file%-mac-*}-mac-$chip-${ARCH}.${file##*.}"
  done
elif [[ "$TARGET" == win && "${SIGNED:-false}" != true ]]; then
  rm -f release/latest.yml
fi

{
  echo "### $TARGET $ARCH · $((SECONDS - start)) s"
  for file in release/*.{AppImage,exe,dmg,zip}; do
    echo "- ${file##*/} ($(du -h "$file" | cut -f1))"
  done
} >> "$GITHUB_STEP_SUMMARY"
