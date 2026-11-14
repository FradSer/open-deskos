"""Capture declarative plugin candidates without executing or installing inputs."""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
import re
from typing import Any, Sequence

from .manifest import ID, REVISION, bounded_file, canonical_json, read_package, relative_file

UI_ID = re.compile(r"[a-z][a-z0-9-]{0,63}\Z")
READING_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}\Z")
NAME = re.compile(r"[a-z][a-z0-9-]{0,63}\Z")


def _object(value: Any, allowed: set[str], required: set[str]) -> dict[str, Any]:
    if not isinstance(value, dict) or value.keys() - allowed or required - value.keys():
        raise ValueError("Invalid plugin composition declaration")
    return value


def _name(value: Any, pattern: re.Pattern[str] = NAME) -> str:
    if not isinstance(value, str) or not pattern.fullmatch(value):
        raise ValueError("Invalid plugin declaration identity")
    return value


def _label(value: Any) -> str:
    if not isinstance(value, str) or not value.strip() or len(value) > 128 or any(ord(c) < 32 for c in value):
        raise ValueError("Invalid plugin declaration label")
    return value


def _items(value: Any, maximum: int = 16) -> list[Any]:
    if not isinstance(value, list) or len(value) > maximum:
        raise ValueError("Invalid plugin declaration list")
    return value


def _json(content: bytes) -> Any:
    def unique(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
        result: dict[str, Any] = {}
        for key, value in pairs:
            if key in result:
                raise ValueError("Duplicate plugin declaration field")
            result[key] = value
        return result
    return json.loads(content, object_pairs_hook=unique, parse_constant=lambda _: (_ for _ in ()).throw(ValueError("Invalid JSON number")))


def _schema(value: Any, depth: int = 0, nodes: list[int] | None = None) -> None:
    nodes = [0] if nodes is None else nodes
    nodes[0] += 1
    if depth > 4 or nodes[0] > 128 or not isinstance(value, dict):
        raise ValueError("Invalid bounded data schema")
    kind = value.get("type")
    if kind in {"number", "boolean"}:
        _object(value, {"type"}, {"type"})
    elif kind == "string":
        _object(value, {"type", "maxLength"}, {"type", "maxLength"})
        if type(value["maxLength"]) is not int or not 1 <= value["maxLength"] <= 4096:
            raise ValueError("Invalid bounded string schema")
    elif kind == "object":
        _object(value, {"type", "properties"}, {"type", "properties"})
        fields = value["properties"]
        if not isinstance(fields, dict) or len(fields) > 32:
            raise ValueError("Invalid bounded object schema")
        for name, field in fields.items():
            _name(name, re.compile(r"[a-zA-Z][a-zA-Z0-9_]{0,63}\Z"))
            if name in {"__proto__", "constructor", "prototype"}:
                raise ValueError("Unsafe data field")
            _schema(field, depth + 1, nodes)
    elif kind == "array":
        _object(value, {"type", "items", "maxItems"}, {"type", "items", "maxItems"})
        if type(value["maxItems"]) is not int or not 1 <= value["maxItems"] <= 128:
            raise ValueError("Invalid bounded collection schema")
        _schema(value["items"], depth + 1, nodes)
    else:
        raise ValueError("Unsupported data schema")


def _revision(declared: Any, actual: str) -> str:
    if declared is not None and declared != actual:
        raise ValueError("Plugin candidate revision changed")
    return actual


def _directory(root: Path, value: Any, *, planned: bool = False) -> Path:
    if not relative_file(value):
        raise ValueError("Invalid plugin candidate path")
    path = root / value
    if path.resolve() != path or (not planned and not path.is_dir()):
        raise ValueError("Unsafe plugin candidate path")
    if planned:
        for directory in (path, *path.parents):
            if directory == root:
                break
            if directory.is_symlink() or (directory.exists() and not directory.is_dir()):
                raise ValueError("Unsafe planned Service path")
    return path


class DraftCheckError(ValueError):
    """A fixed repair hint safe to report to the draft author."""


def capture_composition(directory: Path) -> dict[str, Any]:
    """Return exact public candidate references; never prepare a backend or verify UI."""
    return _capture_composition(directory)


def capture_draft(directory: Path, sources: Sequence[Path], *, required_ui: Sequence[str] = ()) -> dict[str, Any]:
    """Check a composition and exact source packets without building or admitting Services."""
    from .builder import capture_generated_source

    if not 1 <= len(sources) <= 8 or any(kind not in ('widget', 'app') for kind in required_ui):
        raise ValueError("Invalid draft requirements")
    captured = {}
    for source in sources:
        try:
            record = capture_generated_source(source)
        except (ValueError, OSError):
            raise DraftCheckError("Check source.json and file hashes in each Service source directory.") from None
        if record['id'] in captured:
            raise ValueError("Duplicate draft Service source")
        captured[record['id']] = record
    return _capture_composition(directory, draft_sources=captured, required_ui=required_ui)


def _capture_composition(directory: Path, *, draft_sources: dict[str, dict[str, str]] | None = None,
                         required_ui: Sequence[str] = ()) -> dict[str, Any]:
    draft = draft_sources is not None
    root = Path(directory)
    if not root.is_absolute() or root.resolve() != root or not root.is_dir():
        raise ValueError("A canonical composition directory is required")
    descriptor = bounded_file(root / "plugin.json", 32768)
    value = _object(_json(descriptor), {"schemaVersion", "id", "name", "ui", "services", "contracts", "dependencies"},
                    {"schemaVersion", "id", "name", "ui", "services", "contracts", "dependencies"})
    if type(value["schemaVersion"]) is not int or value["schemaVersion"] != 1:
        raise ValueError("Unsupported composition schema")
    identity, label = _name(value["id"]), _label(value["name"])
    contracts, contract_ids, reading_ids = [], set(), set()
    for raw in _items(value["contracts"]):
        contract = _object(raw, {"id", "revision", "readings"}, {"id", "readings"})
        contract_id = _name(contract["id"])
        if contract_id in contract_ids:
            raise ValueError("Duplicate data contract")
        declarations = _items(contract["readings"])
        if not declarations:
            raise ValueError("Empty data contract")
        for reading in declarations:
            _object(reading, {"id", "label", "schema", "home"}, {"id", "label", "schema"})
            reading_id = _name(reading["id"], READING_ID)
            if reading_id in reading_ids:
                raise ValueError("Conflicting data reading")
            reading_ids.add(reading_id)
            _label(reading["label"])
            _schema(reading["schema"])
            if reading["schema"]["type"] != "object" or len(canonical_json(reading["schema"])) > 8192:
                raise ValueError("Invalid service reading schema")
            if "home" in reading:
                home = _object(reading["home"], {"mode", "priority", "icon", "fields"}, {"mode", "priority", "icon", "fields"})
                fields = _items(home["fields"])
                if home["mode"] not in {"optional", "hidden"} or type(home["priority"]) is not int or home["priority"] != 0:
                    raise ValueError("Source home declaration cannot grant priority")
                if home["icon"] not in {"sessions", "plants", "weather", "mail", "calendar", "tasks", "reading", "portfolio", "quota", "apps", "status"}:
                    raise ValueError("Invalid home icon")
                properties = reading["schema"]["properties"]
                if any(not isinstance(field, str) or field not in properties or properties[field]["type"] not in {"number", "string", "boolean"} for field in fields) or len(set(fields)) != len(fields):
                    raise ValueError("Home facts must reference declared scalar fields")
        digest = hashlib.sha256(canonical_json(declarations)).hexdigest()
        contracts.append({"id": contract_id, "revision": _revision(contract.get("revision"), digest), "readings": declarations})
        contract_ids.add(contract_id)
    services, service_ids, paths, used_contracts = [], set(), set(), set()
    for raw in _items(value["services"], 8):
        fields = {"id", "path", "contract"}
        reference = _object(raw, fields if draft else fields | {"revision"}, fields)
        path = _directory(root, reference["path"], planned=draft)
        service_id = _name(reference["id"], ID)
        contract_id = _name(reference["contract"])
        if service_id in service_ids or path in paths or contract_id not in contract_ids or contract_id in used_contracts:
            raise ValueError("Conflicting service reference")
        owned = next(contract["readings"] for contract in contracts if contract["id"] == contract_id)
        if any(not reading["id"].startswith(service_id + '.') for reading in owned):
            raise ValueError("Reading identity is outside its service namespace")
        if draft_sources is not None:
            if service_id not in draft_sources:
                raise DraftCheckError("Use a Service source id that can match its declaration in plugin.json.")
            services.append({**draft_sources[service_id], "contract": contract_id})
        else:
            manifest, _, revision = read_package(path)
            if service_id != manifest["id"]:
                raise ValueError("Conflicting service reference")
            if manifest.get("executionProfile") != "generated-v1" or manifest["runtime"]["kind"] != "docker":
                raise ValueError("Generated compositions require an admitted sandbox profile")
            services.append({"id": service_id, "revision": _revision(reference.get("revision"), revision),
                             "executionProfile": "generated-v1", "contract": contract_id, "image": manifest["runtime"]["image"],
                             "platform": manifest["runtime"]["platform"]})
        service_ids.add(service_id)
        used_contracts.add(contract_id)
        paths.add(path)
    if used_contracts != contract_ids:
        raise ValueError("Data contract has no service owner")
    if draft_sources is not None and service_ids != draft_sources.keys():
        raise ValueError("Draft sources must match every declared Service")
    ui, ui_ids = [], set()
    for raw in _items(value["ui"], 8):
        reference = _object(raw, {"id", "path", "revision"}, {"id", "path"})
        path = _directory(root, reference["path"])
        identity_ui = _name(reference["id"], UI_ID)
        manifest_bytes = bounded_file(path / "manifest.json", 8192)
        html = bounded_file(path / "index.html", 256 * 1024)
        manifest = _json(manifest_bytes)
        if not isinstance(manifest, dict) or manifest.get("id") != identity_ui or type(manifest.get("schemaVersion")) is not int or manifest["schemaVersion"] != 1 or manifest.get("kind") not in {"widget", "app"}:
            raise ValueError("Invalid UI manifest")
        _label(manifest.get("name"))
        _label(manifest.get("version"))
        reads = _items(manifest.get("dataReads", []))
        if draft and not reads:
            raise DraftCheckError("Use dataReads to declare a Service reading for each Widget and App.")
        if ("dataReads" in manifest and not reads
                or any(not isinstance(item, str) or item not in reading_ids for item in reads) or len(set(reads)) != len(reads)):
            raise ValueError("UI reading is outside its declared dependencies")
        devices = manifest.get("devices", {})
        if not isinstance(devices, dict):
            raise ValueError("Invalid UI device declaration")
        if manifest.get("service") is not None or reads and (manifest.get("api") or devices.get("send")):
            raise ValueError("HTML cannot obtain execution or public data egress through a private composition")
        if identity_ui in ui_ids or path in paths:
            raise ValueError("Duplicate UI reference")
        revision = hashlib.sha256(manifest_bytes + html).hexdigest()[:32]
        ui.append({"id": identity_ui, "kind": manifest["kind"], "revision": _revision(reference.get("revision"), revision), "readings": reads})
        ui_ids.add(identity_ui)
        paths.add(path)
    if not ui:
        raise ValueError("A composition requires presentation")
    if draft and set(required_ui) - {item['kind'] for item in ui}:
        raise DraftCheckError("Add each requested Widget or App to plugin.json.")
    dependencies, dependency_ids = [], set()
    for raw in _items(value["dependencies"], 8):
        dependency = _object(raw, {"id", "protocol", "version", "ownership"}, {"id", "protocol", "version", "ownership"})
        dependency_id = _name(dependency["id"])
        if dependency_id in dependency_ids or dependency["ownership"] != "external" or not isinstance(dependency["protocol"], str) or not re.fullmatch(r"odk:[a-z0-9/-]{1,100}/v[1-9][0-9]*", dependency["protocol"]):
            raise ValueError("Provider dependency must be an external named protocol")
        _label(dependency["version"])
        dependencies.append(dependency)
        dependency_ids.add(dependency_id)
    if bounded_file(root / "plugin.json", 32768) != descriptor:
        raise ValueError("Composition changed during capture")
    captured = {"schemaVersion": 1, "id": identity, "name": label, "ui": ui, "services": services, "contracts": contracts, "dependencies": dependencies}
    if draft:
        identity_inputs = {"compositionDigest": hashlib.sha256(descriptor).hexdigest(), "draft": captured}
        return {**captured, "draftRevision": hashlib.sha256(canonical_json(identity_inputs)).hexdigest(),
                "state": "needs-build", "verification": "not_run"}
    return {**captured, "revision": hashlib.sha256(canonical_json(captured)).hexdigest(),
            "state": "needs-operator-trust" if services or dependencies else "needs-verification", "verification": "not_run"}
