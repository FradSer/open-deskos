"""Exercise the reviewed driver's cancellation and ownership rules on a host."""
import importlib.util
from pathlib import Path
import shutil
import subprocess

import pytest

ROOT = Path(__file__).resolve().parents[3]
SCRIPT = ROOT / 'tools/extend_video_lifecycle.py'
SOURCE = ROOT / 'peripherals/esp32-p4-camera/managed_components/espressif__esp_video/src'
MAIN = ROOT / 'peripherals/esp32-p4-camera/main'


def module():
    spec = importlib.util.spec_from_file_location('extend_video_lifecycle', SCRIPT)
    result = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(result)
    return result


def generated(tmp_path):
    if not SOURCE.is_dir():
        pytest.skip('Install the P4 managed dependencies first')
    extension = module()
    original = {name: (SOURCE / name).read_bytes() for name in extension.REVIEWED}
    extension.generate(SOURCE, tmp_path)
    assert original == {name: (SOURCE / name).read_bytes() for name in extension.REVIEWED}
    return (tmp_path / 'odk_esp_video.c').read_text()


def test_camera_defaults_use_supported_hardware_options():
    options = (MAIN.parent / 'sdkconfig.defaults').read_text().splitlines()
    assert {
        'CONFIG_CAMERA_SC2336=y',
        'CONFIG_CAMERA_SC2336_AUTO_DETECT_MIPI_INTERFACE_SENSOR=y',
        'CONFIG_CAMERA_SC2336_MIPI_RAW8_1280X720_30FPS=y',
        'CONFIG_CAMERA_SC2336_MIPI_DEFAULT_FMT_RAW8_1280X720_30FPS=y',
        'CONFIG_ESP_VIDEO_ENABLE_HW_JPEG_ENC_VIDEO_DEVICE=y',
        'CONFIG_USB_DEVICE_UAC_AS_PART=y',
    } <= set(options)
    assert 'CONFIG_CAMERA_SC2336_AUTO_DETECT=y' not in options
    assert 'CONFIG_CAMERA_SC2336_MIPI_RAW8_1280x720_30FPS=y' not in options
    assert 'CONFIG_ESP_VIDEO_ENABLE_HW_JPEG_VIDEO_DEVICE=y' not in options
    assert 'CONFIG_TINYUSB=y' not in options


def test_unreviewed_video_source_fails_before_any_output(tmp_path):
    extension = module()
    source = tmp_path / 'source'
    source.mkdir()
    for name in extension.REVIEWED:
        (source / name).write_text('unreviewed')
    output = tmp_path / 'output'
    with pytest.raises(ValueError, match='reviewed'):
        extension.generate(source, output)
    assert not output.exists()


def run_fixture(tmp_path, fixture, *flags):
    compiler = shutil.which('cc')
    assert compiler is not None, 'Host C compiler required'
    unit = tmp_path / 'video.c'
    binary = tmp_path / 'video'
    unit.write_text(fixture)
    result = subprocess.run([
        compiler, '-std=c11', '-Wall', '-Wextra', '-Werror', '-Wno-unused-parameter',
        *flags, str(unit), '-o', str(binary),
    ], capture_output=True, text=True)
    assert result.returncode == 0, result.stderr
    return subprocess.run([str(binary)], capture_output=True, text=True)


def run_receive_fixture(tmp_path, source):
    start = source.index('esp_err_t esp_video_recv_element(')
    opening = source.index('{', start)
    depth = 0
    for end in range(opening, len(source)):
        if source[end] == '{':
            depth += 1
        elif source[end] == '}':
            depth -= 1
            if depth == 0:
                break
    helper = (MAIN / 'p4_video_lifecycle.c').read_text()
    helper = '\n'.join(line for line in helper.splitlines() if not line.startswith('#include'))
    fixture = Path(__file__).with_name('video_cancel_test.c').read_text()
    fixture = fixture.replace('/* GENERATED_HELPER */', helper)
    fixture = fixture.replace('/* GENERATED_RECEIVE */', source[start:end + 1])
    return run_fixture(tmp_path, fixture)


def test_actual_receive_preserves_waits_and_cancels_stopped_plugins(tmp_path):
    source = generated(tmp_path)
    result = run_receive_fixture(tmp_path, source)
    assert result.returncode == 0, result.stderr
    ioctl = (tmp_path / 'odk_esp_video_ioctl.c').read_text()
    assert 'case VIDIOC_P4_RECEIVER_FLAG:' in ioctl
    assert 'p4_video_bind_receiver(video, *(atomic_bool **)arg_ptr)' in ioctl


def test_original_driver_reproduces_uncancellable_wait(tmp_path):
    if not SOURCE.is_dir():
        pytest.skip('Install the P4 managed dependencies first')
    original = (SOURCE / 'esp_video.c').read_text()
    result = run_receive_fixture(tmp_path, original)
    assert result.returncode != 0
    assert 'ticks!=portMAX_DELAY' in result.stderr


@pytest.mark.parametrize('changed', ['esp_video_ioctl.c', 'esp_video_init.c'])
def test_late_source_mismatch_preserves_existing_outputs(tmp_path, changed):
    if not SOURCE.is_dir():
        pytest.skip('Install the P4 managed dependencies first')
    extension = module()
    source = tmp_path / 'source'
    source.mkdir()
    output = tmp_path / 'output'
    output.mkdir()
    for name in extension.REVIEWED:
        shutil.copyfile(SOURCE / name, source / name)
        (output / ('odk_' + name)).write_text('previous build')
    (source / changed).write_text('unreviewed change')
    with pytest.raises(ValueError, match=changed):
        extension.generate(source, output)
    assert all(path.read_text() == 'previous build' for path in output.iterdir())


@pytest.mark.parametrize('pipeline', [0, 1])
def test_generated_video_teardown_retries_partial_resources(tmp_path, pipeline):
    generated(tmp_path)
    source = (tmp_path / 'odk_esp_video_init.c').read_text()
    # Compile the complete generated init and deinit paths against host device doubles.
    fixture = Path(__file__).with_name('video_deinit_test.c').read_text()
    init = '\n'.join(line for line in source.splitlines() if not line.startswith('#include'))
    fixture = fixture.replace('/* GENERATED_INIT */', init)
    result = run_fixture(tmp_path, fixture, f'-DCONFIG_ESP_VIDEO_ENABLE_ISP_PIPELINE_CONTROLLER={pipeline}')
    assert result.returncode == 0, result.stderr
