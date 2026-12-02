#!/usr/bin/env bash
# CI check on a booted emulator (.github/workflows/android.yml, job "emulator"): installs the app,
# opens the live site, grants the page the mic through Android's own permission dialog, and saves
# portrait screenshots to screens/.
set -euo pipefail
pkg=com.mvacaporale.livetranslate
mkdir -p screens
adb install -r app/build/outputs/apk/debug/app-debug.apk
shot() { adb exec-out screencap -p > "screens/$1.png"; }

# The start screen (passcode) as it opens on a phone
adb shell am start -W -n "$pkg/.MainActivity"
sleep 12
shot start

# Mic: the page asks, Android asks, the page gets audio
node scripts/mic-check.mjs "$pkg"
shot after-mic

# The scripted demo lesson, to see captions in portrait
adb shell am force-stop "$pkg"
adb shell am start -W -n "$pkg/.MainActivity" --es path "/?demo"
sleep 20
shot demo
