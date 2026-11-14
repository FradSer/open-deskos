"""The fixed builder signs captured inputs, never caller-supplied build commands."""
from __future__ import annotations

import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import tarfile

import pytest

from odk_service_runtime import builder
from odk_service_runtime.admission import AdmissionError, GeneratedAdmission
from odk_service_runtime.manifest import canonical_json, read_package


BASE = "sha256:" + "1" * 64
IMAGE = "sha256:" + "2" * 64
CONTAINER = "3" * 64


class FakeEngine:
    def __init__(self):
        self.calls = []
        self.context = {}
        self.after_capture = None
        self.fail = None
        self.archive_name = 'usr/local/bin/python3'
        self.host_platform = 'linux/aarch64'
        self.client_config = None

    def __call__(self, argv, **kwargs):
        self.calls.append((argv, kwargs))
        args = argv[1:]
        if args[0] == self.fail:
            return subprocess.CompletedProcess(argv, 1, '', 'private engine fixture output')
        if args[:2] == ['context', 'inspect']:
            return subprocess.CompletedProcess(argv, 0, '"unix:///fixture.sock"', '')
        if args[0] == 'info':
            return subprocess.CompletedProcess(argv, 0, self.host_platform, '')
        if args[:2] == ['image', 'inspect']:
            if self.after_capture:
                self.after_capture()
                self.after_capture = None
            return subprocess.CompletedProcess(argv, 0, json.dumps([{'Id': args[2], 'Os': 'linux', 'Architecture': 'arm64',
                                                                   'Size': 4096, 'Config': {}}]), '')
        if args[0] == 'create':
            return subprocess.CompletedProcess(argv, 0, CONTAINER, '')
        if args[0] == 'export':
            with tarfile.open(fileobj=kwargs['stdout'], mode='w') as archive:
                for path in [self.archive_name, 'usr/local/lib/python3.12/os.py', 'usr/lib/libc.so', 'lib/ld.so']:
                    data = b'fixture-runtime'
                    member = tarfile.TarInfo(path)
                    member.size = len(data)
                    member.mode = 0o755
                    archive.addfile(member, io.BytesIO(data))
            return subprocess.CompletedProcess(argv, 0, None, b'')
        if args[0] == 'build':
            self.client_config = json.loads((Path(kwargs['env']['DOCKER_CONFIG']) / 'config.json').read_text())
            with tarfile.open(fileobj=kwargs['stdin'], mode='r') as archive:
                self.context = {member.name: archive.extractfile(member).read() for member in archive if member.isfile()}
            return subprocess.CompletedProcess(argv, 0, IMAGE, '')
        return subprocess.CompletedProcess(argv, 0, '', '')


def _inputs(tmp_path, image=BASE):
    source = tmp_path / 'source'
    source.mkdir(mode=0o700)
    code = b'import time\ntime.sleep(60)\n'
    (source / 'worker.py').write_bytes(code)
    descriptor = {'schemaVersion': 1, 'template': 'python-stdlib-v1', 'id': 'odk.template.fixture',
                  'name': 'Fixture', 'version': '1', 'entry': 'worker.py',
                  'files': [{'path': 'worker.py', 'sha256': hashlib.sha256(code).hexdigest()}]}
    (source / 'source.json').write_bytes(canonical_json(descriptor))
    private = tmp_path / 'private'
    private.mkdir(mode=0o700)
    for name in ['builders', 'builds', 'approvals']:
        (private / name).mkdir(mode=0o700)
    key = b'private-builder-fixture-key-only'
    assert len(key) == 32
    key_file = private / 'builders' / 'fixture-builder.key'
    key_file.write_bytes(key)
    key_file.chmod(0o600)
    config = {'schemaVersion': 1, 'builderId': 'fixture-builder', 'baseImage': image, 'platform': 'linux/arm64',
              'keyFile': str(key_file), 'evidenceDirectory': str(private / 'builds'), 'validForSeconds': 300}
    config_file = private / 'builder.json'
    config_file.write_bytes(canonical_json(config))
    config_file.chmod(0o600)
    return {'source': source.resolve(), 'output': (tmp_path / 'output').resolve(), 'private': private.resolve(),
            'config': config, 'config_file': config_file.resolve(), 'key': key}


@pytest.fixture
def build_case(tmp_path, monkeypatch):
    case = _inputs(tmp_path)
    engine = FakeEngine()
    monkeypatch.setattr(builder.subprocess, 'run', engine)
    probes = []
    monkeypatch.setattr(builder, '_verify_runtime', lambda image, platform, runner, directory, source_digest: probes.append((image, platform, source_digest)))
    return {**case, 'engine': engine, 'probes': probes}


def test_fixed_builder_receipt_matches_admission_and_captured_source(build_case):
    case = build_case
    original = (case['source'] / 'worker.py').read_bytes()
    case['engine'].after_capture = lambda: (case['source'] / 'worker.py').write_text('changed during build')
    report = builder.build_generated(case['source'], case['output'], case['config_file'])
    manifest, files, revision = read_package(case['output'])
    assert report['revision'] == revision and report['image'] == IMAGE
    assert files['worker.py'] == original
    assert case['engine'].context['app/worker.py'] == original
    recipe = case['engine'].context['Dockerfile'].decode()
    assert recipe.startswith('FROM scratch\n') and '\nRUN ' not in recipe
    assert case['probes'] == [(IMAGE, 'linux/arm64', report['sourceDigest'])]
    assert case['engine'].client_config == {'auths': {'odk-builder.invalid': {}}}
    serialized_calls = str([args for args, _ in case['engine'].calls])
    assert str(case['config_file']) not in serialized_calls and str(case['source']) not in serialized_calls
    assert case['key'] not in b''.join(case['engine'].context.values())
    assert str(case['private']) not in json.dumps(report)
    assert not list((case['private'] / 'approvals').iterdir())
    evidence = case['private'] / 'builds' / f'{revision}.json'
    assert evidence.stat().st_mode & 0o777 == 0o600
    binding = {'uid': 65532, 'gid': 65532, 'envFile': None, 'mounts': []}
    approval = {'schemaVersion': 1, 'serviceId': manifest['id'], 'revision': revision, 'executionProfile': 'generated-v1',
                'bindingDigest': hashlib.sha256(canonical_json(binding)).hexdigest(), 'capabilities': ['data.publish'],
                'expiresAt': 9007199254740991, 'revoked': False}
    approval_file = case['private'] / 'approvals' / f'{revision}.json'
    approval_file.write_bytes(canonical_json(approval))
    approval_file.chmod(0o600)
    GeneratedAdmission(case['private'])(revision, manifest, binding)


@pytest.mark.parametrize('change', ['extra', 'hash', 'symlink', 'descriptor', 'dockerfile', 'key-mode', 'key-in-source'])
def test_invalid_input_fails_before_docker_without_private_details(build_case, change):
    case = build_case
    source = case['source']
    if change == 'extra': (source / 'requirements.txt').write_text('fixture')
    if change == 'hash': (source / 'worker.py').write_text('different')
    if change == 'symlink':
        (source / 'worker.py').unlink()
        (source / 'worker.py').symlink_to(case['config_file'])
    if change == 'descriptor':
        obj = json.loads((source / 'source.json').read_text())
        obj['runtime'] = {'image': BASE}
        (source / 'source.json').write_text(json.dumps(obj))
    if change == 'dockerfile': (source / 'Dockerfile').write_text('RUN false')
    if change == 'key-mode': Path(case['config']['keyFile']).chmod(0o644)
    if change == 'key-in-source':
        code = b'# ' + case['key'] + b'\n'
        (source / 'worker.py').write_bytes(code)
        obj = json.loads((source / 'source.json').read_text())
        obj['files'][0]['sha256'] = hashlib.sha256(code).hexdigest()
        (source / 'source.json').write_text(json.dumps(obj))
    with pytest.raises(builder.GeneratedBuildError) as error:
        builder.build_generated(source, case['output'], case['config_file'])
    assert str(case['private']) not in str(error.value)
    assert not case['engine'].calls
    assert not case['output'].exists()


def test_runtime_failure_never_signs_or_publishes(build_case, monkeypatch):
    case = build_case
    def fail(*_):
        raise RuntimeError('private fixture output')
    monkeypatch.setattr(builder, '_verify_runtime', fail)
    with pytest.raises(builder.GeneratedBuildError) as error:
        builder.build_generated(case['source'], case['output'], case['config_file'])
    assert 'private fixture output' not in str(error.value)
    assert not list((case['private'] / 'builds').iterdir())
    assert not case['output'].exists()


@pytest.mark.parametrize('operation', ['info', 'image', 'create', 'export', 'rm', 'build'])
def test_engine_failure_cannot_publish_build_authority(build_case, operation):
    case = build_case
    case['engine'].fail = operation
    with pytest.raises(builder.GeneratedBuildError) as error:
        builder.build_generated(case['source'], case['output'], case['config_file'])
    assert 'private engine fixture output' not in str(error.value)
    assert not case['output'].exists()
    assert not list((case['private'] / 'builds').iterdir())


@pytest.mark.parametrize('path', ['../escape', '/absolute', 'usr/local/../../escape'])
def test_runtime_archive_traversal_is_refused_without_host_extraction(build_case, path):
    case = build_case
    case['engine'].archive_name = path
    with pytest.raises(builder.GeneratedBuildError):
        builder.build_generated(case['source'], case['output'], case['config_file'])
    assert not any(args[1] == 'build' for args, _ in case['engine'].calls)
    assert not case['output'].exists()


def test_evidence_failure_cleans_only_new_output(build_case, monkeypatch):
    case = build_case
    monkeypatch.setattr(builder.os, 'fsync', lambda *_: (_ for _ in ()).throw(OSError('fixture disk failure')))
    with pytest.raises(builder.GeneratedBuildError):
        builder.build_generated(case['source'], case['output'], case['config_file'])
    assert not case['output'].exists()
    assert not list((case['private'] / 'builds').iterdir())
    assert (case['source'] / 'worker.py').exists()


def test_builder_never_selects_implicit_emulation(build_case):
    case = build_case
    case['engine'].host_platform = 'linux/x86_64'
    with pytest.raises(builder.GeneratedBuildError):
        builder.build_generated(case['source'], case['output'], case['config_file'])
    assert not any(args[1] in ['create', 'export', 'build'] for args, _ in case['engine'].calls)


@pytest.mark.skipif(not os.environ.get('ODK_GENERATED_BUILD_TEST_IMAGE'), reason='Set an immutable cached Python image for the offline builder check')
def test_real_cached_python_base_produces_verified_but_unapproved_artifact(tmp_path):
    case = _inputs(tmp_path, os.environ['ODK_GENERATED_BUILD_TEST_IMAGE'])
    code = b'raise RuntimeError("source code must not execute during build")\n'
    (case['source'] / 'worker.py').write_bytes(code)
    descriptor = json.loads((case['source'] / 'source.json').read_text())
    descriptor['id'] = 'odk.builder.fixture.' + os.urandom(6).hex()
    descriptor['files'][0]['sha256'] = hashlib.sha256(code).hexdigest()
    (case['source'] / 'source.json').write_bytes(canonical_json(descriptor))
    report = None
    try:
        report = builder.build_generated(case['source'], case['output'], case['config_file'])
        manifest, files, revision = read_package(case['output'])
        assert files['worker.py'] == code
        assert report['runtimeProbe'] == 'passed' and report['revision'] == revision
        assert not list((case['private'] / 'approvals').iterdir())
        with pytest.raises(AdmissionError):
            GeneratedAdmission(case['private'])(revision, manifest, {'uid': 65532, 'gid': 65532, 'envFile': None, 'mounts': []})
    finally:
        if report:
            subprocess.run(['docker', 'image', 'rm', report['image']], capture_output=True, text=True, check=True)
