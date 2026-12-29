#!/usr/bin/env python3
"""Extend the reviewed esp_video sources in the build directory."""
from hashlib import sha256
from pathlib import Path
import sys

REVIEWED = {
    'esp_video.c': '5f3354de85f4f1c1e17109fa5f9604dfaf71294e5115282d74ff134356fa386b',
    'esp_video_ioctl.c': 'a803131aeb56f102e7bf4a6114ad5d9aa4bc8a59b24c51517c9d630868fa71a9',
    'esp_video_init.c': '71567a8540583aea66d59ecfcb691230f6e04acf18a6c7c87e9152777279e0e7',
}


def replace(source: str, old: str, new: str, count: int = 1) -> str:
    if source.count(old) != count:
        raise ValueError('Unexpected reviewed video source layout: ' + old.splitlines()[0])
    return source.replace(old, new)


def extend_receive(video: str) -> str:
    # Keep the SDK argument and stream checks before consulting the stop flag.
    trigger = """    if (video->device_caps & V4L2_CAP_VIDEO_M2M) {
        /**
         * Software M2M device:"""
    video = replace(video, trigger, """    atomic_bool *running = p4_video_receiver_flag(video);
    if (running != NULL && !atomic_load(running)) {
        return ESP_ERR_TIMEOUT;
    }

""" + trigger)
    return replace(video, 'ret = xSemaphoreTake(stream->ready_sem, (TickType_t)ticks);',
                   'ret = p4_video_receive_wait(stream->ready_sem, (TickType_t)ticks, running);')


# The SDK owns a registered CSI device. After unregistering it, or if registration
# fails, retain its dependencies independently until each release succeeds.
PENDING_CSI = """
#if CONFIG_ESP_VIDEO_ENABLE_MIPI_CSI_VIDEO_DEVICE
static bool s_odk_csi_closing;
static esp_cam_sensor_device_t *s_odk_pending_csi_sensor;
static esp_sccb_io_handle_t s_odk_pending_csi_io;

static esp_err_t odk_release_csi_sensor(void)
{
    if (s_odk_pending_csi_sensor) {
        ESP_RETURN_ON_ERROR(destroy_cam_device(s_odk_pending_csi_sensor), TAG, "Release CSI sensor");
        s_odk_pending_csi_sensor = NULL;
    }
    if (s_odk_pending_csi_io) {
        ESP_RETURN_ON_ERROR(esp_video_sccb_io_del(s_odk_pending_csi_io), TAG, "Release CSI SCCB");
        s_odk_pending_csi_io = NULL;
    }
    s_odk_csi_closing = false;
    return ESP_OK;
}
#endif
"""


def extend_init(init: str) -> str:
    # A failed SCCB deletion must not erase the driver's I2C/I3C binding.
    init = replace(init, '    bool is_i3c = false;', '    esp_video_sccb_io_record_t *record = NULL;')
    init = replace(init, """            is_i3c = s_sccb_ios[i].is_i3c;
            s_sccb_ios[i].handle = NULL;
            s_sccb_ios[i].is_i3c = false;""", '            record = &s_sccb_ios[i];')
    init = replace(init, """#if ESP_SCCB_I3C_SUPPORTED
    if (is_i3c) {
        return esp_sccb_del_i3c_io(handle);
    }
#else
    (void)is_i3c;
#endif

    return esp_sccb_del_i2c_io(handle);
}""", """    esp_err_t ret;
#if ESP_SCCB_I3C_SUPPORTED
    if (record && record->is_i3c) {
        ret = esp_sccb_del_i3c_io(handle);
    } else
#endif
    {
        ret = esp_sccb_del_i2c_io(handle);
    }
    if (ret == ESP_OK && record) {
        *record = (esp_video_sccb_io_record_t){0};
    }
    return ret;
}
""" + PENDING_CSI)

    # The outer init failure handler unwinds the device flags under s_init_lock.
    # Defer CSI teardown on accessory failure to the same checked release path.
    init = replace(init, 'esp_video_destroy_csi_video_device();',
                   's_video_device_inited_flags |= ESP_VIDEO_INIT_FLAGS_MIPI_CSI;', 4)
    init = replace(init, 'fail_3:\n    if (config->is_motor) {', """fail_3:
#if CONFIG_ESP_VIDEO_ENABLE_MIPI_CSI_VIDEO_DEVICE
    if (!config->is_motor && config->sensor_cfg.detect->port == ESP_CAM_SENSOR_MIPI_CSI) {
        s_odk_csi_closing = true;
        if (!(s_video_device_inited_flags & ESP_VIDEO_INIT_FLAGS_MIPI_CSI)) {
            s_odk_pending_csi_sensor = cam_dev;
            s_odk_pending_csi_io = sccb_io;
            s_video_device_inited_flags |= ESP_VIDEO_INIT_FLAGS_MIPI_CSI;
        }
        return ret;
    }
#endif
    if (config->is_motor) {""")
    failure = """        esp_err_t sccb_ret = esp_video_sccb_io_del(sccb_io);
        if (sccb_ret != ESP_OK) {"""
    init = replace(init, failure, failure + """
#if CONFIG_ESP_VIDEO_ENABLE_MIPI_CSI_VIDEO_DEVICE
            if (!config->is_motor && config->sensor_cfg.detect->port == ESP_CAM_SENSOR_MIPI_CSI) {
                s_odk_csi_closing = true;
                s_odk_pending_csi_io = sccb_io;
                s_video_device_inited_flags |= ESP_VIDEO_INIT_FLAGS_MIPI_CSI;
                return ret == ESP_OK ? sccb_ret : ret;
            }
#endif""")
    init = replace(init, 'static esp_err_t destroy_csi_video_device(void)\n{\n    esp_err_t ret = ESP_OK;', """static esp_err_t destroy_csi_video_device(void)
{
    s_odk_csi_closing = true;
    if (s_odk_pending_csi_sensor || s_odk_pending_csi_io) {
        return odk_release_csi_sensor();
    }""")
    init = replace(init, """    ESP_RETURN_ON_ERROR(esp_video_sccb_io_del(cam.sensor->sccb_handle), TAG, "Failed to delete SCCB device");
    ESP_RETURN_ON_ERROR(destroy_cam_device(cam.sensor), TAG, "Failed to delete CSI sensor");
""", '')
    unregister = '    ESP_RETURN_ON_ERROR(esp_video_destroy_csi_video_device(), TAG, "Failed to destroy CSI video device");'
    init = replace(init, unregister + '\n\n    return ret;', unregister + """
    s_odk_pending_csi_sensor = cam.sensor;
    s_odk_pending_csi_io = cam.sensor->sccb_handle;
    return odk_release_csi_sensor();""")
    acquire = '    _lock_acquire_recursive(&s_init_lock);\n\n#if CONFIG_ESP_VIDEO_ENABLE_ISP_VIDEO_DEVICE'
    init = replace(init, acquire, """    _lock_acquire_recursive(&s_init_lock);

#if CONFIG_ESP_VIDEO_ENABLE_MIPI_CSI_VIDEO_DEVICE
    if ((flags & ESP_VIDEO_INIT_FLAGS_MIPI_CSI) && s_odk_csi_closing) {
        _lock_release_recursive(&s_init_lock);
        return ESP_ERR_INVALID_STATE;
    }
#endif
#if CONFIG_ESP_VIDEO_ENABLE_ISP_VIDEO_DEVICE""")

    # Do not discard a bus after a failed release or a partial deinit. The
    # borrowed I2C handle never enters s_i2c_dev and stays with the P4 plugin.
    cleanup = 'fail0:\n#endif\n#if ESP_VIDEO_ENABLE_SCCB_DEVICE'
    init = replace(init, cleanup, cleanup + """
    if (ret != ESP_OK || (s_video_device_inited_flags & (ESP_VIDEO_INIT_FLAGS_MIPI_CSI |
            ESP_VIDEO_INIT_FLAGS_MOTOR | ESP_VIDEO_INIT_FLAGS_DVP | ESP_VIDEO_INIT_FLAGS_SPI))) {
        goto odk_unlock;
    }
""")
    init = replace(init, '            i2c_del_master_bus(s_i2c_dev[i].i2c_handle);',
                   '            ESP_GOTO_ON_ERROR(i2c_del_master_bus(s_i2c_dev[i].i2c_handle), odk_unlock, TAG, "Release sensor I2C");')
    last = '    memset(s_spi_dev, 0, sizeof(s_spi_dev));\n#endif'
    return replace(init, last, last + """
#if ESP_VIDEO_ENABLE_SCCB_DEVICE
odk_unlock:
#endif""")


def generate(source_dir: Path, output_dir: Path) -> None:
    sources: dict[str, str] = {}
    for name, expected in REVIEWED.items():
        original = (source_dir / name).read_bytes()
        if sha256(original).hexdigest() != expected:
            raise ValueError('Video source does not match the reviewed lifecycle revision: ' + name)
        sources[name] = original.decode('utf-8')
    for name in ('esp_video.c', 'esp_video_ioctl.c'):
        sources[name] = replace(sources[name], '#include <stdio.h>', '#include <stdio.h>\n#include "p4_video_lifecycle.h"')
    sources['esp_video.c'] = extend_receive(sources['esp_video.c'])
    sources['esp_video_ioctl.c'] = replace(sources['esp_video_ioctl.c'], '    switch (cmd) {', """    switch (cmd) {
    case VIDIOC_P4_RECEIVER_FLAG:
        ret = p4_video_bind_receiver(video, *(atomic_bool **)arg_ptr);
        break;""")
    sources['esp_video_init.c'] = extend_init(sources['esp_video_init.c'])
    output_dir.mkdir(parents=True, exist_ok=True)
    for name, source in sources.items():
        (output_dir / ('odk_' + name)).write_text(source, encoding='utf-8')


if __name__ == '__main__':
    if len(sys.argv) != 3:
        raise SystemExit('Usage: extend_video_lifecycle.py <upstream-source-dir> <output-dir>')
    generate(Path(sys.argv[1]), Path(sys.argv[2]))
