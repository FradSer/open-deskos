/* Exercise gateway command handling without opening USB or starting a radio. */
#include <assert.h>
#include <stdatomic.h>
#include <stdio.h>
#include <string.h>
#include "cJSON.h"
#include "gateway_line.h"

#define ESP_OK 0
#define WIFI_SECOND_CHAN_NONE 0
#define WIFI_IF_STA 0
#define pdTRUE 1
#define pdMS_TO_TICKS(ms) (ms)
#define MAC2STR(p) (p)[0], (p)[1], (p)[2], (p)[3], (p)[4], (p)[5]
typedef int QueueHandle_t, wifi_second_chan_t, esp_now_send_info_t, esp_now_send_status_t;
typedef struct { int total_num, encrypt_num; } esp_now_peer_num_t;
typedef struct { uint8_t peer_addr[6], lmk[16], channel, ifidx; bool encrypt; } esp_now_peer_info_t;
typedef struct { const uint8_t *src_addr, *des_addr; } esp_now_recv_info_t;
static const struct { const char *version; } app = {"fixture"};
#define esp_app_get_description() (&app)
static enum { READY, COUNT_FAILED, FETCH_FAILED, DELETE_FAILED, CHANNEL_FAILED } fault;
static esp_now_peer_info_t peer;
static unsigned deletes, queued;
static bool paired;
static char response[513];
static int usb_serial_jtag_write_bytes(const char *data, size_t length, int timeout) {
  assert(length < sizeof(response) && timeout > 0);
  memcpy(response, data, length);
  response[length] = 0;
  return (int)length;
}
static int esp_now_get_peer_num(esp_now_peer_num_t *count) {
  if (fault == COUNT_FAILED) return -1;
  count->total_num = count->encrypt_num = paired;
  return ESP_OK;
}
static int esp_now_fetch_peer(bool first, esp_now_peer_info_t *out) {
  assert(first);
  if (!paired || fault == FETCH_FAILED) return -1;
  *out = peer;
  return ESP_OK;
}
static int esp_now_del_peer(const uint8_t *mac) {
  assert(!memcmp(mac, peer.peer_addr, 6) && ++deletes == 1);
  if (fault == DELETE_FAILED) return -1;
  paired = false;
  return ESP_OK;
}
static int esp_wifi_get_channel(uint8_t *channel, wifi_second_chan_t *second) {
  *channel = 1;
  *second = WIFI_SECOND_CHAN_NONE;
  return fault == CHANNEL_FAILED ? -1 : ESP_OK;
}
static int esp_now_add_peer(const esp_now_peer_info_t *value) {
  assert(!paired && value->encrypt);
  peer = *value;
  paired = true;
  return ESP_OK;
}
#define esp_now_get_peer(mac, out) esp_now_fetch_peer(true, out)
#define esp_wifi_set_channel(channel, second) ESP_OK
#define esp_now_set_pmk(pmk) ESP_OK
#define esp_now_is_peer_exist(mac) (paired)
#define esp_now_send(mac, data, length) ESP_OK
#define mbedtls_base64_decode(out, length, size, bytes, count) (*(size) = 1, *(out) = 'x', 0)
#define xQueueReset(q) ((void)(q), queued = 0)
#define xQueueSend(q, item, ticks) ((void)(q), (void)(item), ++queued, pdTRUE)
#define xQueueOverwrite(q, item) ((void)(q), (void)(item))

#include "gateway_commands.h"

static void check(const char *request, const char *expected) {
  response[0] = 0;
  command(request);
  cJSON *json = cJSON_Parse(response);
  assert(json && string(json, "type") && !strcmp(string(json, "type"), expected));
  const cJSON *ok = cJSON_GetObjectItemCaseSensitive(json, "ok");
  if (!strcmp(expected, "error")) assert(cJSON_IsFalse(ok));
  if (!strcmp(expected, "ping")) assert(cJSON_IsTrue(ok));
  if (!strcmp(expected, "hello")) assert(!ok);
  cJSON_Delete(json);
}

int main(void) {
  const char *configure = "{\"v\":1,\"id\":\"1\",\"type\":\"configure\",\"channel\":1,\"pmk\":\"00000000000000000000000000000000\"}";
  const char *pair = "{\"v\":1,\"id\":\"2\",\"type\":\"peer\",\"mac\":\"02:00:00:00:00:01\",\"lmk\":\"00000000000000000000000000000000\"}";
  const char *hello = "{\"v\":1,\"id\":\"3\",\"type\":\"hello\"}";
  esp_now_recv_info_t info = {.src_addr=peer.peer_addr, .des_addr=own_mac};
  sent(NULL, 0);
  check(hello, "hello");
  check(configure, "configure");
  for (int failure=DELETE_FAILED; failure>=COUNT_FAILED; --failure) {
    check(pair, "peer");
    received(&info, (const uint8_t *)"x", 1);
    assert(queued == 1);
    fault = failure;
    deletes = 0;
    check(configure, "error");
    check("{\"v\":1,\"id\":\"4\",\"type\":\"ping\"}", "ping");
    check("{\"v\":1,\"id\":\"5\",\"type\":\"send\",\"peer\":\"02:00:00:00:00:01\",\"payload\":\"eA==\"}", "error");
    received(&info, (const uint8_t *)"x", 1);
    assert(queued == 0);
    if (fault == COUNT_FAILED) check(hello, "error");
    fault = READY;
    deletes = 0;
    check(configure, "configure");
    assert(!paired);
  }
  fault = CHANNEL_FAILED;
  check(hello, "error");
  return 0;
}
