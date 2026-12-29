#include "main_node/hal/desktop_control_crypto.h"
#include <Preferences.h>
#include <esp_random.h>
#include <mbedtls/platform_util.h>
#include <psa/crypto.h>
namespace hydra {
namespace {
constexpr psa_algorithm_t kControlHmac = PSA_ALG_HMAC(PSA_ALG_SHA_256);
mbedtls_svc_key_id_t controlKey = MBEDTLS_SVC_KEY_ID_INIT;
bool hmac(void* context, const uint8_t* data, size_t size, uint8_t tag[32]) {
  size_t written = 0;
  auto key = *static_cast<mbedtls_svc_key_id_t*>(context);
  return psa_mac_compute(key, kControlHmac, data, size, tag, 32, &written) == PSA_SUCCESS &&
         written == 32;
}
bool random(void*, uint8_t* out, size_t size) { esp_fill_random(out, size); return true; }
}
ControlCrypto loadDesktopControlCrypto() {
  if (psa_crypto_init() != PSA_SUCCESS || psa_destroy_key(controlKey) != PSA_SUCCESS) return {};
  controlKey = MBEDTLS_SVC_KEY_ID_INIT;
  Preferences store;
  if (!store.begin("hydra-control", true)) return {};
  uint8_t key[32]{};
  bool valid = readDesktopControlKey(store, key);
  store.end();
  if (!valid) return {};
  psa_key_attributes_t attributes = PSA_KEY_ATTRIBUTES_INIT;
  psa_set_key_type(&attributes, PSA_KEY_TYPE_HMAC);
  psa_set_key_algorithm(&attributes, kControlHmac);
  psa_set_key_usage_flags(&attributes, PSA_KEY_USAGE_SIGN_MESSAGE);
  auto status = psa_import_key(&attributes, key, sizeof(key), &controlKey);
  mbedtls_platform_zeroize(key, sizeof(key));
  psa_reset_key_attributes(&attributes);
  if (status != PSA_SUCCESS) return {};
  return {&controlKey, hmac, random};
}
}  // namespace hydra
