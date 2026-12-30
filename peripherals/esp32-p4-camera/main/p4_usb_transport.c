/* SPDX-License-Identifier: Apache-2.0 */
#include "p4_plugin_ports.h"
#include "p4_usb_microphone.h"
#include "p4_uac_lifecycle.h"
#include <stdatomic.h>
#include <string.h>
#include "device/usbd_pvt.h"
#include "tusb.h"
#include "usb_device_uac.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"

static StaticSemaphore_t s_audio_storage;
static SemaphoreHandle_t s_audio_lock;
static const p4_audio_source_t *s_source;
static esp_err_t s_uac_failure;

static esp_err_t input(uint8_t *buffer, size_t length, size_t *bytes_read, void *context)
{
    (void)context;
    xSemaphoreTake(s_audio_lock, portMAX_DELAY);
    esp_err_t result = ESP_OK;
    if (s_source != NULL) result = s_source->read(buffer, length, bytes_read, s_source->context);
    else { memset(buffer, 0, length); *bytes_read = length; }
    xSemaphoreGive(s_audio_lock);
    return result;
}

static esp_err_t bind_audio(void *context, const p4_audio_source_t *source)
{
    (void)context;
    if (source == NULL || source->read == NULL) return ESP_ERR_INVALID_ARG;
    if (s_uac_failure != ESP_OK) return s_uac_failure;
    if (s_audio_lock == NULL) s_audio_lock = xSemaphoreCreateMutexStatic(&s_audio_storage);
    if (xSemaphoreTake(s_audio_lock, pdMS_TO_TICKS(1000)) != pdTRUE) return ESP_ERR_TIMEOUT;
    if (s_source != NULL && s_source != source) {
        xSemaphoreGive(s_audio_lock);
        return ESP_ERR_INVALID_STATE;
    }
    s_source = source;
    xSemaphoreGive(s_audio_lock);
    uac_device_config_t config = {
        .skip_tinyusb_init = true,
        .input_cb = input,
        .mic_itf_num = P4_USB_MIC_INTERFACE_NUMBER,
        .spk_itf_num = -1,
    };
    const esp_err_t result = uac_device_init(&config);
    if (result != ESP_OK) s_uac_failure = result;
    return result;
}

static esp_err_t unbind_audio(void *context, const p4_audio_source_t *source)
{
    (void)context;
    if (s_audio_lock == NULL) return ESP_OK;
    if (xSemaphoreTake(s_audio_lock, pdMS_TO_TICKS(1000)) != pdTRUE) return ESP_ERR_TIMEOUT;
    if (s_source == source) s_source = NULL;
    xSemaphoreGive(s_audio_lock);
    return ESP_OK;
}

/* The endpoint can be idle between packets while TinyUSB still reads the frame. */
enum { VIDEO_IDLE, VIDEO_COMMITTED, VIDEO_ACTIVE, VIDEO_PENDING };
static atomic_int s_video_state;
static bool s_video_alt1;
static StaticSemaphore_t s_video_storage;
static SemaphoreHandle_t s_video_lock;

static void video_reset(uint8_t rhport)
{
    (void)rhport;
    xSemaphoreTake(s_video_lock, portMAX_DELAY);
    s_video_alt1 = false;
    atomic_store(&s_video_state, VIDEO_IDLE);
    xSemaphoreGive(s_video_lock);
}

static void video_init(void)
{
    if (s_video_lock == NULL) s_video_lock = xSemaphoreCreateMutexStatic(&s_video_storage);
    video_reset(0);
}

static bool video_control(uint8_t rhport, uint8_t stage, const tusb_control_request_t *request)
{
    const bool stream = (uint8_t)request->wIndex == P4_USB_VIDEO_STREAM_INTERFACE
        && request->bmRequestType_bit.recipient == TUSB_REQ_RCPT_INTERFACE;
    const bool control = stream && request->bmRequestType_bit.type == TUSB_REQ_TYPE_CLASS;
    const uint8_t selector = request->wValue >> 8;

    /* Serialize frame submission with TinyUSB dropping its frame on SET_INTERFACE.
       A host can close and reopen the interface between two camera frames. */
    xSemaphoreTake(s_video_lock, portMAX_DELAY);
    /* Any PROBE puts TinyUSB back in probing mode. COMMIT uses the same
       payload, length and capabilities without touching the stream state.
       Only alternate 0 has the descriptors for range queries and writes. */
    const bool active_control = s_video_alt1 && control
        && (selector == VIDEO_VS_CTL_PROBE || selector == VIDEO_VS_CTL_COMMIT);
    tusb_control_request_t query = *request;
    if (active_control) query.wValue = VIDEO_VS_CTL_COMMIT << 8;
    const bool read = request->bmRequestType_bit.direction && (request->bRequest == VIDEO_REQUEST_GET_CUR
        || request->bRequest == VIDEO_REQUEST_GET_LEN || request->bRequest == VIDEO_REQUEST_GET_INFO);
    const bool accepted = (!active_control || read) && videod_control_xfer_cb(rhport, stage, &query);
    if (stream && stage == CONTROL_STAGE_SETUP) {
        const int state = atomic_load(&s_video_state);
        /* TinyUSB enters probing before it validates a PROBE request. This
           invalidates an unused commit but does not release a pending frame. */
        if (state == VIDEO_COMMITTED && control && selector == VIDEO_VS_CTL_PROBE) {
            atomic_store(&s_video_state, VIDEO_IDLE);
        }
        if (accepted && request->bmRequestType == TUSB_REQ_RCPT_INTERFACE
            && request->bRequest == TUSB_REQ_SET_INTERFACE) {
            s_video_alt1 = request->wValue == 1;
            /* Only an unused commit survives selection of the idle alternate. */
            if (s_video_alt1 && state != VIDEO_IDLE) atomic_store(&s_video_state, VIDEO_ACTIVE);
            if (!s_video_alt1 && state != VIDEO_COMMITTED) atomic_store(&s_video_state, VIDEO_IDLE);
        }
    }
    xSemaphoreGive(s_video_lock);
    return accepted;
}

/* TinyUSB initializes and resets its built-in video driver even with an app driver. */
const usbd_class_driver_t *usbd_app_driver_get_cb(uint8_t *count)
{
    static const usbd_class_driver_t video = {
        .name = "P4 UVC", .init = video_init, .reset = video_reset,
        .open = videod_open, .control_xfer_cb = video_control, .xfer_cb = videod_xfer_cb,
    };
    *count = 1;
    return &video;
}

static bool mounted(void *context) { (void)context; return tud_mounted(); }
static bool streaming(void *context) { (void)context; return atomic_load(&s_video_state) >= VIDEO_ACTIVE; }
static bool busy(void *context) { (void)context; return atomic_load(&s_video_state) == VIDEO_PENDING || usbd_edpt_busy(0, 0x81); }
static bool transfer(void *context, uint8_t *frame, size_t length)
{
    (void)context;
    if (xSemaphoreTake(s_video_lock, 0) != pdTRUE) return false;
    bool accepted = false;
    if (atomic_load(&s_video_state) == VIDEO_ACTIVE && tud_video_n_streaming(0, 0)) {
        atomic_store(&s_video_state, VIDEO_PENDING);
        accepted = tud_video_n_frame_xfer(0, 0, frame, length);
        if (!accepted) atomic_store(&s_video_state, VIDEO_ACTIVE);
    }
    xSemaphoreGive(s_video_lock);
    return accepted;
}

void tud_video_frame_xfer_complete_cb(uint_fast8_t ctl_idx, uint_fast8_t stm_idx)
{
    int pending = VIDEO_PENDING;
    if (ctl_idx == 0 && stm_idx == 0) atomic_compare_exchange_strong(&s_video_state, &pending, VIDEO_ACTIVE);
}

int tud_video_commit_cb(uint_fast8_t ctl_idx, uint_fast8_t stm_idx,
                        video_probe_and_commit_control_t const *parameters)
{
    /* A new commit drops the previous frame, including one interrupted by unplug. */
    if (ctl_idx == 0 && stm_idx == 0) {
        const uint32_t size = parameters->dwMaxPayloadTransferSize;
        atomic_store(&s_video_state, size > sizeof(tusb_video_payload_header_t) &&
            size <= CFG_TUD_VIDEO_STREAMING_EP_BUFSIZE ? VIDEO_COMMITTED : VIDEO_IDLE);
    }
    return VIDEO_ERROR_NONE;
}

static const p4_usb_port_t s_port = {
    .video = {.mounted=mounted, .streaming=streaming, .busy=busy, .transfer=transfer},
    .bind_audio=bind_audio, .unbind_audio=unbind_audio,
};
const p4_usb_port_t *p4_usb_default_port(void) { return &s_port; }

esp_err_t p4_usb_audio_deinit_after_usb_stop(void)
{
    const esp_err_t result = uac_device_deinit_after_usb_stop();
    if (result != ESP_OK) return result;
    s_uac_failure = ESP_OK;
    if (s_audio_lock != NULL) {
        xSemaphoreTake(s_audio_lock, portMAX_DELAY);
        s_source = NULL;
        xSemaphoreGive(s_audio_lock);
    }
    return ESP_OK;
}
