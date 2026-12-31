#!/usr/bin/env bash
# Builds the spectrum module from each firmware file on this computer and runs tests/spectrum_test.c
# against it. The firmware files are single-file builds with one section per module, so the
# spectrum.h and spectrum.c sections are extracted by their banner comments.
set -euo pipefail
cd "$(dirname "$0")/.."
BUILD="$(mktemp -d)"
cp tests/spectrum_test.c "$BUILD/"
status=0
for firmware in STM32F401_Spectrum_Analyzer_main_32bars.c main_with_bar_menu.c; do
  {
    awk '/^\/\* =+ spectrum\.h =+ \*\//{p=1} /^\/\* =+ ui\.h =+ \*\//{p=0} p' "$firmware"
    awk '/^\/\* =+ spectrum\.c =+ \*\//{p=1} /^\/\* =+ ui\.c =+ \*\//{p=0} p' "$firmware"
  } > "$BUILD/spectrum.c"
  if [ ! -s "$BUILD/spectrum.c" ]; then echo "Could not find the spectrum module in $firmware"; exit 1; fi
  echo "== $firmware"
  flags=()
  # Only the menu firmware can change its bar count at run time.
  if grep -q 'spectrum_set_bars' "$BUILD/spectrum.c"; then flags+=(-DHAS_BAR_MENU); fi
  gcc -std=c99 -O2 -Wall -Wextra -Werror ${flags[@]+"${flags[@]}"} -o "$BUILD/spectrum_test" "$BUILD/spectrum_test.c" -lm
  "$BUILD/spectrum_test" || status=1
done
exit $status
