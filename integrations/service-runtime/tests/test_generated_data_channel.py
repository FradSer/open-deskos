"""Opt-in native Linux Docker communication, using no provider or personal data."""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import time
import uuid

import pytest

from odk_service_runtime.admission import GeneratedAdmission
from odk_service_runtime.builder import build_generated
from odk_service_runtime.docker_backend import DockerBackend
from odk_service_runtime.manager import ServiceRuntime
from odk_service_runtime.manifest import canonical_json, read_package


_IMAGES = ("ODK_GENERATED_DATA_TEST_PYTHON_IMAGE", "ODK_GENERATED_DATA_TEST_NODE_IMAGE")
_LABEL = "io.opendeskos.generated-data-test"
_WORKER = b'''import json, pathlib, socket, time

grant = json.loads(pathlib.Path('/run/odk-service/grant.json').read_text())

def connect(token):
    client = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    client.settimeout(5)
    client.connect(grant['endpoint'])
    stream = client.makefile('rwb', buffering=0)
    stream.write((json.dumps({'v': 1, 'token': token}) + '\\n').encode())
    return client, stream

wrong_token = ('1' if grant['token'][0] == '0' else '0') + grant['token'][1:]
wrong, wrong_stream = connect(wrong_token)
wrong_rejected = wrong_stream.readline() == b''
wrong_stream.close()
wrong.close()

client, stream = connect(grant['token'])
assert json.loads(stream.readline())['ok'] is True

def request(value):
    stream.write((json.dumps({'v': 1, **value}) + '\\n').encode())
    return json.loads(stream.readline())

upstream = request({'id': 'query', 'operation': 'read', 'readingId': 'approved-synthetic-upstream'})
assert upstream['ok'] is True
private = request({'id': 'private', 'operation': 'read', 'readingId': 'unapproved-private-source'})
raw = request({'id': 'raw', 'operation': 'connect', 'url': 'tcp://unapproved.invalid:11111'})
value = {'count': upstream['reading']['value']['count'] + 5,
         'wrongTokenRejected': wrong_rejected, 'privateReadRejected': private['ok'] is False,
         'rawOperationRejected': raw['ok'] is False}
answer = request({'id': 'publish', 'operation': 'publish', 'publication': {
    'readingId': grant['serviceId'] + '.summary', 'state': 'live', 'value': value,
    'measuredAt': int(time.time() * 1000)}})
assert answer['ok'] is True
while True:
    time.sleep(1)
'''

_ADAPTER = r'''const fs = require('node:fs/promises')
const { createServiceData } = require('/odk-source/service-data')
const { createServiceQueryBroker } = require('/odk-source/service-query-broker')
const { createOdkDataRegistry } = require('/odk-source/odk-data-registry')
const { createOdkDataControl } = require('/odk-source/odk-data-control')
const { listenServiceDataChannel } = require('/odk-source/service-data-channel')
;(async () => {
  const input = JSON.parse(await fs.readFile('/fixture/input.json', 'utf8'))
  const directory = '/run/odk-service', status = directory + '/status.json'
  const registry = createOdkDataRegistry(), source = createServiceData()
  registry.register({ id: 'approved-synthetic-upstream', label: 'Synthetic upstream', kind: 'service',
    read: () => ({ state: 'live', value: { count: 2 } }) })
  const broker = createServiceQueryBroker({ registry })
  const channel = await listenServiceDataChannel({ directory, ...input, source, queryBroker: broker,
    queryReadings: ['approved-synthetic-upstream'], authorize: async () => true })
  source.readings().forEach(entry => registry.register(entry))
  const control = createOdkDataControl(registry)
  let reporting = false, hadLive = false, closed = false
  const report = async () => {
    if (reporting || closed) return
    reporting = true
    try {
      const direct = await registry.read(input.serviceId + '.summary')
      const consumed = await control.dispatch({ command: 'read', readingId: input.serviceId + '.summary' })
      hadLive ||= direct.reading.state === 'live'
      const result = { ready: true, state: direct.reading.state, value: direct.reading.value,
        provenance: direct.reading.provenance, sameRegistry: JSON.stringify(direct) === JSON.stringify(consumed), hadLive }
      await fs.writeFile(status + '.tmp', JSON.stringify(result), { mode: 0o600 })
      await fs.rename(status + '.tmp', status)
    } finally { reporting = false }
  }
  await report()
  const timer = setInterval(() => { void report().catch(() => { process.exitCode = 1 }) }, 50)
  process.on('SIGTERM', () => {
    closed = true; clearInterval(timer)
    void channel.close().then(() => { broker.close(); source.close(); process.exit(0) }, () => process.exit(1))
  })
})().catch(() => { console.error('Synthetic adapter failed'); process.exit(1) })
'''


def _docker(*args: str, check: bool = True, timeout: int = 30) -> subprocess.CompletedProcess[str]:
    return subprocess.run(["docker", *args], capture_output=True, text=True, check=check, timeout=timeout)


def _private(path: Path, value: object) -> None:
    path.write_bytes(value if isinstance(value, bytes) else canonical_json(value))
    path.chmod(0o600)


def _image(variable: str) -> dict:
    image = os.environ[variable]
    assert re.fullmatch(r"sha256:[a-f0-9]{64}", image), "Select an exact cached content ID; tags and pulls are not accepted"
    metadata = json.loads(_docker("image", "inspect", image).stdout)[0]
    assert metadata["Id"] == image and metadata["Os"] == "linux"
    return metadata


def _status(directory: Path, predicate, timeout: int = 20) -> dict:
    deadline = time.monotonic() + timeout
    latest = {}
    while time.monotonic() < deadline:
        try:
            latest = json.loads((directory / "status.json").read_text())
            if predicate(latest): return latest
        except (FileNotFoundError, json.JSONDecodeError):
            pass
        time.sleep(0.05)
    raise AssertionError(f"Synthetic registry status did not reach its expected state: {latest}")


@pytest.mark.skipif(not all(os.environ.get(name) for name in _IMAGES),
                    reason="Set exact cached Python and Node images to run the offline generated Docker data check")
def test_real_generated_python_worker_uses_private_linux_channel_and_shared_registry(tmp_path: Path) -> None:
    if os.getuid() == 0:
        pytest.skip("This fixture requires a non-root operator UID for generated IPC ownership")
    python, node = _image(_IMAGES[0]), _image(_IMAGES[1])
    assert python["Architecture"] == node["Architecture"]
    platform = "linux/" + python["Architecture"]
    root = tmp_path.resolve()
    root.chmod(0o700)
    source, private, control, manager_root, ipc_root = [root / name for name in ("source", "private", "control", "manager", "ipc")]
    for directory in (source, private, control, manager_root, ipc_root): directory.mkdir(mode=0o700)
    for name in ("approvals", "builds", "builders"): (private / name).mkdir(mode=0o700)
    identity = uuid.uuid4().hex
    service_id = "odk.generated.e2e." + identity[:12]
    _private(source / "worker.py", _WORKER)
    _private(source / "source.json", {"schemaVersion": 1, "template": "python-stdlib-v1", "id": service_id,
        "name": "Synthetic Docker data", "version": "1", "entry": "worker.py",
        "files": [{"path": "worker.py", "sha256": hashlib.sha256(_WORKER).hexdigest()}]})
    _private(private / "builders" / "fixture-builder.key", os.urandom(32))
    builder_config = private / "builder.json"
    _private(builder_config, {"schemaVersion": 1, "builderId": "fixture-builder", "baseImage": python["Id"], "platform": platform,
        "keyFile": str(private / "builders" / "fixture-builder.key"), "evidenceDirectory": str(private / "builds"), "validForSeconds": 900})
    # Freeze the six current runtime modules before starting either Linux container.
    modules = control / "src"
    modules.mkdir(mode=0o700)
    repository = Path(__file__).resolve().parents[3]
    for name in ("service-data.js", "service-query-broker.js", "service-data-channel.js", "odk-data-registry.js", "odk-data-control.js", "local-channel.js"):
        shutil.copyfile(repository / "runtime" / "shell" / "src" / name, modules / name)
    _private(control / "adapter.cjs", _ADAPTER.encode())
    adapter_name = "odk-data-fixture-" + identity
    report = runtime = directory = None
    adapter_reserved = False
    bindings = {"uid": os.getuid(), "gid": os.getgid(), "envFile": None, "mounts": []}

    def ipc(handle: dict) -> Path:
        nonlocal directory, adapter_reserved
        directory = ipc_root / handle["containerId"]
        directory.mkdir(mode=0o700)
        _private(control / "input.json", {"serviceId": service_id, "revision": handle["revision"], "generation": handle["containerId"],
            "readings": [{"id": service_id + ".summary", "label": "Synthetic count", "schema": {"type": "object", "properties": {
                "count": {"type": "number"}, "wrongTokenRejected": {"type": "boolean"},
                "privateReadRejected": {"type": "boolean"}, "rawOperationRejected": {"type": "boolean"}}},
                "home": {"mode": "optional", "priority": 0, "icon": "status", "fields": ["count"]}}]})
        adapter_reserved = True
        result = _docker("run", "--detach", "--pull=never", "--name", adapter_name, "--label", _LABEL + "=" + identity,
            "--network=none", "--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges",
            "--user", f"{os.getuid()}:{os.getgid()}", "--memory=128m", "--cpus=0.5", "--pids-limit=64", "--init",
            "--tmpfs", "/tmp:rw,noexec,nosuid,nodev,size=16m", "--restart=no",
            "--mount", f"type=bind,src={control},dst=/fixture,readonly",
            "--mount", f"type=bind,src={modules},dst=/odk-source,readonly",
            "--mount", f"type=bind,src={directory},dst=/run/odk-service",
            "--entrypoint=/usr/local/bin/node", node["Id"], "/fixture/adapter.cjs")
        assert re.fullmatch(r"[a-f0-9]{64}\n?", result.stdout)
        _status(directory, lambda value: value.get("ready") is True)
        return directory

    try:
        report = build_generated(source, root / "package", builder_config)
        manifest, _, revision = read_package(root / "package")
        _private(private / "approvals" / f"{revision}.json", {"schemaVersion": 1, "serviceId": service_id,
            "revision": revision, "executionProfile": "generated-v1", "bindingDigest": hashlib.sha256(canonical_json(bindings)).hexdigest(),
            "capabilities": ["data.publish"], "expiresAt": int(time.time()) + 900, "revoked": False})
        backend = DockerBackend(root_directory=manager_root, generated_ipc=ipc)
        runtime = ServiceRuntime(manager_root, docker_backend=backend, generated_admission=GeneratedAdmission(private))
        runtime.install(root / "package", bindings, trusted=True, expected_revision=revision)
        running = runtime.enable(service_id)
        assert running["state"] == "running"
        live = _status(directory, lambda value: value.get("state") == "live")
        assert live["sameRegistry"] is True
        assert live["provenance"] == {"serviceId": service_id, "revision": revision, "generation": running["handle"]["generatedIpc"].split("/")[-1]}
        assert live["value"] == {"count": 7, "wrongTokenRejected": True, "privateReadRejected": True, "rawOperationRejected": True}
        container = json.loads(_docker("container", "inspect", running["handle"]["containerId"]).stdout)[0]
        assert container["HostConfig"]["NetworkMode"] == "none" and container["HostConfig"]["ReadonlyRootfs"] is True
        assert container["Config"]["User"] == f"{os.getuid()}:{os.getgid()}"
        runtime.disable(service_id)
        stopped = _status(directory, lambda value: value.get("hadLive") is True and value.get("state") == "unavailable")
        assert stopped["value"] is None and stopped["sameRegistry"] is True
        assert backend.status(running["handle"])["state"] == "absent"
    finally:
        cleanup_errors = []
        if runtime is not None:
            try: runtime.disable(service_id)
            except Exception as error: cleanup_errors.append(error)
        if adapter_reserved:
            try:
                inspected = _docker("container", "inspect", adapter_name, check=False)
                if inspected.returncode == 0:
                    metadata = json.loads(inspected.stdout)[0]
                    assert metadata["Config"]["Labels"].get(_LABEL) == identity
                    _docker("rm", "--force", adapter_name)
                else:
                    assert inspected.stderr.strip() in {
                        f"Error: No such container: {adapter_name}",
                        f"Error response from daemon: No such container: {adapter_name}",
                    }
            except Exception as error: cleanup_errors.append(error)
        if report is not None:
            try: _docker("image", "rm", report["image"])
            except Exception as error: cleanup_errors.append(error)
        if cleanup_errors:
            raise AssertionError(f"Synthetic Docker cleanup is unconfirmed for {len(cleanup_errors)} resources") from cleanup_errors[0]
