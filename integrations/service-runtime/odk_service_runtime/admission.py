"""Private build attestations and exact operator grants for generated Services.

Trusted builder keys and approval files are host authority, never package inputs.
A valid assertion binds source and artifact identity; it does not prove code safety.
"""
from __future__ import annotations

import hashlib
import hmac
import json
import math
import os
from pathlib import Path
import re
import stat
import time
from typing import Any, Callable

from .manifest import ID, REVISION, canonical_json


PROFILE = "generated-v1"
APPROVAL_FIELDS = {"schemaVersion", "serviceId", "revision", "executionProfile", "bindingDigest",
                   "capabilities", "expiresAt", "revoked"}
STATEMENT_FIELDS = {"schemaVersion", "serviceId", "revision", "executionProfile", "image", "platform",
                    "sourceDigest", "builderId", "issuedAt", "expiresAt"}


class AdmissionError(RuntimeError):
    """Report admission failure without disclosing evidence or private paths."""


def _directory(path: Path) -> None:
    if not path.is_absolute() or path.resolve() != path:
        raise ValueError("Unsafe admission directory")
    info = path.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise ValueError("Unsafe admission directory")


def _private_bytes(path: Path, limit: int) -> bytes:
    # Reuse the manager's bounded descriptor checks without a module import cycle.
    from .manager import private_bytes
    _directory(path.parent)
    return private_bytes(path, limit)


def _pairs(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("Duplicate evidence field")
        result[key] = value
    return result


def _json(path: Path) -> Any:
    return json.loads(_private_bytes(path, 32768), object_pairs_hook=_pairs,
                      parse_constant=_invalid_number)


def _invalid_number(_value: str) -> None:
    raise ValueError("Invalid evidence number")


def _record(value: Any, fields: set[str]) -> bool:
    return isinstance(value, dict) and set(value) == fields and type(value.get("schemaVersion")) is int and value["schemaVersion"] == 1


def _timestamp(value: Any) -> bool:
    return type(value) is int and 0 <= value <= 9007199254740991


class GeneratedAdmission:
    """Read private trust evidence anew before preparation and every activation.

    The root contains approvals/<revision>.json, builds/<revision>.json, and
    builders/<builderId>.key. Each directory is owner-only; each file is mode 0600.
    Build statements use a trusted local builder's 32-byte HMAC key. Approval is
    separate operator authority and binds the normalized private configuration.
    """

    def __init__(self, root: Path, *, now: Callable[[], float] = time.time) -> None:
        self.root = Path(root)
        self.now = now

    def __call__(self, revision: str, manifest: dict[str, Any], config: dict[str, Any]) -> None:
        """Admit an exact generated Docker candidate or raise a sanitized error."""
        try:
            self._check(revision, manifest, config)
        except Exception:
            raise AdmissionError("Generated service admission failed") from None

    def _check(self, revision: str, manifest: dict[str, Any], config: dict[str, Any]) -> None:
        if not isinstance(revision, str) or not REVISION.fullmatch(revision):
            raise ValueError("Invalid revision")
        if not isinstance(manifest, dict) or manifest.get("executionProfile") != PROFILE:
            raise ValueError("Invalid execution profile")
        if hashlib.sha256(canonical_json(manifest)).hexdigest() != revision:
            raise ValueError("Changed manifest")
        service_id = manifest.get("id")
        runtime = manifest.get("runtime")
        if not isinstance(service_id, str) or not ID.fullmatch(service_id) or len(service_id) > 64:
            raise ValueError("Invalid service identity")
        if not isinstance(runtime, dict) or runtime.get("kind") != "docker":
            raise ValueError("Invalid generated runtime")
        if not re.fullmatch(r"(?:sha256:[a-f0-9]{64}|[A-Za-z0-9][A-Za-z0-9._:/-]*@sha256:[a-f0-9]{64})", runtime.get("image", "")):
            raise ValueError("Invalid immutable image")
        if runtime.get("platform") not in {"linux/arm64", "linux/amd64"}:
            raise ValueError("Invalid artifact platform")
        if not isinstance(config, dict) or set(config) != {"uid", "gid", "envFile", "mounts"}:
            raise ValueError("Invalid execution binding")
        if config["envFile"] is not None or config["mounts"] != []:
            raise ValueError("Generated execution cannot acquire host files or secrets")
        if any(type(config[key]) is not int or not 1 <= config[key] <= 2147483647 for key in ("uid", "gid")):
            raise ValueError("Invalid execution identity")
        now = self.now()
        if isinstance(now, bool) or not isinstance(now, (int, float)) or not math.isfinite(now) or now < 0:
            raise ValueError("Invalid admission clock")

        _directory(self.root)
        approval = _json(self.root / "approvals" / f"{revision}.json")
        expected_approval = {"serviceId": service_id, "revision": revision, "executionProfile": PROFILE,
                             "bindingDigest": hashlib.sha256(canonical_json(config)).hexdigest()}
        if not _record(approval, APPROVAL_FIELDS) or any(approval.get(key) != value for key, value in expected_approval.items()):
            raise ValueError("Execution approval does not match")
        if approval["revoked"] is not False or approval["capabilities"] != ["data.publish"]:
            raise ValueError("Execution authority is unavailable")
        if not _timestamp(approval["expiresAt"]) or now >= approval["expiresAt"]:
            raise ValueError("Execution approval expired")

        evidence = _json(self.root / "builds" / f"{revision}.json")
        if not isinstance(evidence, dict) or set(evidence) != {"statement", "signature"}:
            raise ValueError("Invalid build evidence")
        statement, signature = evidence["statement"], evidence["signature"]
        if not _record(statement, STATEMENT_FIELDS) or not isinstance(signature, str) or not REVISION.fullmatch(signature):
            raise ValueError("Invalid build evidence")
        builder_id = statement["builderId"]
        if not isinstance(builder_id, str) or not re.fullmatch(r"[a-z][a-z0-9-]{0,63}", builder_id):
            raise ValueError("Invalid trusted builder identity")
        key = _private_bytes(self.root / "builders" / f"{builder_id}.key", 32)
        if len(key) != 32 or not hmac.compare_digest(signature, hmac.new(key, canonical_json(statement), hashlib.sha256).hexdigest()):
            raise ValueError("Build assertion authentication failed")
        expected_statement = {"serviceId": service_id, "revision": revision, "executionProfile": PROFILE,
                              "image": runtime["image"], "platform": runtime["platform"],
                              "sourceDigest": hashlib.sha256(canonical_json(manifest["files"])).hexdigest()}
        if any(statement.get(field) != value for field, value in expected_statement.items()):
            raise ValueError("Build assertion does not match")
        if not _timestamp(statement["issuedAt"]) or not _timestamp(statement["expiresAt"]):
            raise ValueError("Invalid build assertion validity")
        if not statement["issuedAt"] <= now < statement["expiresAt"]:
            raise ValueError("Build assertion is not current")
