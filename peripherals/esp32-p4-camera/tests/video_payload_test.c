/* SPDX-License-Identifier: Apache-2.0 */
#include <assert.h>
#include <string.h>
#include "tusb.h"
#include "device/usbd_pvt.h"
#include "video_descriptors.h"

static video_probe_and_commit_control_t parameters;
static uint16_t packet_size;

bool tud_control_xfer(uint8_t port, const tusb_control_request_t *request, void *data, uint16_t size)
{
    assert(size == sizeof(parameters));
    if (request->bmRequestType_bit.direction) memcpy(&parameters, data, size);
    else memcpy(data, &parameters, size);
    return true;
}

bool tud_control_status(uint8_t port, const tusb_control_request_t *request) { return true; }
bool usbd_edpt_claim(uint8_t port, uint8_t addr) { return addr == EPNUM_VIDEO_IN; }
bool usbd_edpt_xfer(uint8_t port, uint8_t addr, uint8_t *data, uint16_t size)
{
    assert(addr == EPNUM_VIDEO_IN && size > data[0] && size <= packet_size);
    return true;
}
bool usbd_edpt_open(uint8_t port, const tusb_desc_endpoint_t *ep) { return false; }
void usbd_edpt_close(uint8_t port, uint8_t addr) {}
bool usbd_edpt_iso_alloc(uint8_t port, uint8_t addr, uint16_t size) { packet_size = size; return true; }
bool usbd_edpt_iso_activate(uint8_t port, const tusb_desc_endpoint_t *ep)
{
    assert(tu_edpt_packet_size(ep) == packet_size);
    return true;
}

static void request(uint8_t type, uint8_t code, uint16_t value)
{
    tusb_control_request_t req = {
        .bmRequestType = type, .bRequest = code, .wValue = value, .wIndex = ITF_NUM_VIDEO_STREAMING,
        .wLength = code == TUSB_REQ_SET_INTERFACE ? 0 : sizeof(parameters),
    };
    if (req.bmRequestType_bit.direction) parameters.dwMaxPayloadTransferSize = 0;
    assert(videod_control_xfer_cb(0, CONTROL_STAGE_SETUP, &req));
    if (req.wLength) assert(videod_control_xfer_cb(0, CONTROL_STAGE_DATA, &req));
    assert(videod_control_xfer_cb(0, CONTROL_STAGE_ACK, &req));
}

static void negotiate(uint8_t *config, uint16_t len, uint16_t expected)
{
    const size_t offset = sizeof(tusb_desc_configuration_t) + sizeof(tusb_desc_interface_assoc_t);
    videod_reset(0);
    packet_size = 0;
    assert(videod_open(0, (tusb_desc_interface_t *)(config + offset), len - offset));
    assert(packet_size == expected);
    request(TUSB_REQ_RCPT_INTERFACE, TUSB_REQ_SET_INTERFACE, 0);
    request(0xa1, VIDEO_REQUEST_GET_DEF, VIDEO_VS_CTL_PROBE << 8);
    assert(parameters.dwMaxPayloadTransferSize == expected);
    parameters.dwFrameInterval = P4_UVC_INTERVAL_30FPS;
    request(0x21, VIDEO_REQUEST_SET_CUR, VIDEO_VS_CTL_PROBE << 8);
    request(0xa1, VIDEO_REQUEST_GET_CUR, VIDEO_VS_CTL_PROBE << 8);
    assert(parameters.dwMaxPayloadTransferSize == expected);
    request(0x21, VIDEO_REQUEST_SET_CUR, VIDEO_VS_CTL_COMMIT << 8);
    request(0xa1, VIDEO_REQUEST_GET_CUR, VIDEO_VS_CTL_COMMIT << 8);
    assert(parameters.dwMaxPayloadTransferSize == expected);
    request(TUSB_REQ_RCPT_INTERFACE, TUSB_REQ_SET_INTERFACE, 1);
    assert(tud_video_n_streaming(0, 0));
    static uint8_t frame[1200];
    assert(tud_video_n_frame_xfer(0, 0, frame, sizeof(frame)));
}

int main(void)
{
    videod_init();
    build_configurations();
    negotiate(s_hs_configuration, s_hs_config_len, 1024);
    negotiate(s_fs_configuration, s_fs_config_len, 512);
    return 0;
}
