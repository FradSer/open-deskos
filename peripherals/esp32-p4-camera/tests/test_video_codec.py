"""Build the microphone adapter against the managed codec headers without a device."""
from pathlib import Path
import shutil
import subprocess

import pytest


ROOT = Path(__file__).resolve().parents[1]
CODEC = ROOT / 'managed_components/espressif__esp_codec_dev'


def test_es8311_uses_the_shared_bus_without_amplifier_or_output(tmp_path):
    if not CODEC.is_dir():
        pytest.skip('Install the P4 managed dependencies first')
    source = (ROOT / 'main/p4_usb_microphone.c').read_text()
    globals_ = source[source.index('static esp_codec_dev_handle_t'):source.index('static const p4_usb_port_t')]
    initialize = source[source.index('static esp_err_t init_codec('):source.index('esp_err_t p4_usb_microphone_init_with_transport(')]
    audio = [line for line in (ROOT / 'sdkconfig.defaults').read_text().splitlines()
             if line.startswith('CONFIG_APP_AUDIO_')]
    (tmp_path / 'sdkconfig.h').write_text(''.join('#define ' + line.replace('=', ' ', 1) + '\n' for line in audio))
    (tmp_path / 'esp_err.h').write_text('typedef int esp_err_t;\n#define ESP_OK 0\n#define ESP_FAIL -1\n')
    unit = tmp_path / 'codec.c'
    unit.write_text("""
#include <assert.h>
#include <stddef.h>
#include "sdkconfig.h"
#include "esp_codec_dev.h"
#include "esp_codec_dev_defaults.h"
#define ESP_RETURN_ON_ERROR(value, ...) do { if ((value) != ESP_OK) return ESP_FAIL; } while (0)
#define ESP_RETURN_ON_FALSE(value, ...) do { if (!(value)) return ESP_FAIL; } while (0)
typedef void *i2c_master_bus_handle_t;
typedef void *i2s_chan_handle_t;
""" + globals_ + """
static esp_err_t init_i2s(void) { s_i2s_rx=(void *)1; s_i2s_enabled=true; return ESP_OK; }
static esp_err_t run_microphone_self_test(void) { return ESP_OK; }
const audio_codec_data_if_t *audio_codec_new_i2s_data(audio_codec_i2s_cfg_t *cfg) {
    assert(cfg->rx_handle==s_i2s_rx && !cfg->tx_handle && cfg->port==CONFIG_APP_AUDIO_I2S_PORT);
    return (void *)2;
}
const audio_codec_ctrl_if_t *audio_codec_new_i2c_ctrl(audio_codec_i2c_cfg_t *cfg) {
    assert(cfg->bus_handle==(void *)3 && cfg->addr==ES8311_CODEC_DEFAULT_ADDR);
    return (void *)4;
}
const audio_codec_if_t *es8311_codec_new(es8311_codec_cfg_t *cfg) {
    assert(cfg->ctrl_if==(void *)4 && !cfg->gpio_if && cfg->pa_cfg.pa_pin==-1);
    assert(!cfg->sys_cfg.is_master && !cfg->sys_cfg.no_mclk && !cfg->adc_cfg.digital_mic);
    return (void *)5;
}
esp_codec_dev_handle_t esp_codec_dev_new(esp_codec_dev_cfg_t *cfg) {
    assert(cfg->dev_type==ESP_CODEC_DEV_TYPE_IN && cfg->data_if==(void *)2 && cfg->codec_if==(void *)5);
    return (void *)6;
}
int esp_codec_dev_open(esp_codec_dev_handle_t dev, esp_codec_dev_sample_info_t *fs) {
    assert(dev==(void *)6 && fs->channel==1 && fs->channel_mask==1);
    assert(fs->sample_rate==16000 && fs->bits_per_sample==16);
    return ESP_CODEC_DEV_OK;
}
int esp_codec_dev_set_in_gain(esp_codec_dev_handle_t dev, float db) {
    assert(dev==(void *)6 && db==CONFIG_APP_AUDIO_INPUT_GAIN_DB);
    return ESP_CODEC_DEV_OK;
}
""" + initialize + """
int main(void) {
    assert(init_codec(NULL)==ESP_FAIL);
    assert(init_codec((void *)3)==ESP_OK && s_i2s_enabled && s_microphone==(void *)6);
    return 0;
}
""")
    cc = shutil.which('cc')
    assert cc is not None, 'Host C compiler required'
    binary = tmp_path / 'codec'
    includes = (tmp_path, CODEC / 'interface', CODEC / 'include', CODEC / 'device/include')
    result = subprocess.run([cc, '-std=c11', '-Wall', '-Wextra', '-Werror', '-DCONFIG_CODEC_ES8311_SUPPORT=1',
                             '-DESP_CODEC_DEV_VERSION="host-test"', *(f'-I{p}' for p in includes),
                             str(unit), '-o', str(binary)], capture_output=True, text=True)
    assert result.returncode == 0, result.stderr
    subprocess.run([str(binary)], check=True)
