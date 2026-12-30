#!/usr/bin/env bash
set -euo pipefail

USB_ID="303a:7002"
CAPTURE_SECONDS="${P4_MIC_CAPTURE_SECONDS-3}"
if ! [[ "$CAPTURE_SECONDS" =~ ^([1-9]|[12][0-9]|30)$ ]]; then
  echo "P4_MIC_CAPTURE_SECONDS must be an integer from 1 to 30." >&2
  exit 1
fi

lsusb -d "$USB_ID" >/dev/null || {
  echo "P4 native USB microphone $USB_ID is not connected." >&2
  exit 1
}

DEVICE_LINE="$(LC_ALL=C timeout --kill-after=2s 5s arecord -l |
  sed -nE '/P4 Camera and Microphone/s/^card ([0-9]+):.*device ([0-9]+):.*/\1 \2/p')"
if ! [[ "$DEVICE_LINE" =~ ^([0-9]+)[[:blank:]]([0-9]+)$ ]]; then
  echo "Expected one P4 ALSA capture device." >&2
  exit 1
fi
CARD="${BASH_REMATCH[1]}"
DEVICE="${BASH_REMATCH[2]}"
grep -Fxiq "$USB_ID" "/proc/asound/card${CARD}/usbid" || {
  echo "The selected ALSA card does not identify a P4 USB device." >&2
  exit 1
}

RESULT="$({
  timeout --kill-after=2s "$((CAPTURE_SECONDS + 5))s" \
    arecord -D "hw:$CARD,$DEVICE" -t raw -f S16_LE -r 16000 -c 1 -d "$CAPTURE_SECONDS" 2>/dev/null
} | python3 -c '
import json
import math
import struct
import sys

expected_bytes = int(sys.argv[1]) * 16000 * 2
raw = sys.stdin.buffer.read(expected_bytes + 1)
if len(raw) != expected_bytes:
    raise SystemExit("Unexpected P4 microphone capture length")
samples = struct.unpack("<%dh" % (len(raw) // 2), raw)
mean = sum(samples) / len(samples)
centered = [sample - mean for sample in samples]
ac_peak = max(abs(sample) for sample in centered)
ac_rms = math.sqrt(sum(sample * sample for sample in centered) / len(centered))
clipped = sum(sample in (-32768, 32767) for sample in samples)
if ac_peak < 32 or ac_rms < 8:
    raise SystemExit("P4 microphone captured silence or a constant signal")
if clipped > len(samples) // 100:
    raise SystemExit("P4 microphone capture is excessively clipped")
print(json.dumps({
    "samples": len(samples),
    "min": min(samples),
    "max": max(samples),
    "mean": round(mean, 2),
    "ac_peak": round(ac_peak, 2),
    "ac_rms": round(ac_rms, 2),
    "clipped": clipped,
}))
' "$CAPTURE_SECONDS")"

printf '{"usb":"%s","alsa":"hw:%s,%s","capture":%s}\n' "$USB_ID" "$CARD" "$DEVICE" "$RESULT"
