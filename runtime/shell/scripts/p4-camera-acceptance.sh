#!/usr/bin/env bash
# Run ON the CM5 inside the synced runtime/shell directory.
# Verifies the ESP32-P4 native USB composite enumerates as a standard UVC
# camera and captures one bounded MJPEG frame without writing media to disk.
set -euo pipefail

USB_ID="303a:7002"
VIDEO_SYMLINK="/dev/odk-p4-camera"

is_mjpg_node() {
  timeout --kill-after=2s 5s v4l2-ctl -d "$1" --list-formats-ext 2>/dev/null |
    awk '/\[[0-9]+\]:/ { mjpg = /MJPG/ }
         mjpg && /Size: Discrete 1280x720([[:space:]]|$)/ { found = 1 }
         END { exit !found }'
}

is_p4_node() {
  local properties
  properties="$(udevadm info -q property -n "$1" 2>/dev/null)" || return 1
  grep -Fqx 'ID_VENDOR_ID=303a' <<<"$properties" && grep -Fqx 'ID_MODEL_ID=7002' <<<"$properties"
}

resolve_video_device() {
  if [ -e "$VIDEO_SYMLINK" ] && is_p4_node "$VIDEO_SYMLINK" && is_mjpg_node "$VIDEO_SYMLINK"; then
    printf '%s' "$VIDEO_SYMLINK"
    return 0
  fi
  for node in /dev/video*; do
    [ -e "$node" ] || continue
    if is_p4_node "$node" && is_mjpg_node "$node"; then
      printf '%s' "$node"
      return 0
    fi
  done
  return 1
}

lsusb -d "$USB_ID" >/dev/null || {
  echo "P4 native USB camera $USB_ID is not connected." >&2
  exit 1
}

if ! command -v v4l2-ctl >/dev/null 2>&1; then
  echo "v4l2-ctl is missing; install the v4l-utils package and retry." >&2
  exit 1
fi

VIDEO_DEVICE="$(resolve_video_device)" || {
  echo "No P4 video node offers MJPG at 1280x720." >&2
  exit 1
}

FRAME_BYTES="$(flock -w 20 /tmp/odk-camera.lock timeout --kill-after=2s 10s \
  v4l2-ctl -d "$VIDEO_DEVICE" --set-fmt-video=width=1280,height=720,pixelformat=MJPG \
  --stream-mmap --stream-count=1 --stream-to=- 2>/dev/null | python3 -c '
import struct
import sys

limit = 256 * 1024
frame = sys.stdin.buffer.read(limit + 1)
if not 4096 < len(frame) <= limit or not frame.startswith(b"\xff\xd8") or not frame.endswith(b"\xff\xd9"):
    raise SystemExit("Invalid P4 JPEG size or frame markers")
# V4L2 can select another size. Read the JPEG frame header before the first scan.
position = 2
dimensions = None
while position + 4 < len(frame) and frame[position] == 0xff:
    marker, size = struct.unpack_from(">BH", frame, position + 1)
    if size < 2 or position + 2 + size >= len(frame) - 2:
        break
    if marker in (0xc0, 0xc1, 0xc2) and size >= 8:
        dimensions = struct.unpack_from(">HH", frame, position + 5)
    if marker == 0xda:
        if dimensions == (720, 1280):
            print(len(frame))
            sys.exit(0)
        break
    position += 2 + size
raise SystemExit("Expected a 1280x720 JPEG frame header and scan")
')" || {
  echo "P4 camera capture failed." >&2
  exit 1
}

printf '{"usb":"%s","video":"%s","format":"MJPG","frame":"1280x720","frame_bytes":%s}\n' \
  "$USB_ID" "$VIDEO_DEVICE" "$FRAME_BYTES"
