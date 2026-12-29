"""Make the poller module importable without installing it as a package."""

import os
import subprocess
import sys
import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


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
