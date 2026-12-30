"""Actual operational entry keeps an independent owner-thread management path."""
from contextlib import closing, contextmanager
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import time
import pytest

import poller
from plugin_control import dispatch_plugin_control


class SilentPublisher:
    def send(self, record):
        pass


@pytest.mark.parametrize("unavailable", [
    "occupied", pytest.param("public-directory", marks=pytest.mark.skipif(os.name != "posix", reason="POSIX mode bits")),
])
def test_failed_management_startup_preserves_independent_polling(socket_dir, unavailable, request):
    if unavailable == "occupied":
        env = request.getfixturevalue("occupied_control")
    else:
        directory = socket_dir / "odk-futu"
        directory.mkdir(mode=0o700)
        directory.chmod(0o755)
        env = {"XDG_RUNTIME_DIR": str(socket_dir)}
    records = []
    events = []
    class Publisher:
        def send(self, record):
            records.append(record)
        def close(self):
            events.append("close")
    def wait(seconds):
        assert seconds == 23
        report = runtime.diagnose()
        control = next(entry for entry in report["plugins"] if entry["manifest"]["id"] == "odk.futu.control")
        assert control["state"] == "failed"
        assert all(entry["state"] == "running" for entry in runtime.catalog() if entry["manifest"]["id"] != "odk.futu.control")
        raise KeyboardInterrupt
    runtime = poller.create_poller({**env, "FUTU_INTERVAL": "23"},
                                  publisher_factory=lambda context: Publisher(), wait=wait)
    runtime.run()
    assert records == [{"type": "auth-required", "secrets": ["futu-trade-password"]}]
    assert events == ["close"]
    if unavailable == "public-directory":
        assert directory.stat().st_mode & 0o777 == 0o755


def test_feature_error_is_not_hidden_by_unavailable_management(occupied_control):
    failure = RuntimeError("feature startup failure")
    def fail(context):
        raise failure
    runtime = poller.create_poller(occupied_control, publisher_factory=fail)
    with pytest.raises(RuntimeError) as caught:
        runtime.start()
    assert caught.value is failure
    runtime.close()


def test_loop_error_retains_manager_for_explicit_retry(control_env, monkeypatch):
    events = []
    Publisher = SilentPublisher
    class Loop:
        def __init__(self):
            events.append("create")
        def run(self):
            events.append("run")
            if events.count("run") == 1:
                raise RuntimeError("private loop error")
            raise KeyboardInterrupt
        def close(self):
            events.append("close")
    runtime = poller.create_poller(control_env, publisher_factory=lambda context: Publisher(),
                                  loop_factory=lambda context: Loop())
    runtime.start()
    control = runtime.host.get(poller.CONTROL_PORT)
    publisher = runtime.host.get(poller.PORTS["publisher"])
    def pump(seconds):
        assert next(entry for entry in runtime.catalog() if entry["manifest"]["id"] == "odk.futu.loop")["state"] == "failed"
        assert runtime.host.get(poller.CONTROL_PORT) is control
        assert runtime.host.get(poller.PORTS["publisher"]) is publisher
        assert events == ["create", "run", "close"]
        assert dispatch_plugin_control(runtime.host, {"command": "enable", "pluginId": "odk.futu.loop"})["ok"]
    monkeypatch.setattr(control, "poll", pump)
    runtime.run()
    assert events == ["create", "run", "close", "create", "run", "close"]


def test_unmanaged_loop_error_keeps_original_exit_and_cleanup():
    events = []
    Publisher = SilentPublisher
    class Loop:
        def run(self):
            raise RuntimeError("loop error")
        def close(self):
            events.append("close")
    runtime = poller.create_poller({"ODK_FUTU_CONTROL": ""}, publisher_factory=lambda context: Publisher(), loop_factory=lambda context: Loop())
    with pytest.raises(RuntimeError, match="loop error"):
        runtime.run()
    assert events == ["close"]


@pytest.mark.parametrize("reuse_instance", [False, True])
def test_retired_loop_error_cannot_fail_new_generation(control_env, monkeypatch, reuse_instance):
    events = []
    Publisher = SilentPublisher
    class Loop:
        def run(self):
            events.append("run")
            if events.count("run") == 1:
                for command in ("disable", "enable"):
                    assert dispatch_plugin_control(runtime.host, {"command": command, "pluginId": "odk.futu.loop"})["ok"]
                raise RuntimeError("retired generation error")
            assert next(entry for entry in runtime.catalog() if entry["manifest"]["id"] == "odk.futu.loop")["state"] == "running"
            raise KeyboardInterrupt
        def close(self):
            events.append("close")
    singleton = Loop()
    def create(context):
        events.append("create")
        return singleton if reuse_instance else Loop()
    runtime = poller.create_poller(control_env, publisher_factory=lambda context: Publisher(),
                                  loop_factory=create)
    runtime.start()
    def unexpected_poll(seconds):
        raise AssertionError("old error retired the replacement activation")
    monkeypatch.setattr(runtime.host.get(poller.CONTROL_PORT), "poll", unexpected_poll)
    runtime.run()
    assert events == ["create", "run", "close", "create", "run", "close"]


def test_wait_stops_when_reused_loop_gets_a_new_activation(control_env, monkeypatch):
    waits = []
    callbacks = []
    Publisher = SilentPublisher
    class Loop:
        def run(self):
            pass
    loop = Loop()
    def create(context):
        callbacks.append(context.capability("poll.wait"))
        return loop
    runtime = poller.create_poller(control_env, publisher_factory=lambda context: Publisher(),
                                  loop_factory=create, wait=lambda seconds: waits.append(seconds))
    runtime.start()
    control = runtime.host.get(poller.CONTROL_PORT)
    def poll(seconds):
        for command in ("disable", "enable"):
            assert dispatch_plugin_control(runtime.host, {"command": command, "pluginId": "odk.futu.loop"})["ok"]
    monkeypatch.setattr(control, "poll", poll)
    try:
        callbacks[0](23)
        assert waits == []
    finally:
        runtime.close()


@pytest.fixture
def managed_env(worker_env, control_env, socket_dir):
    worker_env.pop("ODK_FUTU_CONTROL")
    return {**worker_env, **control_env, "XDG_STATE_HOME": str(socket_dir),
            "ODK_CONFIG_DIR": str(socket_dir / "config"), "FUTU_TRADE_PWD": "",
            "ODK_FUTU_TARGETS_FILE": str(socket_dir / "absent.json")}


@contextmanager
def run_worker(env, args=(), stdout=subprocess.DEVNULL):
    entry = [poller.__file__]
    if os.name == "nt":
        # Windows send_signal(SIGINT) cannot target this child. Trigger its
        # installed SIGINT handler from inside the process on a stdin byte.
        entry = ["-c", """
import os, poller, signal, threading
def interrupt():
    if os.read(0, 1):
        signal.raise_signal(signal.SIGINT)
threading.Thread(target=interrupt, daemon=True).start()
poller.main()
"""]
    process = subprocess.Popen([sys.executable, *entry, *args], env=env, cwd=Path(poller.__file__).parent,
                               stdin=subprocess.PIPE, stdout=stdout, stderr=subprocess.PIPE)
    try:
        yield process
    finally:
        if process.poll() is None and os.name != "nt":
            process.send_signal(signal.SIGINT)
        try:
            _, stderr = process.communicate(input=b"x" if os.name == "nt" else None, timeout=5)
        except subprocess.TimeoutExpired:
            process.kill()
            process.communicate()
            raise
    assert process.returncode == 0, stderr.decode(errors="replace")


def test_actual_external_loop_fault_recovers_through_cli(socket_dir, managed_env, control_cli):
    directory = socket_dir / "replacement"
    directory.mkdir()
    manifest = next(entry["manifest"] for entry in poller.create_poller(managed_env).catalog() if entry["manifest"]["id"] == "odk.futu.loop")
    manifest.update({"entry": "entry.py", "version": "2.0.0"})
    (directory / "manifest.json").write_text(json.dumps(manifest))
    (directory / "entry.py").write_text('''
import json
from pathlib import Path
marker = Path(__file__).with_name("attempted")
class Loop:
    def run(self):
        if not marker.exists():
            marker.write_text("attempted")
            print(json.dumps({"fixture": "failed"}), flush=True)
            raise RuntimeError("private replacement execution error")
        print(json.dumps({"fixture": "resumed"}), flush=True)
    def close(self):
        print(json.dumps({"fixture": "released"}), flush=True)
def create(context):
    return Loop()
''')
    env = {**managed_env, "ODK_FUTU_SOCKET": str(socket_dir / "unbound.sock")}
    args = ["--plugin-directory", str(directory), "--trust-plugins"]
    for capability in manifest["permissions"]:
        args += ["--grant-plugin", "odk.futu.loop:" + capability]
    events = socket_dir / "events"
    def event():
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            line = stream.readline()
            if line:
                return json.loads(line)["fixture"]
            time.sleep(0.01)
        pytest.fail("missing replacement event")
    with events.open("wb") as out, events.open("rb") as stream, run_worker(env, args, out) as process:
        assert event() == "failed"
        assert event() == "released"
        assert process.poll() is None
        result = subprocess.run([*control_cli, "enable", "odk.futu.loop", "--runtime"],
                                env=env, text=True, capture_output=True, timeout=5)
        assert result.returncode == 0, result.stderr
        assert json.loads(result.stdout)["state"] == "running"
        assert event() == "resumed"
        assert process.poll() is None
        assert not (socket_dir / "config/plugins.json").exists()


def test_operational_cli_disables_and_recovers_polling_without_preferences(socket_dir, managed_env, control_cli):
    from test_transport import tcp_server, unix_server
    if os.name == "nt":
        server, port = tcp_server()
        endpoint = f"tcp://127.0.0.1:{port}"
    else:
        server = unix_server(socket_dir / "publication.sock")
        endpoint = str(socket_dir / "publication.sock")
    published = 0
    env = {**managed_env, "FUTU_INTERVAL": "60", "ODK_FUTU_SOCKET": endpoint}
    def publication():
        nonlocal published
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            records = [json.loads(item) for item in server.snapshot() if json.loads(item).get("type") == "auth-required"]
            if len(records) > published:
                record = records[published]
                published += 1
                return record
            time.sleep(0.01)
        pytest.fail("poller did not publish to configured desk")
    def command(action, name):
        return subprocess.run([*control_cli, action, "odk.futu." + name, "--runtime"],
                              env=env, text=True, capture_output=True, timeout=5)
    with closing(server), run_worker(env) as process:
        assert publication() == {"v": 1, "service": "futu-poller", "type": "auth-required", "secrets": ["futu-trade-password"]}
        if os.name == "nt":
            assert json.loads(server.snapshot()[0]) == {"v": 1, "token": "fixture-token"}
        else:
            assert (socket_dir / "odk-futu/control.sock").is_socket()
        for name in ("publisher", "loop", "gateway", "transport"):
            result = command("disable", name)
            assert result.returncode == 0, result.stderr
            assert json.loads(result.stdout)["state"] == "disabled"
            assert process.poll() is None
            result = command("enable", name)
            assert result.returncode == 0, result.stderr
            assert json.loads(result.stdout)["state"] == "running"
            assert publication()["type"] == "auth-required"
        result = command("disable", "control")
        assert result.returncode == 1
        assert "protected-plugin" in result.stderr
        assert not (socket_dir / "config/plugins.json").exists()


def test_failed_provider_startup_retains_started_management(control_env):
    events = []
    def fail(context):
        events.append("attempt")
        raise RuntimeError("private provider failure")
    runtime = poller.create_poller(control_env, publisher_factory=fail)
    try:
        runtime.start()
        assert runtime.host.get("odk:futu/control/v1") is not None
        assert next(item for item in runtime.catalog() if item["manifest"]["id"] == "odk.futu.publisher")["state"] == "failed"
        assert events == ["attempt"]
    finally:
        runtime.close()


def test_managed_loop_switches_generation_before_reusing_closed_publisher(control_env):
    publishers = []
    waits = []
    class Publisher:
        def __init__(self):
            self.closed = False
            self.records = []
            publishers.append(self)
        def send(self, record):
            assert not self.closed, "released publisher used by old loop"
            self.records.append(record)
        def close(self):
            assert not self.closed
            self.closed = True
    def wait(seconds):
        waits.append(seconds)
        if len(waits) == 1:
            for command in ("disable", "enable"):
                assert dispatch_plugin_control(runtime.host, {"command": command, "pluginId": "odk.futu.publisher"})["ok"]
        else:
            raise KeyboardInterrupt
    runtime = poller.create_poller({**control_env, "FUTU_INTERVAL": "23"},
                                  publisher_factory=lambda context: Publisher(), wait=wait)
    runtime.run()
    assert waits == [23, 23]
    assert len(publishers) == 2
    assert all(publisher.closed and len(publisher.records) == 1 for publisher in publishers)


def test_manager_reads_do_not_restart_publication_deadline(control_env, socket_dir, monkeypatch):
    now = [100.0]
    waits = []
    requests = []
    monkeypatch.setattr(poller.time, "monotonic", lambda: now[0])
    def wait(self, seconds):
        waits.append(seconds)
        now[0] += seconds
    monkeypatch.setattr(poller.LinkSet, "wait", wait)
    runtime = poller.create_poller({**control_env, "ODK_FUTU_TARGETS_FILE": str(socket_dir / "absent.json"),
                                    "ODK_FUTU_SOCKET": str(socket_dir / "unbound.sock")})
    runtime.start()
    control = runtime.host.get(poller.CONTROL_PORT)
    def poll(seconds=0):
        requests.append(dispatch_plugin_control(runtime.host, {"command": "inventory"}))
    monkeypatch.setattr(control, "poll", poll)
    try:
        runtime.host.get(poller.PORTS["loop"]).wait(1)
        assert abs(sum(waits) - 1) < 1e-9
        assert len(requests) > 1
        assert all(result["ok"] for result in requests)
    finally:
        runtime.close()


def test_failed_provider_can_recover_without_restarting_control(control_env):
    failing = [True]
    class Publisher:
        def send(self, record):
            pass
    def create(context):
        if failing[0]:
            raise RuntimeError("private startup failure")
        return Publisher()
    runtime = poller.create_poller(control_env, publisher_factory=create)
    runtime.start()
    control = runtime.host.get(poller.CONTROL_PORT)
    try:
        failing[0] = False
        assert dispatch_plugin_control(runtime.host, {"command": "enable", "pluginId": "odk.futu.publisher"})["state"] == "running"
        assert runtime.host.get(poller.CONTROL_PORT) is control
        assert all(entry["state"] == "running" for entry in runtime.catalog())
    finally:
        runtime.close()
