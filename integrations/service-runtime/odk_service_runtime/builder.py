"""Host-owned COPY-only builder for the bounded Python source template.

The cached base and signing key are operator authority. Source code is captured,
copied, and parsed inside Docker; it never supplies a build recipe or host command.
"""
from __future__ import annotations

import hashlib
import hmac
import io
import json
import os
from pathlib import Path, PurePosixPath
import posixpath
import re
import shutil
import stat
import subprocess
import tarfile
import tempfile
import time
import uuid
from typing import Any

from .docker_backend import DockerBackend, DockerBackendError
from .manager import private_bytes
from .manifest import ID, REVISION, bounded_file, canonical_json, read_package, relative_file, validate_manifest

_IMAGE = re.compile(r'(?:sha256:[a-f0-9]{64}|[A-Za-z0-9][A-Za-z0-9._:/-]*@sha256:[a-f0-9]{64})\Z')
_MAX_RUNTIME = 512 * 1024 * 1024
_DOCKERFILE = b'''FROM scratch
COPY rootfs/ /
COPY app/ /app/
ENV PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin LANG=C.UTF-8 TZ=UTC HOME=/tmp PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
USER 65532:65532
WORKDIR /app
'''
_PYTHON = '/usr/local/bin/python3'
_CHECK = ('import ast,pathlib,json,socket,ssl,sqlite3,ctypes,sys,hashlib; '
          'assert sys.version_info >= (3,10); '
          'base=pathlib.Path("/app"); '
          'files=[{"path":p.relative_to(base).as_posix(),"sha256":hashlib.sha256(p.read_bytes()).hexdigest()} '
          'for p in sorted(base.rglob("*")) if p.is_file()]; '
          'assert hashlib.sha256(json.dumps(files,sort_keys=True,separators=(",",":"),ensure_ascii=False).encode()).hexdigest()==sys.argv[1]; '
          '[ast.parse(p.read_bytes(),filename=p.name) for p in base.rglob("*.py")]')
_LAUNCH = 'import runpy,sys; sys.path.insert(0,"/app"); runpy.run_path("/app/worker.py",run_name="__main__")'


class GeneratedBuildError(RuntimeError):
    """A bounded public failure without engine output or private references."""


def _pairs(items: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in items:
        if key in result:
            raise ValueError('Duplicate field')
        result[key] = value
    return result


def _json(content: bytes) -> Any:
    return json.loads(content, object_pairs_hook=_pairs)


def _directory(path: Path) -> None:
    if not path.is_absolute() or path.resolve() != path:
        raise ValueError('Noncanonical private directory')
    metadata = path.lstat()
    if not stat.S_ISDIR(metadata.st_mode) or metadata.st_uid != os.getuid() or metadata.st_mode & 0o077:
        raise ValueError('Unsafe private directory')


def _capture(source: Path) -> tuple[dict[str, Any], dict[str, bytes]]:
    if not source.is_absolute() or source.resolve() != source or not source.is_dir():
        raise ValueError('Invalid source directory')
    descriptor = bounded_file(source / 'source.json', 32768)
    value = _json(descriptor)
    fields = {'schemaVersion', 'template', 'id', 'name', 'version', 'entry', 'files'}
    if not isinstance(value, dict) or set(value) != fields or type(value['schemaVersion']) is not int or value['schemaVersion'] != 1:
        raise ValueError('Invalid source descriptor')
    if value['template'] != 'python-stdlib-v1' or value['entry'] != 'worker.py':
        raise ValueError('Unsupported source template')
    if not isinstance(value['id'], str) or len(value['id']) > 64 or not ID.fullmatch(value['id']):
        raise ValueError('Invalid source identity')
    for key in ('name', 'version'):
        if not isinstance(value[key], str) or not value[key].strip() or len(value[key]) > 120 or re.search(r'[\x00-\x1f\x7f]', value[key]):
            raise ValueError('Invalid source metadata')
    inventory = value['files']
    if not isinstance(inventory, list) or not 1 <= len(inventory) <= 126:
        raise ValueError('Invalid source inventory')
    declared: dict[str, str] = {}
    paths = []
    for item in inventory:
        if (not isinstance(item, dict) or set(item) != {'path', 'sha256'} or not relative_file(item['path'])
                or not item['path'].endswith('.py') or not isinstance(item['sha256'], str) or not REVISION.fullmatch(item['sha256'])):
            raise ValueError('Only captured Python files are supported')
        paths.append(item['path'])
        declared[item['path']] = item['sha256']
    if paths != sorted(set(paths)) or len({path.casefold() for path in paths}) != len(paths) or 'worker.py' not in declared:
        raise ValueError('Invalid source inventory')
    captured = {'source.json': descriptor}
    allowed = {str(parent) for path in paths for parent in PurePosixPath(path).parents if str(parent) != '.'}
    total = len(descriptor)
    for root, directories, files in os.walk(source, followlinks=False):
        for name in directories:
            path = Path(root) / name
            if path.is_symlink() or path.relative_to(source).as_posix() not in allowed:
                raise ValueError('Unexpected source directory')
        for name in files:
            path = Path(root) / name
            relative = path.relative_to(source).as_posix()
            if relative == 'source.json':
                if bounded_file(path, 32768) != descriptor:
                    raise ValueError('Changed source descriptor')
                continue
            if relative not in declared:
                raise ValueError('Unexpected source file')
            content = bounded_file(path, 4 * 1024 * 1024)
            total += len(content)
            if total > 16 * 1024 * 1024 or hashlib.sha256(content).hexdigest() != declared[relative]:
                raise ValueError('Changed source bytes')
            captured[relative] = content
    if set(captured) != {'source.json', *declared}:
        raise ValueError('Missing source file')
    return value, captured


def _inventory(captured: dict[str, bytes]) -> list[dict[str, str]]:
    return [{'path': name, 'sha256': hashlib.sha256(content).hexdigest()} for name, content in sorted(captured.items())]


def capture_generated_source(source: Path) -> dict[str, str]:
    """Return the template identity and exact source digest before adding a build recipe."""
    descriptor, captured = _capture(Path(source))
    return {'id': descriptor['id'], 'template': descriptor['template'],
            'sourceDigest': hashlib.sha256(canonical_json(_inventory(captured))).hexdigest()}


class _Engine:
    def __init__(self, directory: Path) -> None:
        # Discover only the local daemon address. The build client then receives
        # an empty Docker config, not the operator's registry authentication.
        context_env = {key: value for key, value in os.environ.items() if key in {'PATH', 'HOME', 'LANG', 'LC_ALL', 'DOCKER_CONFIG', 'DOCKER_CONTEXT'}}
        result = subprocess.run(['docker', 'context', 'inspect', '--format', '{{json .Endpoints.docker.Host}}'],
                                capture_output=True, text=True, check=True, timeout=20, env=context_env)
        endpoint = os.environ.get('DOCKER_HOST') or json.loads(result.stdout)
        if not isinstance(endpoint, str) or not endpoint.startswith('unix:///') or re.search(r'[\x00-\x20\x7f]', endpoint):
            raise ValueError('Only a local Unix Docker daemon is supported')
        config = directory / 'docker-client'
        config.mkdir(mode=0o700)
        # Docker auto-detects a native credential helper for a completely empty
        # auth map. One empty sentinel entry prevents that lookup without giving
        # the COPY-only scratch build any registry credentials.
        client_config = config / 'config.json'
        client_config.write_bytes(canonical_json({'auths': {'odk-builder.invalid': {}}}))
        client_config.chmod(0o600)
        self.env = {key: value for key, value in os.environ.items() if key in {'PATH', 'LANG', 'LC_ALL'}}
        self.env.update(DOCKER_HOST=endpoint, DOCKER_CONFIG=str(config))

    def run(self, argv: list[str], **kwargs: Any) -> Any:
        kwargs['env'] = self.env
        return subprocess.run(argv, **kwargs)

    def call(self, args: list[str], **kwargs: Any) -> Any:
        result = self.run(['docker', *args], stderr=subprocess.PIPE, stdout=kwargs.pop('stdout', subprocess.PIPE),
                          timeout=180, check=False, text=kwargs.pop('text', True), **kwargs)
        if result.returncode != 0:
            raise GeneratedBuildError('Generated template engine operation failed')
        return result


def _add(archive: tarfile.TarFile, name: str, content: bytes) -> None:
    member = tarfile.TarInfo(name)
    member.size, member.mode = len(content), 0o644
    archive.addfile(member, io.BytesIO(content))


def _context(engine: _Engine, base: str, captured: dict[str, bytes], directory: Path) -> Path:
    result = engine.call(['create', '--pull=never', '--network=none', '--read-only', '--cap-drop=ALL',
                          '--security-opt=no-new-privileges', '--name', 'odk-builder-source-' + uuid.uuid4().hex,
                          '--entrypoint=/unused', base])
    identity = result.stdout.strip()
    if not re.fullmatch(r'[a-f0-9]{64}', identity):
        raise GeneratedBuildError('Cached base creation has an uncertain identity')
    exported = directory / 'runtime.tar'
    try:
        with exported.open('xb') as stream:
            engine.call(['export', identity], stdout=stream, text=False)
        if exported.stat().st_size > _MAX_RUNTIME:
            raise GeneratedBuildError('Cached runtime exceeds the builder size limit')
    finally:
        engine.call(['rm', identity])
    context = directory / 'context.tar'
    total = count = 0
    with tarfile.open(exported, mode='r|') as source, tarfile.open(context, mode='w') as target:
        for member in source:
            name = member.name.removeprefix('./')
            path = PurePosixPath(name)
            if path.is_absolute() or '..' in path.parts or len(name) > 1024 or re.search(r'[\x00-\x1f\x7f]', name):
                raise ValueError('Unsafe runtime archive path')
            selected = any(name == prefix or name.startswith(prefix + '/') for prefix in ('usr/local', 'usr/lib', 'lib', 'lib64', 'etc/ld.so.cache', 'etc/ld.so.conf', 'etc/ld.so.conf.d'))
            if not selected:
                continue
            count += 1
            total += member.size
            if count > 50000 or total > _MAX_RUNTIME or member.size < 0 or not (member.isfile() or member.isdir() or member.issym() or member.islnk()):
                raise ValueError('Unsupported runtime archive input')
            if member.issym() or member.islnk():
                if re.search(r'[\x00-\x1f\x7f]', member.linkname) or len(member.linkname) > 1024:
                    raise ValueError('Unsafe runtime archive link')
                if member.islnk():
                    if PurePosixPath(member.linkname).is_absolute() or '..' in PurePosixPath(member.linkname).parts:
                        raise ValueError('Unsafe runtime hard link')
                    member.linkname = 'rootfs/' + member.linkname.removeprefix('./')
                elif not member.linkname.startswith('/'):
                    resolved = posixpath.normpath(posixpath.join(str(path.parent), member.linkname))
                    if resolved == '..' or resolved.startswith('../'):
                        raise ValueError('Runtime symbolic link escapes the image root')
            member.name = 'rootfs/' + name
            member.uid = member.gid = 0
            member.uname = member.gname = ''
            member.mode &= 0o777
            member.pax_headers = {}
            target.addfile(member, source.extractfile(member) if member.isfile() else None)
        for name, content in captured.items():
            _add(target, 'app/' + name, content)
        _add(target, 'Dockerfile', _DOCKERFILE)
    return context


def _verify_runtime(image: str, platform: str, runner: Any, directory: Path, source_digest: str) -> None:
    backend = DockerBackend(runner=runner, root_directory=directory)
    manifest = {'executionProfile': 'generated-v1',
                'runtime': {'kind': 'docker', 'image': image, 'platform': platform,
                            'args': [_PYTHON, '-I', '-B', '-c', 'import time; time.sleep(60)']},
                'health': {'argv': [_PYTHON, '-I', '-B', '-c', _CHECK, source_digest], 'timeoutSeconds': 10}, 'stopTimeoutSeconds': 3}
    config = {'uid': 65532, 'gid': 65532, 'envFile': None, 'mounts': []}
    handle = None
    try:
        backend.prepare(directory, manifest)
        handle = backend.start('odk.builder.probe', hashlib.sha256(canonical_json(manifest)).hexdigest(), manifest, config, directory)
        backend.health(handle, manifest, config)
    except DockerBackendError as error:
        handle = handle or error.handle
        raise
    finally:
        if handle:
            backend.remove(handle)


def build_generated(source: Path, output: Path, private_builder_config: Path) -> dict[str, Any]:
    """Build captured template bytes and write private evidence, without execution approval."""
    try:
        source, output, private_builder_config = Path(source), Path(output), Path(private_builder_config)
        descriptor, captured = _capture(source)
        config = _json(private_bytes(private_builder_config, 32768))
        expected = {'schemaVersion', 'builderId', 'baseImage', 'platform', 'keyFile', 'evidenceDirectory', 'validForSeconds'}
        if not isinstance(config, dict) or set(config) != expected or type(config['schemaVersion']) is not int or config['schemaVersion'] != 1:
            raise ValueError('Invalid private builder configuration')
        if not isinstance(config['builderId'], str) or not re.fullmatch(r'[a-z][a-z0-9-]{0,63}', config['builderId']):
            raise ValueError('Invalid builder identity')
        if not isinstance(config['baseImage'], str) or not _IMAGE.fullmatch(config['baseImage']) or config['platform'] not in {'linux/arm64', 'linux/amd64'}:
            raise ValueError('Invalid cached base')
        if type(config['validForSeconds']) is not int or not 1 <= config['validForSeconds'] <= 86400:
            raise ValueError('Invalid evidence validity')
        key = private_bytes(Path(config['keyFile']), 32)
        if len(key) != 32:
            raise ValueError('Invalid builder key')
        evidence_directory = Path(config['evidenceDirectory'])
        _directory(evidence_directory)
        _directory(output.parent)
        private_paths = (private_builder_config, Path(config['keyFile']), evidence_directory)
        if any(path == source or source in path.parents for path in private_paths) or any(key in content for content in captured.values()):
            raise ValueError('Private builder authority must stay outside source inputs')
        if not output.is_absolute() or output.resolve() != output or output.exists() or output.is_symlink() or source == output or source in output.parents:
            raise ValueError('Output must be a new independent package')
        with tempfile.TemporaryDirectory(prefix='.odk-template-build-', dir=output.parent) as temporary:
            directory = Path(temporary).resolve()
            engine = _Engine(directory)
            host = engine.call(['info', '--format', '{{.OSType}}/{{.Architecture}}']).stdout.strip()
            native = {'linux/aarch64': 'linux/arm64', 'linux/arm64': 'linux/arm64',
                      'linux/x86_64': 'linux/amd64', 'linux/amd64': 'linux/amd64'}.get(host)
            if native != config['platform']:
                raise ValueError('The builder requires a matching native Docker host')
            info = json.loads(engine.call(['image', 'inspect', config['baseImage']]).stdout)[0]
            base = info['Id']
            if (not isinstance(base, str) or not re.fullmatch(r'sha256:[a-f0-9]{64}', base)
                    or config['platform'] != info['Os'] + '/' + info['Architecture']
                    or type(info['Size']) is not int or not 0 < info['Size'] <= _MAX_RUNTIME
                    or not isinstance(info.get('Config'), dict) or info['Config'].get('OnBuild') or info['Config'].get('Volumes')):
                raise ValueError('Cached base does not meet the fixed runtime contract')
            if config['baseImage'].startswith('sha256:') and base != config['baseImage']:
                raise ValueError('Cached base identity changed')
            if '@sha256:' in config['baseImage'] and config['baseImage'] not in info.get('RepoDigests', []):
                raise ValueError('Cached base digest changed')
            recipe = {'schemaVersion': 1, 'template': 'python-stdlib-v1', 'baseImage': base, 'platform': config['platform'],
                      'recipeDigest': hashlib.sha256(_DOCKERFILE).hexdigest()}
            captured['build-recipe.json'] = canonical_json(recipe)
            files = _inventory(captured)
            source_digest = hashlib.sha256(canonical_json(files)).hexdigest()
            context = _context(engine, base, captured, directory)
            with context.open('rb') as stream:
                built = engine.call(['build', '--pull=false', '--network=none', '--platform', config['platform'], '--quiet', '-'], stdin=stream)
            image = built.stdout.strip()
            if not re.fullmatch(r'sha256:[a-f0-9]{64}', image):
                raise ValueError('Build has an uncertain image identity')
            _verify_runtime(image, config['platform'], engine.run, directory, source_digest)
            manifest = validate_manifest({'schemaVersion': 1, 'id': descriptor['id'], 'name': descriptor['name'], 'version': descriptor['version'],
                                          'executionProfile': 'generated-v1', 'files': files,
                                          'runtime': {'kind': 'docker', 'image': image, 'platform': config['platform'],
                                                      'args': [_PYTHON, '-I', '-B', '-c', _LAUNCH]},
                                          'health': {'kind': 'exec', 'argv': [_PYTHON, '-I', '-B', '-c', _CHECK, source_digest], 'timeoutSeconds': 10},
                                          'stopTimeoutSeconds': 10})
            revision = hashlib.sha256(canonical_json(manifest)).hexdigest()
            issued = int(time.time())
            if issued < 0 or issued + config['validForSeconds'] > 9007199254740991:
                raise ValueError('Invalid builder clock')
            statement = {'schemaVersion': 1, 'serviceId': manifest['id'], 'revision': revision, 'executionProfile': 'generated-v1',
                         'image': image, 'platform': config['platform'], 'sourceDigest': source_digest,
                         'builderId': config['builderId'], 'issuedAt': issued, 'expiresAt': issued + config['validForSeconds']}
            evidence = {'statement': statement, 'signature': hmac.new(key, canonical_json(statement), hashlib.sha256).hexdigest()}
            evidence_file = evidence_directory / f'{revision}.json'
            if evidence_file.exists() or evidence_file.is_symlink():
                raise ValueError('Existing build evidence must be preserved')
            output_created = evidence_created = False
            try:
                output.mkdir(mode=0o700)
                output_created = True
                for name, content in {**captured, 'service.json': canonical_json(manifest)}.items():
                    path = output / name
                    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
                    with path.open('xb') as stream:
                        os.fchmod(stream.fileno(), 0o600)
                        stream.write(content)
                read_package(output)
                descriptor_fd = os.open(evidence_file, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
                evidence_created = True
                with os.fdopen(descriptor_fd, 'wb') as stream:
                    stream.write(canonical_json(evidence))
                    stream.flush()
                    os.fsync(stream.fileno())
            except Exception:
                if evidence_created:
                    evidence_file.unlink()
                if output_created:
                    shutil.rmtree(output)
                raise
            return {'schemaVersion': 1, 'id': manifest['id'], 'revision': revision, 'image': image, 'platform': config['platform'],
                    'builderId': config['builderId'], 'sourceDigest': statement['sourceDigest'], 'runtimeProbe': 'passed',
                    'executionApproval': 'required'}
    except GeneratedBuildError:
        raise
    except Exception:
        raise GeneratedBuildError('Generated template build failed') from None
