"""Check the libraries MyGo opens at runtime. They do not appear in ldd."""

import os
import sys
from ctypes import CDLL


def enter_graphics(root):
    try:
        os.lstat(root)
    except FileNotFoundError:
        return
    if not os.path.samefile("/usr", os.path.join(root, "usr")):
        launcher = os.path.join(root, "run")
        os.execv(launcher, [launcher, "/usr/bin/python3", "-I", os.path.abspath(__file__)])


def check():
    for library in ("libglib-2.0.so.0", "libgobject-2.0.so.0", "libgio-2.0.so.0"):
        CDLL(library)
    gtk = CDLL("libgtk-4.so.1")
    version = (gtk.gtk_get_major_version(), gtk.gtk_get_minor_version(), gtk.gtk_get_micro_version())
    label = "GTK %d.%d.%d" % version
    if version[0] != 4 or version[1] < 14:
        raise SystemExit(f"{label} is too old. MyGo requires GTK 4.14 or later.")
    for library in ("libepoxy.so.0", "libpango-1.0.so.0", "libpangocairo-1.0.so.0",
                    "libcairo.so.2", "libgdk_pixbuf-2.0.so.0", "libwebkitgtk-6.0.so.4",
                    "libjavascriptcoregtk-6.0.so.1", "libsoup-3.0.so.0"):
        CDLL(library)
    print(label)


if __name__ == "__main__":
    try:
        if sys.platform == "linux" and os.uname().machine == "aarch64":
            enter_graphics("/opt/odk/graphics/current")
        check()
    except (OSError, AttributeError) as error:
        raise SystemExit(f"MyGo library check failed: {error}") from None
