"""Admission checks private operator authority independently from package trust."""
from __future__ import annotations

import copy
import hashlib
import hmac
import json
import os
from pathlib import Path

import pytest

from odk_service_runtime.admission import AdmissionError, GeneratedAdmission
from odk_service_runtime.manifest import canonical_json


def write_private(path: Path, value: object) -> None:
    content = value if isinstance(value, bytes) else canonical_json(value)
    path.write_bytes(content)
    path.chmod(0o600)


@pytest.fixture
def approved(tmp_path: Path) -> dict:
    root = tmp_path / "admission"
    root.mkdir(mode=0o700)
    for directory in ("approvals", "builds", "builders"):
        (root / directory).mkdir(mode=0o700)
    manifest = {
        "schemaVersion": 1, "id": "odk.fixture.worker", "name": "Fixture", "version": "1",
        "executionProfile": "generated-v1",
        "files": [{"path": "worker.py", "sha256": "a" * 64}],
        "runtime": {"kind": "docker", "image": "sha256:" + "b" * 64, "platform": "linux/arm64"},
        "health": {"kind": "exec", "argv": ["python", "/app/health.py"], "timeoutSeconds": 2},
    }
    revision = hashlib.sha256(canonical_json(manifest)).hexdigest()
    config = {"uid": 1000, "gid": 1000, "envFile": None, "mounts": []}
    statement = {
        "schemaVersion": 1, "serviceId": manifest["id"], "revision": revision,
        "executionProfile": "generated-v1", "image": manifest["runtime"]["image"],
        "platform": manifest["runtime"]["platform"],
        "sourceDigest": hashlib.sha256(canonical_json(manifest["files"])).hexdigest(),
        "builderId": "reviewed-builder", "issuedAt": 100, "expiresAt": 300,
    }
    key = os.urandom(32)
    write_private(root / "builders" / "reviewed-builder.key", key)
    build = {"statement": statement, "signature": hmac.new(key, canonical_json(statement), hashlib.sha256).hexdigest()}
    approval = {
        "schemaVersion": 1, "serviceId": manifest["id"], "revision": revision,
        "executionProfile": "generated-v1",
        "bindingDigest": hashlib.sha256(canonical_json(config)).hexdigest(),
        "capabilities": ["data.publish"], "expiresAt": 300, "revoked": False,
    }
    write_private(root / "builds" / f"{revision}.json", build)
    write_private(root / "approvals" / f"{revision}.json", approval)
    return {"root": root, "manifest": manifest, "revision": revision, "config": config,
            "statement": statement, "key": key, "build": build, "approval": approval}


def check(data: dict, *, now: float = 200) -> None:
    GeneratedAdmission(data["root"], now=lambda: now)(data["revision"], data["manifest"], data["config"])


def test_exact_reviewed_artifact_and_binding_are_admitted(approved: dict) -> None:
    assert check(approved) is None


@pytest.mark.parametrize("kind", ["approval", "build", "key"])
def test_missing_evidence_cannot_use_package_trust(approved: dict, kind: str) -> None:
    paths = {"approval": approved["root"] / "approvals" / f"{approved['revision']}.json",
             "build": approved["root"] / "builds" / f"{approved['revision']}.json",
             "key": approved["root"] / "builders" / "reviewed-builder.key"}
    paths[kind].unlink()
    with pytest.raises(AdmissionError, match="Generated service admission failed"):
        check(approved)


@pytest.mark.parametrize("field,value", [("image", "sha256:" + "c" * 64), ("platform", "linux/amd64"),
                                          ("sourceDigest", "c" * 64), ("serviceId", "odk.other"),
                                          ("revision", "d" * 64), ("executionProfile", "native")])
def test_signed_statement_must_match_exact_candidate(approved: dict, field: str, value: str) -> None:
    statement = copy.deepcopy(approved["statement"])
    statement[field] = value
    build = {"statement": statement,
             "signature": hmac.new(approved["key"], canonical_json(statement), hashlib.sha256).hexdigest()}
    write_private(approved["root"] / "builds" / f"{approved['revision']}.json", build)
    with pytest.raises(AdmissionError):
        check(approved)


def test_signature_tampering_does_not_expose_private_input(approved: dict) -> None:
    build = copy.deepcopy(approved["build"])
    build["statement"]["builderId"] = "secret-nas-name"
    write_private(approved["root"] / "builds" / f"{approved['revision']}.json", build)
    with pytest.raises(AdmissionError) as error:
        check(approved)
    assert str(error.value) == "Generated service admission failed"
    assert str(approved["root"]) not in str(error.value)


@pytest.mark.parametrize("change", ["revoked", "expired", "binding", "capability", "future", "key"])
def test_previous_success_never_caches_execution_authority(approved: dict, change: str) -> None:
    verifier = GeneratedAdmission(approved["root"], now=lambda: 200)
    verifier(approved["revision"], approved["manifest"], approved["config"])
    approval = copy.deepcopy(approved["approval"])
    if change == "revoked": approval["revoked"] = True
    if change == "expired": approval["expiresAt"] = 200
    if change == "binding": approval["bindingDigest"] = "e" * 64
    if change == "capability": approval["capabilities"] = ["opend.raw"]
    if change == "key": (approved["root"] / "builders" / "reviewed-builder.key").unlink()
    if change == "future":
        statement = copy.deepcopy(approved["statement"])
        statement["issuedAt"] = 201
        build = {"statement": statement,
                 "signature": hmac.new(approved["key"], canonical_json(statement), hashlib.sha256).hexdigest()}
        write_private(approved["root"] / "builds" / f"{approved['revision']}.json", build)
    write_private(approved["root"] / "approvals" / f"{approved['revision']}.json", approval)
    with pytest.raises(AdmissionError):
        verifier(approved["revision"], approved["manifest"], approved["config"])


@pytest.mark.parametrize("config", [{"envFile": "/private/secret"}, {"mounts": [{"source": "/private"}]},
                                     {"provider": "nas"}, {"uid": 0}, {"gid": True}])
def test_approval_cannot_expand_generated_host_authority(approved: dict, config: dict) -> None:
    approved["config"].update(config)
    approval = copy.deepcopy(approved["approval"])
    approval["bindingDigest"] = hashlib.sha256(canonical_json(approved["config"])).hexdigest()
    write_private(approved["root"] / "approvals" / f"{approved['revision']}.json", approval)
    with pytest.raises(AdmissionError):
        check(approved)


@pytest.mark.parametrize("unsafe", ["directory", "file", "symlink", "hardlink", "oversized", "boolean-expiry"])
def test_private_evidence_refuses_unsafe_storage(approved: dict, unsafe: str) -> None:
    path = approved["root"] / "approvals" / f"{approved['revision']}.json"
    if unsafe == "directory": path.parent.chmod(0o755)
    if unsafe == "file": path.chmod(0o644)
    if unsafe == "symlink":
        other = path.with_name("other.json")
        path.rename(other)
        path.symlink_to(other)
    if unsafe == "hardlink": os.link(path, path.with_name("other.json"))
    if unsafe == "oversized": write_private(path, b" " * 32769)
    if unsafe == "boolean-expiry":
        approval = copy.deepcopy(approved["approval"])
        approval["expiresAt"] = True
        write_private(path, approval)
    with pytest.raises(AdmissionError):
        check(approved)


def test_manifest_hash_is_checked_before_accepting_evidence(approved: dict) -> None:
    approved["manifest"]["health"]["argv"] = ["malicious"]
    with pytest.raises(AdmissionError):
        check(approved)


@pytest.mark.parametrize("change", ["signature", "expiry", "identity", "duplicate-field"])
def test_build_evidence_requires_current_authenticated_unambiguous_content(approved: dict, change: str) -> None:
    path = approved["root"] / "builds" / f"{approved['revision']}.json"
    build = copy.deepcopy(approved["build"])
    if change == "signature": build["signature"] = "0" * 64
    if change == "identity": build["statement"]["image"] = "sha256:" + "f" * 64
    if change == "expiry":
        build["statement"]["expiresAt"] = 200
        build["signature"] = hmac.new(approved["key"], canonical_json(build["statement"]), hashlib.sha256).hexdigest()
    write_private(path, build)
    if change == "duplicate-field":
        original = path.read_text()
        write_private(path, ('{"signature":"' + build["signature"] + '",' + original[1:]).encode())
    with pytest.raises(AdmissionError):
        check(approved)


def test_shared_root_is_refused_without_repair(approved: dict) -> None:
    approved["root"].chmod(0o755)
    with pytest.raises(AdmissionError):
        check(approved)
    assert approved["root"].stat().st_mode & 0o777 == 0o755
