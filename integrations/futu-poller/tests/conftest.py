"""Make the poller module importable without installing it as a package."""

import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from uuid import uuid4
import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


@pytest.fixture
def socket_dir():
    """Keep Unix sockets within the host limit even when pytest uses long test names."""
    with TemporaryDirectory(prefix="odk-", dir="/tmp" if os.name == "posix" else None) as directory:
        yield Path(directory).resolve()


@pytest.fixture
def worker_env(tmp_path):
    """Keep the system libraries available without inheriting operational settings."""
    env = {key: os.environ[key] for key in ("PATH", "SystemRoot") if key in os.environ}
    if os.name == "nt":
        env.update(dict.fromkeys(("TEMP", "TMP", "APPDATA", "LOCALAPPDATA"), str(tmp_path)))
    return {**env, "HOME": str(tmp_path), "USERPROFILE": str(tmp_path), "PYTHONUTF8": "1",
            "PYTHONNOUSERSITE": "1", "PYTHONDONTWRITEBYTECODE": "1",
            "ODK_CONFIG_DIR": str(tmp_path / "config"), "ODK_FUTU_CONTROL": ""}


@pytest.fixture
def control_env(socket_dir, channel_file):
    if os.name == "nt":
        from management_channel import WindowsManagementChannel
        endpoint = rf"\\.\pipe\odk-futu-test-{uuid4().hex}-futu-plugin-control"
        yield {"ODK_FUTU_CONTROL": endpoint,
               "ODK_CHANNEL_TOKEN_FILE": str(channel_file("fixture-token\n", "management.token"))}
        # A fresh first instance can bind only after the worker releases its pipe.
        channel = WindowsManagementChannel(endpoint, lambda _: {}, token="fixture-token")
        channel.start()
        channel.close()
    else:
        yield {"XDG_RUNTIME_DIR": str(socket_dir)}
        assert not (socket_dir / "odk-futu/control.sock").exists()


@pytest.fixture
def control_cli(tmp_path, control_env):
    """Keep native host resolution and isolate all control discovery endpoints."""
    shell = Path(__file__).resolve().parents[3] / "runtime/shell"
    args = ["node"]
    if os.name == "nt":
        prefix = control_env["ODK_FUTU_CONTROL"].removesuffix("futu-plugin-control")
        preload = tmp_path / "isolated-host.cjs"
        preload.write_text("""
const platform = require(%s);
const resolve = platform.resolveShellHost;
platform.resolveShellHost = options => {
  const host = resolve(options);
  if (host.platform !== 'win32') throw Error('native Windows host required');
  return {...host, localChannelTokenFile:process.env.ODK_CHANNEL_TOKEN_FILE,
    endpoint:name => %s + name};
};
""" % (json.dumps(str(shell / "src/platform")), json.dumps(prefix)))
        args.extend(["--require", str(preload)])
    return [*args, str(shell / "scripts/odk-plugin-cli.js")]


@pytest.fixture
def occupied_control(control_env, socket_dir):
    """Reserve a real endpoint. The tested worker must leave its owner intact."""
    if os.name == "nt":
        from management_channel import WindowsManagementChannel
        channel = WindowsManagementChannel(control_env["ODK_FUTU_CONTROL"], lambda _: {}, token="fixture-token")
        channel.start()
        try:
            yield control_env
            assert channel._states
        finally:
            channel.close()
    else:
        endpoint = socket_dir / "odk-futu" / "control.sock"
        endpoint.parent.mkdir(mode=0o700)
        endpoint.write_text("preserved")
        yield control_env
        assert endpoint.read_text() == "preserved"
        endpoint.unlink()


@pytest.fixture
def channel_file(tmp_path):
    """Give each temporary file the permissions the host checks."""
    def write(value, name="token"):
        path = tmp_path / name
        path.touch(mode=0o600, exist_ok=False)
        if os.name == "nt":
            script = """
$ErrorActionPreference = 'Stop'
$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
$acl = Get-Acl -LiteralPath $env:ODK_TEST_FILE
$acl.SetAccessRuleProtection($true, $false)
$acl.SetAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($user, 'FullControl', 'Allow'))
Set-Acl -LiteralPath $env:ODK_TEST_FILE -AclObject $acl
"""
            subprocess.run(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script],
                           env={**os.environ, "ODK_TEST_FILE": str(path)}, check=True, timeout=10)
        path.write_text(value, encoding="utf-8")
        return path
    return write


@pytest.fixture(autouse=True)
def isolated_shared_preferences(tmp_path, monkeypatch):
    """Every CLI fixture excludes the operator's real startup preferences."""
    monkeypatch.setenv("ODK_CONFIG_DIR", str(tmp_path / "shared-plugin-config"))
    monkeypatch.delenv("ODK_DISABLED_PLUGINS", raising=False)
    monkeypatch.delenv("ODK_FUTU_PLUGIN_CONFIG", raising=False)
