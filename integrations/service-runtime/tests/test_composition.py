"""Exact composition capture has no lifecycle or provider side effects."""
import hashlib
import json
from pathlib import Path

import pytest

from odk_service_runtime.composition import capture_composition
from odk_service_runtime.manifest import canonical_json
from odk_service_runtime.cli import main


def candidate(root: Path) -> Path:
    root.mkdir()
    ui = root / 'ui' / 'widget'
    ui.mkdir(parents=True)
    (ui / 'manifest.json').write_text(json.dumps({'schemaVersion': 1, 'id': 'portfolio-widget', 'name': 'Portfolio', 'version': '1', 'kind': 'widget', 'dataReads': ['odk.portfolio.holdings']}))
    (ui / 'index.html').write_text('<!doctype html><p>Portfolio unavailable</p>')
    service = root / 'services' / 'source'
    service.mkdir(parents=True)
    source = b'print("fixture")'
    (service / 'worker.py').write_bytes(source)
    manifest = {'schemaVersion': 1, 'id': 'odk.portfolio', 'name': 'Portfolio source', 'version': '1',
                'executionProfile': 'generated-v1', 'runtime': {'kind': 'docker', 'image': 'sha256:' + 'a' * 64, 'platform': 'linux/arm64'},
                'files': [{'path': 'worker.py', 'sha256': hashlib.sha256(source).hexdigest()}],
                'health': {'kind': 'exec', 'argv': ['true'], 'timeoutSeconds': 1}}
    (service / 'service.json').write_text(json.dumps(manifest))
    value = {'schemaVersion': 1, 'id': 'portfolio', 'name': 'Portfolio',
             'ui': [{'id': 'portfolio-widget', 'path': 'ui/widget'}],
             'services': [{'id': 'odk.portfolio', 'path': 'services/source', 'contract': 'holdings'}],
             'contracts': [{'id': 'holdings', 'readings': [{'id': 'odk.portfolio.holdings', 'label': 'Holdings',
                            'schema': {'type': 'object', 'properties': {'count': {'type': 'number'}}}}]}],
             'dependencies': [{'id': 'portfolio-source', 'protocol': 'odk:futu/query/v1', 'version': '1', 'ownership': 'external'}]}
    (root / 'plugin.json').write_text(json.dumps(value))
    return root


def edit(root: Path, change) -> None:
    path = root / 'plugin.json'
    value = json.loads(path.read_text())
    change(value)
    path.write_text(json.dumps(value))


def test_capture_identifies_each_exact_revision_without_claiming_verification(tmp_path):
    root = candidate(tmp_path / 'candidate')
    result = capture_composition(root)
    assert result['id'] == 'portfolio'
    assert result['state'] == 'needs-operator-trust'
    assert result['verification'] == 'not_run'
    assert len(result['revision']) == 64
    ui = root / 'ui' / 'widget'
    assert result['ui'][0]['revision'] == hashlib.sha256((ui / 'manifest.json').read_bytes() + (ui / 'index.html').read_bytes()).hexdigest()[:32]
    assert len(result['services'][0]['revision']) == 64
    assert result['services'][0]['executionProfile'] == 'generated-v1'
    assert result['dependencies'][0]['ownership'] == 'external'
    assert 'path' not in result['ui'][0]
    assert 'path' not in result['services'][0]
    before = result['revision']
    (ui / 'index.html').write_text('<p>Updated</p>')
    updated = capture_composition(root)
    assert updated['revision'] != before
    assert updated['services'] == result['services']


def test_candidate_cli_never_constructs_a_runtime_or_creates_state(tmp_path):
    root = candidate(tmp_path / 'candidate')
    state = tmp_path / 'must-not-exist'
    output, errors = [], []
    def forbidden(_root):
        raise AssertionError('candidate inspection must not construct lifecycle runtime')
    assert main(['--state-dir', str(state), 'candidate', str(root)], runtime_factory=forbidden, output=output.append, error=errors.append) == 0
    assert json.loads(output[0])['verification'] == 'not_run'
    assert not state.exists()
    assert not errors


@pytest.mark.parametrize('change', [
    lambda value: value.update(endpoint='tcp://private.invalid:11111'),
    lambda value: value['dependencies'][0].update(host='private.invalid'),
    lambda value: value['dependencies'][0].update(ownership='managed'),
    lambda value: value['ui'][0].update(path='../outside'),
    lambda value: value['ui'].append(dict(value['ui'][0])),
    lambda value: value['services'][0].update(contract='missing'),
    lambda value: value['ui'][0].update(revision='f' * 32),
    lambda value: value['services'][0].update(revision='f' * 64),
    lambda value: value['contracts'][0]['readings'][0]['schema'].update(additionalProperties=True),
])
def test_invalid_or_privileged_compositions_are_refused(tmp_path, change):
    root = candidate(tmp_path / 'candidate')
    edit(root, change)
    with pytest.raises(ValueError):
        capture_composition(root)


def test_capture_refuses_links_unknown_readings_and_native_generated_execution(tmp_path):
    root = candidate(tmp_path / 'candidate')
    html = root / 'ui/widget/index.html'
    html.rename(root / 'elsewhere.html')
    html.symlink_to(root / 'elsewhere.html')
    with pytest.raises(ValueError): capture_composition(root)
    html.unlink()
    html.write_text('<p>Safe</p>')
    manifest_path = root / 'ui/widget/manifest.json'
    manifest = json.loads(manifest_path.read_text())
    manifest['dataReads'] = ['unrelated-private-mail']
    manifest_path.write_text(json.dumps(manifest))
    with pytest.raises(ValueError): capture_composition(root)
    manifest['dataReads'] = ['odk.portfolio.holdings']
    manifest_path.write_text(json.dumps(manifest))
    service_path = root / 'services/source/service.json'
    service = json.loads(service_path.read_text())
    service.pop('executionProfile')
    service_path.write_text(json.dumps(service))
    with pytest.raises(ValueError): capture_composition(root)


def test_bounded_collections_and_exact_contract_digest(tmp_path):
    root = candidate(tmp_path / 'candidate')
    edit(root, lambda value: value['contracts'][0]['readings'][0]['schema']['properties'].update(
        positions={'type': 'array', 'maxItems': 128, 'items': {'type': 'object', 'properties': {'symbol': {'type': 'string', 'maxLength': 32}}}}))
    result = capture_composition(root)
    contract = result['contracts'][0]
    assert contract['revision'] == hashlib.sha256(canonical_json(contract['readings'])).hexdigest()
    edit(root, lambda value: value['contracts'][0]['readings'][0]['schema']['properties']['positions'].update(maxItems=129))
    with pytest.raises(ValueError): capture_composition(root)


@pytest.mark.parametrize('field,value', [('schemaVersion', True), ('devices', []), ('devices', None)])
def test_malformed_ui_fields_fail_with_a_public_capture_error(tmp_path, field, value):
    root = candidate(tmp_path / 'candidate')
    manifest = root / 'ui/widget/manifest.json'
    content = json.loads(manifest.read_text())
    content[field] = value
    manifest.write_text(json.dumps(content))
    with pytest.raises(ValueError):
        capture_composition(root)


def source_draft(tmp_path):
    root = candidate(tmp_path / 'draft')
    built = root / 'services/source'
    worker = (built / 'worker.py').read_bytes()
    (built / 'service.json').unlink()
    (built / 'worker.py').unlink()
    built.rmdir()
    source = tmp_path / 'template'
    source.mkdir()
    (source / 'worker.py').write_bytes(worker)
    descriptor = {'schemaVersion': 1, 'template': 'python-stdlib-v1', 'id': 'odk.portfolio',
                  'name': 'Portfolio source', 'version': '1', 'entry': 'worker.py',
                  'files': [{'path': 'worker.py', 'sha256': hashlib.sha256(worker).hexdigest()}]}
    (source / 'source.json').write_bytes(canonical_json(descriptor))
    app = root / 'ui/app'
    app.mkdir()
    manifest = json.loads((root / 'ui/widget/manifest.json').read_text())
    manifest.update(id='portfolio-app', kind='app')
    (app / 'manifest.json').write_bytes(canonical_json(manifest))
    (app / 'index.html').write_text('<!doctype html><p>Portfolio detail</p>')
    edit(root, lambda value: value['ui'].append({'id': 'portfolio-app', 'path': 'ui/app'}))
    return root, source


def run_draft(tmp_path, root, sources, *options):
    def forbidden(*_):
        raise AssertionError('draft must not construct a runtime')
    state = tmp_path / 'state-must-not-exist'
    output, errors = [], []
    arguments = ['--state-dir', str(state), 'draft', str(root)]
    for source in sources:
        arguments += ['--source', str(source)]
    result = main([*arguments, *options], runtime_factory=forbidden, output=output.append, error=errors.append)
    assert not state.exists()
    return result, output, errors


def test_source_only_draft_reports_exact_unbuilt_inputs_without_runtime(tmp_path, monkeypatch):
    root, source = source_draft(tmp_path)
    def forbidden(*_, **__):
        raise AssertionError('draft must not invoke an engine')
    monkeypatch.setattr('odk_service_runtime.builder.subprocess.run', forbidden)
    result, output, errors = run_draft(tmp_path, root, [source], '--require-ui', 'widget', '--require-ui', 'app')
    assert result == 0, errors
    report = json.loads(output[0])
    assert report['state'] == 'needs-build' and report['verification'] == 'not_run'
    assert 'revision' not in report and len(report['draftRevision']) == 64
    assert {entry['kind'] for entry in report['ui']} == {'widget', 'app'}
    assert report['services'][0].keys() == {'id', 'template', 'contract', 'sourceDigest'}
    assert len(report['services'][0]['sourceDigest']) == 64
    assert str(tmp_path) not in output[0]
    assert not (root / 'services/source').exists()
    with pytest.raises(ValueError):
        capture_composition(root)
    edit(root, lambda value: value['services'][0].update(path='services/another-target'))
    result, output, errors = run_draft(tmp_path, root, [source])
    assert result == 0, errors
    updated = json.loads(output[0])
    assert updated['draftRevision'] != report['draftRevision']
    assert updated['services'] == report['services']


@pytest.mark.parametrize('change', ['missing-app', 'missing-reads', 'wrong-source', 'changed-bytes',
                                    'duplicate-source', 'extra-source', 'unsafe-planned-path', 'declared-revision'])
def test_source_draft_rejects_incomplete_or_unrelated_inputs(tmp_path, change):
    root, source = source_draft(tmp_path)
    sources = [source]
    if change == 'missing-app':
        edit(root, lambda value: value['ui'].pop())
    elif change == 'missing-reads':
        path = root / 'ui/app/manifest.json'
        value = json.loads(path.read_text())
        value.pop('dataReads')
        path.write_bytes(canonical_json(value))
    elif change == 'wrong-source':
        path = source / 'source.json'
        value = json.loads(path.read_text())
        value['id'] = 'odk.other'
        path.write_bytes(canonical_json(value))
    elif change == 'changed-bytes':
        (source / 'worker.py').write_text('modified')
    elif change == 'duplicate-source':
        sources.append(source)
    elif change == 'extra-source':
        other = tmp_path / 'other'
        other.mkdir()
        for name in ['source.json', 'worker.py']:
            (other / name).write_bytes((source / name).read_bytes())
        descriptor = json.loads((other / 'source.json').read_text())
        descriptor['id'] = 'odk.other'
        (other / 'source.json').write_bytes(canonical_json(descriptor))
        sources.append(other)
    elif change == 'unsafe-planned-path':
        (root / 'services/link').symlink_to(source)
        edit(root, lambda value: value['services'][0].update(path='services/link/output'))
    elif change == 'declared-revision':
        edit(root, lambda value: value['services'][0].update(revision='a' * 64))
    status, output, errors = run_draft(tmp_path, root, sources, '--require-ui', 'widget', '--require-ui', 'app')
    assert status == 1
    assert not output and len(errors) == 1 and str(tmp_path) not in errors[0]
    hints = {
        'missing-app': 'requested Widget or App',
        'missing-reads': 'declare a Service reading',
        'wrong-source': 'match its declaration',
        'changed-bytes': 'source.json and file hashes',
    }
    if change in hints:
        assert hints[change] in errors[0]
