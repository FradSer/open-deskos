"""Compile the production signing callback against public TF-PSA-Crypto APIs."""

import hmac
import os
from pathlib import Path
import subprocess
import tempfile
import unittest


SOURCE = Path(__file__).resolve().parents[2] / "src"
MBEDTLS = os.environ.get("HYDRA_MBEDTLS_ROOT")


@unittest.skipUnless(MBEDTLS, "Set HYDRA_MBEDTLS_ROOT to an Mbed TLS 4 installation.")
class DesktopCryptoTests(unittest.TestCase):
    def test_firmware_matches_desktop_hmac(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / "Preferences.h").write_text("""
struct Preferences {
  static inline uint8_t fixture = 0x42;
  bool begin(const char* name, bool readOnly) { return readOnly && !strcmp(name, "hydra-control"); }
  unsigned getUChar(const char*, unsigned) { return 1; }
  size_t getBytesLength(const char*) { return 32; }
  size_t getBytes(const char*, void* out, size_t n) { memset(out, fixture, n); return n; }
  void end() {}
};
""")
            (root / "esp_random.h").write_text("inline void esp_fill_random(void*, size_t) {}\n")
            probe = root / "probe.cpp"
            probe.write_text("""
#include <cstdio>
#include "main_node/hal/desktop_control_crypto.cpp"
int main() {
  auto crypto = hydra::loadDesktopControlCrypto();
  uint8_t data[hydra::kControlSignedBytes]{}, tag[32]{};
  for (size_t i = 0; i < sizeof(data); ++i) data[i] = i;
  for (int i = 0; i < 2; ++i) {
    if (!crypto.hmac || !crypto.hmac(crypto.context, data, sizeof(data), tag)) return 1;
    fwrite(tag, 1, sizeof(tag), stdout);
  }
  Preferences::fixture = 0;
  if (hydra::loadDesktopControlCrypto().hmac) return 2;
  return crypto.hmac(crypto.context, data, sizeof(data), tag) ? 3 : 0;
}
""")
            binary = root / "probe"
            library = Path(MBEDTLS)
            subprocess.run([
                os.environ.get("CXX", "c++"), "-std=c++17", "-I", root, "-I", SOURCE,
                "-I", library / "include", probe, library / "lib/libtfpsacrypto.a", "-o", binary,
            ], check=True)
            expected = hmac.digest(b"\x42" * 32, bytes(range(96)), "sha256")
            self.assertEqual(subprocess.check_output([binary]), expected * 2)
