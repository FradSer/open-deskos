"""Exercise the generated TinyUSB lifecycle and video drivers on the host."""
from pathlib import Path
import importlib.util
import shutil
import subprocess
import pytest

ROOT=Path(__file__).resolve().parents[3]
SCRIPT=ROOT/'tools/extend_tinyusb_lifecycle.py'
MANAGED=ROOT/'peripherals/esp32-p4-camera/managed_components'
WRAPPER=MANAGED/'espressif__esp_tinyusb'
CORE=MANAGED/'espressif__tinyusb/src/device'


def module():
    spec=importlib.util.spec_from_file_location('extend_tinyusb_lifecycle',SCRIPT)
    extension=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(extension)
    return extension


def generated(tmp_path):
    if not WRAPPER.is_dir() or not CORE.is_dir(): pytest.skip('Install the P4 managed dependencies first')
    extension=module()
    core_dirs = {'usbd.c': CORE, 'video_device.c': CORE.parent / 'class/video'}
    sources = [core_dirs.get(name, WRAPPER) / name for name in extension.REVIEWED]
    original = [source.read_bytes() for source in sources]
    extension.generate(WRAPPER,CORE,tmp_path)
    assert original == [source.read_bytes() for source in sources]
    return extension,(tmp_path/'odk_tinyusb_task.c').read_text()


def function(source,name):
    # Reviewed SDK functions close at column zero. Conditional branches can
    # contain alternative opening braces, so raw brace counting is insufficient.
    marker=source.index('esp_err_t '+name+'(') if name.startswith('tinyusb_driver_') else source.index(name+'(')
    start=source.rfind('\n',0,marker)+1
    end=source.index('\n}',start)+2
    return source[start:end]


def compile_run(tmp_path,fixture):
    compiler=shutil.which('cc'); assert compiler is not None,'Host C compiler required'
    source=tmp_path/'fixture.c'; source.write_text(fixture)
    binary=tmp_path/'fixture'
    built=subprocess.run([compiler,'-std=c11','-Wall','-Wextra','-Werror','-Wno-unused-parameter',str(source),'-o',str(binary)],capture_output=True,text=True)
    assert built.returncode==0,built.stderr
    result=subprocess.run([str(binary)],capture_output=True,text=True)
    assert result.returncode==0,result.stderr


def test_unknown_revision_fails_before_writing_sources(tmp_path):
    extension=module(); source=tmp_path/'source'; source.mkdir()
    for name in extension.REVIEWED: (source/name).write_text('unreviewed')
    output=tmp_path/'output'
    with pytest.raises(ValueError,match='reviewed'): extension.generate(source,source,output)
    assert not output.exists()


def task_fixture(extension, source):
    context_start=source.index('typedef struct {'); context_end=source.index('} tinyusb_task_ctx_t;',context_start)+len('} tinyusb_task_ctx_t;')
    state='\n'.join(line for line in extension.STATE.splitlines() if not line.startswith('#include'))
    fixture=Path(__file__).with_name('tinyusb_lifecycle_test.c').read_text()
    fixture=fixture.replace('/* GENERATED_CONTEXT */',source[context_start:context_end]).replace('/* GENERATED_STATE */',state)
    fixture=fixture.replace('/* GENERATED_FUNCTIONS */','\n'.join(function(source,name) for name in ('tinyusb_device_task','tinyusb_task_start','tinyusb_task_stop')))
    return fixture


def test_generated_task_lifecycle_waits_and_retries(tmp_path):
    extension,source=generated(tmp_path)
    compile_run(tmp_path,task_fixture(extension,source))
    core=(tmp_path/'odk_usbd.c').read_text()
    assert 'while (!p4_tinyusb_stopping()) {' in function(core,'tud_task_ext')
    assert 'vTaskDelete(task_ctx->handle)' not in source


def test_generated_driver_retains_phy_until_cleanup_succeeds(tmp_path):
    extension,source=generated(tmp_path)
    (tmp_path/'task_fixture.c').write_text(task_fixture(extension,source))
    driver=(tmp_path/'odk_tinyusb.c').read_text()
    context_start=driver.index('typedef struct {')
    context_end=driver.index('} tinyusb_ctx_t;',context_start)+len('} tinyusb_ctx_t;')
    fixture=Path(__file__).with_name('tinyusb_driver_test.c').read_text()
    fixture=fixture.replace('/* GENERATED_DRIVER_CONTEXT */',driver[context_start:context_end])
    fixture=fixture.replace('/* GENERATED_DRIVER_FUNCTIONS */','\n'.join(function(driver,name) for name in ('tinyusb_driver_install','tinyusb_driver_uninstall')))
    compile_run(tmp_path,fixture)


def test_video_payload_fits_the_selected_endpoint(tmp_path):
    generated(tmp_path)
    main = MANAGED.parent / 'main'
    sdk = CORE.parent
    config = (main / 'tusb_config.h').read_text().splitlines()
    (tmp_path / 'tusb_config.h').write_text(
        '#define CFG_TUSB_MCU OPT_MCU_ESP32P4\n#define CFG_TUSB_OS OPT_OS_NONE\n'
        + '\n'.join(line for line in config if line.startswith('#define CFG_')) + '\n')
    # Use the firmware's two USB configurations. Stop at the next function's IAD.
    headers = (main / 'p4_uvc_stream.h').read_text() + (main / 'p4_plugin_ports.h').read_text()
    constants = [line for line in headers.splitlines() if line.startswith(
        ('#define P4_UVC_', '#define P4_USB_VIDEO_STREAM_INTERFACE'))]
    descriptors = (main / 'usb_descriptors.c').read_text()
    video = descriptors[descriptors.index('#define USB_VID'):descriptors.index('static const uint8_t s_audio_part')]
    video += 'static const uint8_t s_audio_part[] = {8, TUSB_DESC_INTERFACE_ASSOCIATION, 2, 2, 1, 0, 0, 0};\n'
    video += descriptors[descriptors.index('#define P4_CONFIG_BUFSIZE'):descriptors.index('const tinyusb_desc_config_t *')]
    (tmp_path / 'video_descriptors.h').write_text('\n'.join(constants) + '\n' + video)
    fixture = Path(__file__).with_name('video_payload_test.c')
    binary = tmp_path / 'video_payload'
    driver = tmp_path / 'odk_video_device.c'
    subprocess.run(['cc', '-std=c11', '-I', tmp_path, '-I', sdk,
                    fixture, driver, '-o', binary], check=True)
    subprocess.run([binary], check=True)
