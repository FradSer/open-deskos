/* Exercise the complete generated CSI lifecycle against deterministic host devices. */
#include <assert.h>
#include <stdbool.h>
#include <stdint.h>
#include <stddef.h>
#include <string.h>
typedef int esp_err_t;
typedef int gpio_num_t;
typedef int _lock_t;
typedef void *esp_sccb_io_handle_t;
typedef void *i2c_master_bus_handle_t;
typedef void *jpeg_encoder_handle_t;
#define ESP_OK 0
#define ESP_FAIL -1
#define ESP_ERR_NOT_FOUND 1
#define ESP_ERR_INVALID_ARG 2
#define ESP_ERR_NO_MEM 3
#define ESP_ERR_INVALID_STATE 4
#define ESP_RETURN_ON_ERROR(value, ...) do { int rc=(value); if(rc!=ESP_OK) return rc; } while(0)
#define ESP_RETURN_ON_FALSE(value,error,...) do { if(!(value)) return error; } while(0)
#define ESP_GOTO_ON_ERROR(value,label,...) do { int rc=(value); if(rc!=ESP_OK) { ret=rc; goto label; } } while(0)
#define ESP_LOGE(tag,...) ((void)(tag))
#define ESP_LOGD ESP_LOGE
#define ESP_LOGW ESP_LOGE
#define ESP_LOGI ESP_LOGE
#define CONFIG_ESP_VIDEO_ENABLE_MIPI_CSI_VIDEO_DEVICE 1
#define CONFIG_ESP_VIDEO_ENABLE_HW_JPEG_ENC_VIDEO_DEVICE 1
#define CONFIG_ESP_VIDEO_ENABLE_ISP_VIDEO_DEVICE 1
#define ESP_VIDEO_ENABLE_SCCB_DEVICE 1
#define ESP_VIDEO_INIT_FLAGS_MIPI_CSI 1U
#define ESP_VIDEO_INIT_FLAGS_DVP 2U
#define ESP_VIDEO_INIT_FLAGS_SPI 4U
#define ESP_VIDEO_INIT_FLAGS_ISP 8U
#define ESP_VIDEO_INIT_FLAGS_JPEG_ENC 64U
#define ESP_VIDEO_INIT_FLAGS_MOTOR 128U
#define ESP_VIDEO_INIT_FLAGS_ALL 511U
#define ESP_CAM_SENSOR_MIPI_CSI 1
#define CSI_NAME "csi"
#define GPIO_NUM_NC -1
#define I2C_NUM_MAX 1
#define I2C_CLK_SRC_DEFAULT 0
#define I2C_ADDR_BIT_LEN_7 7
typedef struct {
    int clk_source,i2c_port,scl_io_num,sda_io_num,glitch_ignore_cnt;
    struct { bool enable_internal_pullup; } flags;
} i2c_master_bus_config_t;
typedef struct { int dev_addr_length,device_address,scl_speed_hz; } sccb_i2c_config_t;
typedef struct {
    bool init_sccb;
    union {
        struct { int port,scl_pin,sda_pin; } i2c_config;
        void *i2c_handle;
    };
    unsigned freq;
} esp_video_init_sccb_config_t;
typedef struct {
    esp_video_init_sccb_config_t sccb_config;
    int reset_pin,pwdn_pin;
    bool dont_init_ldo;
} esp_video_init_csi_config_t;
typedef struct {
    esp_video_init_csi_config_t *csi;
    struct { jpeg_encoder_handle_t enc_handle; } *jpeg_enc;
} esp_video_init_config_t;
typedef struct { bool dont_init_ldo; } esp_video_csi_device_config_t;
typedef struct { bool isp_info; } esp_cam_sensor_format_t;
typedef struct {
    int reset_pin,pwdn_pin,sensor_port;
    void *sccb_handle;
    const esp_cam_sensor_format_t *cur_format;
    const char *name;
} esp_cam_sensor_config_t;
typedef esp_cam_sensor_config_t esp_cam_sensor_device_t;
typedef struct { esp_cam_sensor_device_t *sensor; } esp_video_cam_t;
typedef struct {
    int port,sccb_addr;
    esp_cam_sensor_device_t *(*detect)(esp_cam_sensor_config_t *);
} esp_cam_sensor_detect_fn_t;

static bool bus_live,sccb_live,sensor_live,csi_live,isp_live,jpeg_live;
static bool fail_create,fail_format,fail_detect,fail_sensor,fail_sccb,fail_i2c,fail_csi,fail_isp,fail_jpeg;
static unsigned sensor_calls,csi_calls,sccb_calls,i2c_calls,jpeg_calls;
static esp_cam_sensor_device_t sensor;
static void _lock_acquire_recursive(_lock_t *lock) { ++*lock; }
static void _lock_release_recursive(_lock_t *lock) { assert(*lock>0); --*lock; }
static void gpio_reset_pin(int pin) { assert(!sensor_live); }
static esp_err_t i2c_new_master_bus(i2c_master_bus_config_t *c,void **bus) {
    assert(!bus_live); bus_live=true; *bus=(void *)2; return ESP_OK;
}
static esp_err_t i2c_del_master_bus(void *bus) {
    assert(bus==(void *)2 && bus_live && !sccb_live && !sensor_live); ++i2c_calls;
    if(fail_i2c) return ESP_FAIL;
    bus_live=false; return ESP_OK;
}
static esp_err_t sccb_new_i2c_io(void *bus,sccb_i2c_config_t *c,void **io) {
    assert(!sccb_live && (bus==(void *)3 || (bus==(void *)2 && bus_live)));
    *io=(void *)1; sccb_live=true; return ESP_OK;
}
static esp_err_t esp_sccb_del_i2c_io(void *io) {
    assert(io==(void *)1 && sccb_live && !sensor_live); ++sccb_calls;
    if(fail_sccb) return ESP_FAIL;
    sccb_live=false; return ESP_OK;
}
static esp_cam_sensor_device_t *detect(esp_cam_sensor_config_t *config) {
    assert(!sensor_live && sccb_live);
    if(fail_detect) return NULL;
    sensor=*config; sensor_live=true; return &sensor;
}
static void esp_cam_sensor_detect_get_array(esp_cam_sensor_detect_fn_t **start,esp_cam_sensor_detect_fn_t **end) {
    static esp_cam_sensor_detect_fn_t detector={ESP_CAM_SENSOR_MIPI_CSI,0x30,detect};
    *start=&detector; *end=*start+1;
}
static esp_err_t esp_cam_sensor_set_format(esp_cam_sensor_device_t *cam,void *format) {
    static const esp_cam_sensor_format_t raw={true};
    assert(sensor_live && cam==&sensor); cam->cur_format=&raw;
    return fail_format ? ESP_FAIL : ESP_OK;
}
static esp_err_t esp_cam_sensor_del_dev(esp_cam_sensor_device_t *cam) {
    assert(sensor_live && cam==&sensor && !csi_live && sccb_live); ++sensor_calls;
    if(fail_sensor) return ESP_FAIL;
    sensor_live=false; sensor.sccb_handle=NULL; return ESP_OK;
}
static esp_err_t esp_video_create_csi_video_device(esp_cam_sensor_device_t *cam,esp_video_csi_device_config_t *config) {
    assert(!csi_live && cam==&sensor);
    if(fail_create) return ESP_FAIL;
    csi_live=true; return ESP_OK;
}
static esp_err_t esp_video_device_common_get_video_cam(const char *name,esp_video_cam_t *cam) {
    assert(csi_live && sensor_live); cam->sensor=&sensor; return ESP_OK;
}
static esp_err_t esp_video_destroy_csi_video_device(void) {
    assert(csi_live && sensor_live); ++csi_calls;
    if(fail_csi) return ESP_FAIL;
    csi_live=false; return ESP_OK;
}
static esp_err_t esp_video_create_isp_video_device(void) {
    assert(!isp_live); isp_live=true; return ESP_OK;
}
static esp_err_t esp_video_destroy_isp_video_device(void) {
    assert(isp_live); if(fail_isp) return ESP_FAIL;
    isp_live=false; return ESP_OK;
}
static esp_err_t esp_video_create_jpeg_enc_video_device(jpeg_encoder_handle_t handle) {
    assert(!jpeg_live); jpeg_live=true; return ESP_OK;
}
static esp_err_t esp_video_destroy_jpeg_enc_video_device(void) {
    assert(jpeg_live); ++jpeg_calls;
    if(fail_jpeg) return ESP_FAIL;
    jpeg_live=false; return ESP_OK;
}
#if CONFIG_ESP_VIDEO_ENABLE_ISP_PIPELINE_CONTROLLER
#define ESP_VIDEO_MIPI_CSI_DEVICE_NAME "/dev/video0"
#define ESP_VIDEO_ISP1_DEVICE_NAME "/dev/video20"
typedef int esp_ipa_config_t;
typedef struct { const char *cam_dev,*isp_dev; const esp_ipa_config_t *ipa_config; } esp_video_isp_config_t;
static bool pipeline_live,fail_pipeline_init,fail_pipeline_release;
static const esp_ipa_config_t *esp_ipa_pipeline_get_config(const char *name) {
    static const esp_ipa_config_t ipa=1;
    return &ipa;
}
static esp_err_t esp_video_isp_pipeline_init(const esp_video_isp_config_t *cfg) {
    assert(csi_live && !pipeline_live);
    if(fail_pipeline_init) return ESP_FAIL;
    pipeline_live=true; return ESP_OK;
}
static bool esp_video_isp_pipeline_is_initialized(void) { return pipeline_live; }
static esp_err_t esp_video_isp_pipeline_deinit(void) {
    assert(pipeline_live && csi_live && sensor_live);
    if(fail_pipeline_release) return ESP_FAIL;
    pipeline_live=false; return ESP_OK;
}
#endif
/* GENERATED_INIT */

static esp_video_init_csi_config_t csi={.sccb_config={.i2c_handle=(void *)3}};
static const esp_video_init_config_t config={.csi=&csi};
static void released(void) {
    assert(!jpeg_live && !csi_live && !isp_live && !sensor_live && !sccb_live && !bus_live);
#if CONFIG_ESP_VIDEO_ENABLE_ISP_PIPELINE_CONTROLLER
    assert(!pipeline_live);
#endif
    assert(!s_video_device_inited_flags && !s_init_lock && !s_sccb_ios[0].handle);
    assert(esp_video_deinit()==ESP_OK && !s_init_lock);
}
int main(void) {
    assert(esp_video_init_with_flags(&config,ESP_VIDEO_INIT_FLAGS_MIPI_CSI)==ESP_OK);
    assert(esp_video_deinit()==ESP_OK && !i2c_calls && !jpeg_calls); released();

    fail_create=fail_sensor=true;
    assert(esp_video_init(&config)==ESP_FAIL);
    assert(!csi_live && sensor_live && sccb_live && !s_init_lock);
    assert(esp_video_init(&config)==ESP_ERR_INVALID_STATE && !s_init_lock);
    assert(esp_video_deinit()==ESP_FAIL && sccb_live && sensor_live);
    fail_create=fail_sensor=false;
    assert(esp_video_deinit()==ESP_OK); released();

    fail_format=fail_sccb=true;
    assert(esp_video_init(&config)==ESP_FAIL && !sensor_live && sccb_live);
    assert(esp_video_deinit()==ESP_FAIL && !s_init_lock);
    fail_format=fail_sccb=false;
    assert(esp_video_deinit()==ESP_OK); released();

    fail_detect=fail_sccb=true;
    assert(esp_video_init(&config)==ESP_FAIL && !sensor_live && sccb_live);
    assert(esp_video_init(&config)==ESP_ERR_INVALID_STATE && !s_init_lock);
    fail_detect=fail_sccb=false;
    assert(esp_video_deinit()==ESP_OK); released();

#if CONFIG_ESP_VIDEO_ENABLE_ISP_PIPELINE_CONTROLLER
    fail_pipeline_init=fail_csi=true;
    unsigned before=csi_calls;
    assert(esp_video_init(&config)==ESP_FAIL && !pipeline_live && csi_live && sensor_live && sccb_live);
    assert(csi_calls==before+1 && !s_init_lock);
    assert(esp_video_init(&config)==ESP_ERR_INVALID_STATE && !s_init_lock);
    fail_pipeline_init=fail_csi=false;
    assert(esp_video_deinit()==ESP_OK); released();

    assert(esp_video_init(&config)==ESP_OK && pipeline_live);
    fail_pipeline_release=true;
    assert(esp_video_deinit()==ESP_FAIL && pipeline_live && csi_live && sensor_live && sccb_live);
    fail_pipeline_release=false;
    assert(esp_video_deinit()==ESP_OK); released();
#endif

    assert(esp_video_init(&config)==ESP_OK);
    fail_jpeg=true;
    assert(esp_video_deinit()==ESP_FAIL && jpeg_live && csi_live && isp_live);
    fail_jpeg=false; fail_csi=true;
    assert(esp_video_deinit()==ESP_FAIL && !jpeg_live && csi_live && sensor_live);
    assert(esp_video_init(&config)==ESP_ERR_INVALID_STATE && !s_init_lock);
    unsigned jpeg_done=jpeg_calls;
    fail_csi=false; fail_sensor=true;
    assert(esp_video_deinit()==ESP_FAIL && !csi_live && sensor_live && sccb_live);
    unsigned csi_done=csi_calls;
    fail_sensor=false; fail_sccb=true;
    assert(esp_video_deinit()==ESP_FAIL && !sensor_live && sccb_live && s_sccb_ios[0].handle==(void *)1);
    unsigned sensor_done=sensor_calls;
    fail_sccb=false; fail_isp=true;
    assert(esp_video_deinit()==ESP_FAIL && !sccb_live && isp_live);
    fail_isp=false;
    assert(esp_video_deinit()==ESP_OK && !i2c_calls); released();
    assert(jpeg_calls==jpeg_done && csi_calls==csi_done && sensor_calls==sensor_done);

    csi.sccb_config=(esp_video_init_sccb_config_t){.init_sccb=true,.i2c_config={.port=0}};
    assert(esp_video_init(&config)==ESP_OK && bus_live);
    assert(esp_video_deinit_with_flags(ESP_VIDEO_INIT_FLAGS_JPEG_ENC)==ESP_OK);
    assert(bus_live && sccb_live && s_sccb_ios[0].handle==(void *)1);
    fail_i2c=true;
    assert(esp_video_deinit()==ESP_FAIL && bus_live && !sccb_live && !s_init_lock);
    unsigned sccb_done=sccb_calls;
    fail_i2c=false;
    assert(esp_video_deinit()==ESP_OK && sccb_calls==sccb_done && i2c_calls==2); released();
    return 0;
}
