/* Actual transport callbacks with deterministic mutex and UAC lifecycle mocks. */
#include <assert.h>
#include <stdbool.h>
#include <stdint.h>
#include <stddef.h>
#include <stdatomic.h>
#include <string.h>
typedef int esp_err_t;
typedef void *i2c_master_bus_handle_t;
#define ESP_OK 0
#define ESP_FAIL -1
#define ESP_ERR_INVALID_ARG 1
#define ESP_ERR_INVALID_STATE 2
#define ESP_ERR_TIMEOUT 3
#define pdTRUE 1
#define portMAX_DELAY 0xffffffffU
#define pdMS_TO_TICKS(value) (value)
#define P4_USB_MIC_INTERFACE_NUMBER 3
#define CONTROL_STAGE_SETUP 1
#define CONTROL_STAGE_ACK 3
#define TUSB_REQ_RCPT_INTERFACE 1
#define TUSB_REQ_SET_INTERFACE 11
#define TUSB_REQ_TYPE_CLASS 1
#define VIDEO_VS_CTL_PROBE 1
#define VIDEO_VS_CTL_COMMIT 2
#define VIDEO_REQUEST_SET_CUR 0x01
#define VIDEO_REQUEST_GET_CUR 0x81
#define VIDEO_REQUEST_GET_MIN 0x82
#define VIDEO_REQUEST_GET_LEN 0x85
#define VIDEO_REQUEST_GET_INFO 0x86
typedef struct {
    union {
        uint8_t bmRequestType;
        struct { uint8_t recipient:5, type:2, direction:1; } bmRequestType_bit;
    };
    uint8_t bRequest;
    uint16_t wIndex, wValue;
} tusb_control_request_t;
typedef struct {
    const char *name;
    void (*init)(void);
    void (*reset)(uint8_t);
    void (*open)(void);
    bool (*control_xfer_cb)(uint8_t, uint8_t, const tusb_control_request_t *);
    void (*xfer_cb)(void);
} usbd_class_driver_t;
typedef struct { uint32_t dwMaxPayloadTransferSize; } video_probe_and_commit_control_t;
typedef struct { uint8_t header[2]; } tusb_video_payload_header_t;
#define CFG_TUD_VIDEO_STREAMING_EP_BUFSIZE 1024
#define VIDEO_ERROR_NONE 0
void tud_video_frame_xfer_complete_cb(uint_fast8_t, uint_fast8_t);
int tud_video_commit_cb(uint_fast8_t, uint_fast8_t, video_probe_and_commit_control_t const *);
typedef struct { bool busy; } StaticSemaphore_t;
typedef StaticSemaphore_t *SemaphoreHandle_t;
static SemaphoreHandle_t xSemaphoreCreateMutexStatic(StaticSemaphore_t *storage) { return storage; }
static int xSemaphoreTake(SemaphoreHandle_t lock,unsigned ticks) { if(lock->busy) return 0; lock->busy=true; return pdTRUE; }
static int xSemaphoreGive(SemaphoreHandle_t lock) { assert(lock->busy); lock->busy=false; return pdTRUE; }
/* GENERATED_PORTS */
typedef struct { bool skip_tinyusb_init; esp_err_t (*input_cb)(uint8_t *,size_t,size_t *,void *); int mic_itf_num,spk_itf_num; } uac_device_config_t;
static unsigned init_calls,deinit_calls;
static bool allocated,worker_live;
static int fail_init,fail_deinit;
static esp_err_t uac_device_init(uac_device_config_t *config) {
    ++init_calls; assert(config->skip_tinyusb_init && config->mic_itf_num==3 && config->spk_itf_num==-1);
    if(allocated) return ESP_OK;
    allocated=true;
    if(fail_init) return ESP_FAIL;
    worker_live=true;
    return ESP_OK;
}
static esp_err_t uac_device_deinit_after_usb_stop(void) {
    ++deinit_calls; if(fail_deinit) return ESP_ERR_TIMEOUT;
    allocated=worker_live=false; return ESP_OK;
}
static bool tud_mounted(void) { return true; }
static bool stream_active, usb_owns_frame;
static bool tud_video_n_streaming(int a,int b) { assert(a==0 && b==0); return stream_active; }
static bool usbd_edpt_busy(int rh,int endpoint) { assert(rh==0 && endpoint==0x81); return false; }
static bool reject_transfer;
static bool tud_video_n_frame_xfer(int a,int b,uint8_t *frame,size_t length) {
    assert(a==0 && b==0 && length==8);
    if (reject_transfer || usb_owns_frame || !stream_active) return false;
    usb_owns_frame=true;
    return true;
}
static void videod_open(void) {}
static void videod_xfer_cb(void) {}
static bool videod_control_xfer_cb(uint8_t rhport,uint8_t stage,const tusb_control_request_t *request);
/* GENERATED_TRANSPORT */
static const usbd_class_driver_t *driver;
static bool reject_control;
static unsigned forwarded_controls;
static bool videod_control_xfer_cb(uint8_t rhport,uint8_t stage,const tusb_control_request_t *request) {
    assert(rhport==0 && s_video_lock->busy);
    ++forwarded_controls;
    if (reject_control) return false;
    if (request->bmRequestType_bit.type==TUSB_REQ_TYPE_CLASS && request->wIndex==1) {
        /* TinyUSB enters VS_STATE_PROBING even for a read or a rejected request. */
        if (request->wValue>>8==VIDEO_VS_CTL_PROBE) stream_active=false;
        if (request->wValue>>8==VIDEO_VS_CTL_COMMIT && request->bRequest==VIDEO_REQUEST_GET_MIN) return false;
    }
    if (stage==CONTROL_STAGE_SETUP && request->bmRequestType==TUSB_REQ_RCPT_INTERFACE &&
        request->bRequest==TUSB_REQ_SET_INTERFACE && request->wIndex==1) {
        /* TinyUSB _open_vs_itf drops any frame without notifying the application. */
        usb_owns_frame=false;
        stream_active=request->wValue==1;
    }
    return true;
}
static void set_interface(bool active) {
    const tusb_control_request_t request={.bmRequestType=TUSB_REQ_RCPT_INTERFACE,
        .bRequest=TUSB_REQ_SET_INTERFACE,.wIndex=1,.wValue=active};
    assert(driver->control_xfer_cb(0,CONTROL_STAGE_SETUP,&request));
}
static void check_negotiation(bool allowed) {
    const uint8_t selectors[]={VIDEO_VS_CTL_PROBE,VIDEO_VS_CTL_COMMIT};
    for (int i=0;i<2;i++) {
        const tusb_control_request_t request={.bmRequestType=0x21,.bRequest=VIDEO_REQUEST_SET_CUR,
            .wIndex=1,.wValue=selectors[i]<<8};
        const unsigned before=forwarded_controls;
        assert(driver->control_xfer_cb(0,CONTROL_STAGE_SETUP,&request)==allowed);
        assert(forwarded_controls==before+(allowed ? 1 : 0));
    }
}
static void commit(uint32_t packet_size) {
    set_interface(false);
    check_negotiation(true);
    const video_probe_and_commit_control_t params={.dwMaxPayloadTransferSize=packet_size};
    assert(tud_video_commit_cb(0,0,&params)==VIDEO_ERROR_NONE);
    stream_active=usb_owns_frame=false;
}
static unsigned read_calls;
static esp_err_t read_source(uint8_t *data,size_t length,size_t *read,void *context) {
    assert(context==(void *)0x66 && s_audio_lock->busy); ++read_calls;
    memset(data,5,length); *read=length; return ESP_OK;
}
int main(void) {
    uint8_t drivers=0;
    driver=usbd_app_driver_get_cb(&drivers);
    assert(drivers==1 && driver->open==videod_open && driver->xfer_cb==videod_xfer_cb);
    driver->init();
    const p4_usb_port_t *port=p4_usb_default_port();
    const p4_audio_source_t source={.context=(void *)0x66,.read=read_source};
    const p4_audio_source_t other={.read=read_source};
    assert(port->bind_audio(port->context,&source)==ESP_OK && worker_live);
    uint8_t data[8]={0}; size_t read=0;
    assert(input(data,8,&read,NULL)==ESP_OK && read==8 && data[0]==5 && read_calls==1);
    assert(port->bind_audio(port->context,&other)==ESP_ERR_INVALID_STATE);
    s_audio_lock->busy=true;
    assert(port->unbind_audio(port->context,&source)==ESP_ERR_TIMEOUT && s_source==&source);
    s_audio_lock->busy=false;
    assert(port->unbind_audio(port->context,&source)==ESP_OK && s_source==NULL);
    memset(data,7,8); assert(input(data,8,&read,NULL)==ESP_OK && data[0]==0 && read_calls==1);
    assert(p4_usb_audio_deinit_after_usb_stop()==ESP_OK);
    fail_init=1;
    assert(port->bind_audio(port->context,&source)==ESP_FAIL && allocated && !worker_live);
    assert(port->unbind_audio(port->context,&source)==ESP_OK);
    unsigned failed_calls=init_calls;
    fail_init=0;
    assert(port->bind_audio(port->context,&source)==ESP_FAIL && init_calls==failed_calls);
    assert(!worker_live && s_source==NULL);
    fail_deinit=1; assert(p4_usb_audio_deinit_after_usb_stop()==ESP_ERR_TIMEOUT);
    assert(port->bind_audio(port->context,&source)==ESP_FAIL);
    fail_deinit=0; assert(p4_usb_audio_deinit_after_usb_stop()==ESP_OK);
    assert(port->bind_audio(port->context,&source)==ESP_OK && worker_live);
    commit(1024);
    set_interface(true);
    assert(port->video.mounted(port->video.context) && port->video.streaming(port->video.context));
    assert(!port->video.busy(port->video.context));
    assert(port->video.transfer(port->video.context,data,8));
    assert(port->video.busy(port->video.context)); /* The endpoint is idle between USB packets. */
    check_negotiation(false);
    const tusb_control_request_t probe={.bmRequestType=0xa1,.bRequest=VIDEO_REQUEST_GET_CUR,
        .wIndex=1,.wValue=VIDEO_VS_CTL_PROBE<<8};
    const uint8_t reads[]={VIDEO_REQUEST_GET_CUR,VIDEO_REQUEST_GET_LEN,VIDEO_REQUEST_GET_INFO};
    for (size_t i=0;i<sizeof(reads);i++) {
        tusb_control_request_t query=probe;
        query.bRequest=reads[i];
        assert(driver->control_xfer_cb(0,CONTROL_STAGE_SETUP,&query));
        assert(driver->control_xfer_cb(0,CONTROL_STAGE_ACK,&query));
        assert(stream_active);
    }
    tusb_control_request_t range=probe;
    range.bRequest=VIDEO_REQUEST_GET_MIN;
    assert(!driver->control_xfer_cb(0,CONTROL_STAGE_SETUP,&range));
    tusb_control_request_t wrong_direction=probe;
    wrong_direction.bmRequestType=0x21;
    assert(!driver->control_xfer_cb(0,CONTROL_STAGE_SETUP,&wrong_direction));
    assert(port->video.busy(port->video.context) && usb_owns_frame);
    tusb_control_request_t request={.bmRequestType=TUSB_REQ_RCPT_INTERFACE,
        .bRequest=TUSB_REQ_SET_INTERFACE,.wIndex=0,.wValue=1};
    assert(driver->control_xfer_cb(0,CONTROL_STAGE_SETUP,&request));
    request.wIndex=1;
    assert(driver->control_xfer_cb(0,CONTROL_STAGE_ACK,&request));
    reject_control=true;
    assert(!driver->control_xfer_cb(0,CONTROL_STAGE_SETUP,&request));
    reject_control=false;
    assert(port->video.busy(port->video.context) && usb_owns_frame);
    usb_owns_frame=false;
    tud_video_frame_xfer_complete_cb(0,0);
    assert(!port->video.busy(port->video.context));
    assert(port->video.transfer(port->video.context,data,8));
    commit(1024);
    set_interface(false); /* TinyUSB keeps a commit that has not started streaming yet. */
    set_interface(true);
    assert(!port->video.busy(port->video.context));
    assert(port->video.transfer(port->video.context,data,8));
    set_interface(false);
    assert(!port->video.streaming(port->video.context));
    commit(1024);
    set_interface(true);
    assert(port->video.streaming(port->video.context) && !port->video.busy(port->video.context));
    assert(port->video.transfer(port->video.context,data,8));
    set_interface(false);
    set_interface(true); /* Both SET_INTERFACE requests finish between camera frames. */
    assert(!port->video.streaming(port->video.context));
    assert(!port->video.transfer(port->video.context,data,8) && !usb_owns_frame);
    check_negotiation(false);
    commit(1024);
    assert(driver->control_xfer_cb(0,CONTROL_STAGE_SETUP,&probe));
    set_interface(false);
    set_interface(true);
    assert(!port->video.streaming(port->video.context));
    assert(!port->video.transfer(port->video.context,data,8) && !usb_owns_frame);
    commit(0);
    set_interface(true);
    assert(!port->video.streaming(port->video.context));
    commit(1024);
    set_interface(true);
    assert(port->video.streaming(port->video.context));
    assert(!port->video.busy(port->video.context));
    assert(port->video.transfer(port->video.context,data,8));
    assert(!port->video.transfer(port->video.context,data,8) && port->video.busy(port->video.context));
    set_interface(true); /* The host can also select the same alternate again. */
    assert(!port->video.busy(port->video.context));
    s_video_lock->busy=true;
    assert(!port->video.transfer(port->video.context,data,8) && !usb_owns_frame);
    s_video_lock->busy=false;
    reject_transfer=true;
    assert(!port->video.transfer(port->video.context,data,8));
    assert(!port->video.busy(port->video.context));
    reject_transfer=false;
    assert(port->video.transfer(port->video.context,data,8));
    driver->reset(0);
    check_negotiation(true);
    usb_owns_frame=false;
    tud_video_frame_xfer_complete_cb(0,0);
    assert(!port->video.streaming(port->video.context) && !port->video.busy(port->video.context));
    set_interface(true);
    assert(!port->video.transfer(port->video.context,data,8));
    commit(1024);
    set_interface(true);
    assert(port->video.transfer(port->video.context,data,8));
    assert(port->unbind_audio(port->context,&source)==ESP_OK);
    assert(p4_usb_audio_deinit_after_usb_stop()==ESP_OK);
    return 0;
}
