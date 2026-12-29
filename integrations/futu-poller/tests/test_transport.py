"""Transport tests for the Futu poller.

They drive the real client (``poller.py``) against a socket server started in
the test: a temp Unix socket and a loopback TCP port. No gateway and no futu
SDK are involved, so the whole file is stdlib-only.

Given a target endpoint, the poller connects, presents the shared channel
handshake when the endpoint cannot be authenticated by filesystem ownership,
then pushes the protocol v1 records. Every target owns its connection, so one
unreachable desk never takes the others down.
"""

from contextlib import closing
import json
import os
import socket
import threading
import time

import pytest

import poller

SERVICE = "futu-poller"
REVISION = "r1-test"
DATA = {"type": "data", "snapshot": {"positions": [], "totals": {}}, "updatedAt": 1}


class LineServer:
    """A stand-in desk: accepts connections and records the JSON lines sent."""

    def __init__(self, listener):
        self.listener = listener
        self.lines = []
        self.connections = 0
        self._condition = threading.Condition()
        self._stop = threading.Event()
        self._readers = []
        self.listener.settimeout(0.1)
        self._accept_thread = threading.Thread(target=self._accept_loop, daemon=True)
        self._accept_thread.start()

    def _accept_loop(self):
        while not self._stop.is_set():
            try:
                conn, _ = self.listener.accept()
            except socket.timeout:
                continue
            except OSError:
                return
            with self._condition:
                self.connections += 1
            reader = threading.Thread(target=self._read, args=(conn,), daemon=True)
            reader.start()
            self._readers.append(reader)

    def _read(self, conn):
        conn.settimeout(0.1)
        buffer = b""
        while not self._stop.is_set():
            try:
                chunk = conn.recv(65536)
            except socket.timeout:
                continue
            except OSError:
                break
            if not chunk:
                break
            buffer += chunk
            while b"\n" in buffer:
                line, buffer = buffer.split(b"\n", 1)
                with self._condition:
                    self.lines.append(line.decode("utf-8"))
                    self._condition.notify_all()
        try:
            conn.close()
        except OSError:
            pass

    def wait_for(self, count, timeout=5.0):
        deadline = time.monotonic() + timeout
        with self._condition:
            while len(self.lines) < count:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    return False
                self._condition.wait(remaining)
            return True

    def snapshot(self):
        with self._condition:
            return list(self.lines)

    def close(self):
        if self._stop.is_set():
            return
        self._stop.set()
        try:
            self.listener.close()
        except OSError:
            pass
        self._accept_thread.join(timeout=2)
        assert not self._accept_thread.is_alive()
        for reader in self._readers:
            reader.join(timeout=2)
            assert not reader.is_alive()


def unix_server(path):
    listener = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    listener.bind(str(path))
    listener.listen(8)
    return LineServer(listener)


def tcp_server():
    listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    listener.bind(("127.0.0.1", 0))
    listener.listen(8)
    return LineServer(listener), listener.getsockname()[1]


def isolate_home(monkeypatch, tmp_path):
    """Point the default targets file at an empty home and clear the env form."""
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("USERPROFILE", str(tmp_path))
    for name in ("ODK_FUTU_SOCKET", "ODK_FUTU_TARGETS_FILE", "ODK_CHANNEL_TOKEN_FILE"):
        monkeypatch.delenv(name, raising=False)


def write_targets(tmp_path, targets):
    path = tmp_path / "futu-targets.json"
    path.write_text(json.dumps({"targets": targets}), encoding="utf-8")
    return str(path)


def links_from_env(env=None):
    return poller.LinkSet(
        poller.create_links(os.environ if env is None else env, SERVICE, REVISION),
        SERVICE,
    )


def links_with_targets(monkeypatch, tmp_path, targets):
    targets_file = write_targets(tmp_path, targets)
    monkeypatch.setenv("ODK_FUTU_TARGETS_FILE", targets_file)
    return links_from_env()


def links_with_handheld_target(monkeypatch, tmp_path, port, token_file, *earlier_targets):
    return links_with_targets(monkeypatch, tmp_path, [
        *earlier_targets,
        {"name": "handheld", "endpoint": "tcp://127.0.0.1:%d" % port,
         "tokenFile": str(token_file)},
    ])


def send_one_record(server, links, expected_lines):
    with closing(server), closing(links):
        assert len(links.links) == 1
        links.send(dict(DATA))
        assert server.wait_for(expected_lines), server.snapshot()
        return server.snapshot()


@pytest.fixture
def local_desk(socket_dir, channel_file):
    """Use Unix ownership or an authenticated loopback desk for multi-target checks."""
    token = channel_file("local-secret\n", "local.token") if os.name == "nt" else None
    servers = []

    def start(name):
        if token:
            server, port = tcp_server()
            target = {"name": name, "endpoint": f"tcp://127.0.0.1:{port}", "tokenFile": str(token)}
        else:
            path = socket_dir / (name + ".sock")
            server = unix_server(path)
            target = {"name": name, "endpoint": str(path)}
        servers.append(server)
        return server, target

    yield start
    for server in servers:
        server.close()


@pytest.mark.skipif(os.name != "posix", reason="A Unix socket authenticates by ownership")
def test_a_unix_socket_target_sends_hello_without_a_handshake(monkeypatch, tmp_path, socket_dir):
    isolate_home(monkeypatch, tmp_path)
    socket_path = socket_dir / "futu-poller.sock"
    server = unix_server(socket_path)
    monkeypatch.setenv("ODK_FUTU_SOCKET", str(socket_path))

    links = links_from_env()
    assert links.links[0].endpoint.kind == "unix"
    lines = send_one_record(server, links, 2)

    hello = json.loads(lines[0])
    assert hello == {"v": 1, "type": "hello", "service": SERVICE,
                     "revision": REVISION, "proto": 1}
    assert json.loads(lines[1])["type"] == "data"
    assert all("token" not in json.loads(line) for line in lines), \
        "a Unix socket is authenticated by ownership, so no handshake line is sent"


def test_a_tcp_target_sends_the_handshake_before_hello(monkeypatch, tmp_path, channel_file):
    isolate_home(monkeypatch, tmp_path)
    server, port = tcp_server()
    token_file = channel_file("handheld-secret\n", "handheld-channel.token")
    links = links_with_handheld_target(monkeypatch, tmp_path, port, token_file)
    lines = send_one_record(server, links, 3)

    # Byte for byte the desk's own handshakeFrame(): compact separators and
    # the same key order, so the line is identical on both sides.
    assert lines[0] == '{"v":1,"token":"handheld-secret"}'
    assert json.loads(lines[1])["type"] == "hello"


def test_a_tcp_target_falls_back_to_the_shared_token_file(monkeypatch, tmp_path, channel_file):
    isolate_home(monkeypatch, tmp_path)
    server, port = tcp_server()
    token_file = channel_file("shared-token\n", "local-channel.token")
    targets_file = write_targets(tmp_path, [
        {"name": "handheld", "endpoint": "tcp://127.0.0.1:%d" % port},
    ])
    monkeypatch.setenv("ODK_FUTU_TARGETS_FILE", targets_file)
    monkeypatch.setenv("ODK_CHANNEL_TOKEN_FILE", str(token_file))

    lines = send_one_record(server, links_from_env(), 3)

    assert lines[0] == '{"v":1,"token":"shared-token"}'


def test_a_missing_token_file_is_refused_instead_of_sending_a_bad_handshake(
        monkeypatch, tmp_path, capsys):
    isolate_home(monkeypatch, tmp_path)
    server, port = tcp_server()
    missing = tmp_path / "not-created-yet.token"
    links = links_with_targets(monkeypatch, tmp_path, [
        {"name": "handheld", "endpoint": "tcp://127.0.0.1:%d" % port,
         "tokenFile": str(missing)},
    ])
    assert len(links.links) == 1
    links.links[0].send(dict(DATA))

    assert server.connections == 0, "nothing may reach the desk without a good token"
    assert server.snapshot() == []
    server.close()

    err = capsys.readouterr().err
    assert "handheld" in err
    assert "unavailable or unsafe" in err
    assert str(missing) not in err


def test_an_empty_token_file_is_refused_instead_of_sending_a_bad_handshake(
        monkeypatch, tmp_path, capsys, channel_file):
    isolate_home(monkeypatch, tmp_path)
    server, port = tcp_server()
    token_file = channel_file("  \n", "handheld-channel.token")
    links = links_with_handheld_target(monkeypatch, tmp_path, port, token_file)
    assert len(links.links) == 1
    links.links[0].send(dict(DATA))

    assert server.connections == 0
    assert server.snapshot() == []
    server.close()

    err = capsys.readouterr().err
    assert "handheld" in err
    assert "unavailable or unsafe" in err


def test_a_token_endpoint_with_no_token_configured_is_refused_by_name(
        monkeypatch, tmp_path, capsys):
    isolate_home(monkeypatch, tmp_path)
    links = links_with_targets(monkeypatch, tmp_path, [
        {"name": "handheld", "endpoint": "tcp://127.0.0.1:8790"},
    ])
    assert links.links == []
    err = capsys.readouterr().err
    assert "handheld" in err
    assert "token" in err


def test_two_targets_receive_the_same_records_and_a_refused_one_does_not_stop_them(
        monkeypatch, tmp_path, local_desk, channel_file):
    isolate_home(monkeypatch, tmp_path)
    local_server, local = local_desk("local")
    handheld_server, port = tcp_server()
    token_file = channel_file("handheld-secret\n", "handheld-channel.token")
    offline_server, offline = local_desk("offline")
    offline_server.close()
    # First on purpose: a refusal here must not cost the healthy desks.
    links = links_with_handheld_target(monkeypatch, tmp_path, port, token_file, offline, local)
    with closing(handheld_server), closing(links):
        assert len(links.links) == 3
        for record in (dict(DATA), {"type": "data", "snapshot": {"positions": []}, "updatedAt": 2}):
            links.send(record)
        assert links.links[0].conn is None
        assert local_server.wait_for(3 + int("tokenFile" in local)), local_server.snapshot()
        assert handheld_server.wait_for(4), handheld_server.snapshot()
        local_lines = local_server.snapshot()
        handheld_lines = handheld_server.snapshot()

    if "tokenFile" in local:
        assert local_lines.pop(0) == '{"v":1,"token":"local-secret"}'
    assert [json.loads(line)["type"] for line in local_lines] == ["hello", "data", "data"]
    assert handheld_lines[0] == '{"v":1,"token":"handheld-secret"}'
    assert [json.loads(line)["type"] for line in handheld_lines[1:]] == ["hello", "data", "data"]
    assert local_lines[1:] == handheld_lines[2:], "both desks receive the same records"


def test_a_malformed_target_is_refused_by_name_while_the_others_run(
        monkeypatch, tmp_path, local_desk, capsys):
    isolate_home(monkeypatch, tmp_path)
    first_server, first = local_desk("first")
    second_server, second = local_desk("second")
    links = links_with_targets(monkeypatch, tmp_path, [
        first, {"name": "broken", "endpoint": "udp://127.0.0.1:9999"}, second,
    ])
    with closing(links):
        assert len(links.links) == 2, "the malformed entry is dropped, the others load"
        links.send(dict(DATA))
        for server, target in ((first_server, first), (second_server, second)):
            assert server.wait_for(2 + int("tokenFile" in target)), server.snapshot()
            assert json.loads(server.snapshot()[-1]) == {"v": 1, "service": SERVICE, **DATA}
    err = capsys.readouterr().err
    assert "broken" in err


def test_a_targets_file_that_is_not_a_targets_object_is_refused(
        monkeypatch, tmp_path, capsys):
    isolate_home(monkeypatch, tmp_path)
    path = tmp_path / "futu-targets.json"
    path.write_text('{"desks": []}', encoding="utf-8")
    monkeypatch.setenv("ODK_FUTU_TARGETS_FILE", str(path))

    links = links_from_env()
    assert links.links == []
    err = capsys.readouterr().err
    assert str(path) in err


def test_endpoint_forms_require_a_token_exactly_where_the_desk_does():
    unix = poller.parse_endpoint("/run/user/1000/odk/futu-poller.sock")
    assert unix.kind == "unix" and unix.requires_token is False

    pipe = poller.parse_endpoint(r"\\.\pipe\odk-futu-poller")
    assert pipe.kind == "pipe" and pipe.requires_token is True

    tcp = poller.parse_endpoint("tcp://100.82.50.70:8790")
    assert (tcp.kind, tcp.host, tcp.port) == ("tcp", "100.82.50.70", 8790)
    assert tcp.requires_token is True

    with pytest.raises(ValueError):
        poller.parse_endpoint("udp://127.0.0.1:9999")
    with pytest.raises(ValueError):
        poller.parse_endpoint("tcp://127.0.0.1")
    with pytest.raises(ValueError):
        poller.parse_endpoint("tcp://127.0.0.1:8790/path")


def test_a_named_pipe_connection_writes_every_byte_through_partial_writes():
    class PartialStream:
        def __init__(self):
            self.chunks = []
            self.flushed = False

        def write(self, view):
            chunk = bytes(view)[:2]
            self.chunks.append(chunk)
            return len(chunk)

        def flush(self):
            self.flushed = True

    conn = poller.PipeConnection.__new__(poller.PipeConnection)
    conn.path = r"\\.\pipe\odk-futu-poller"
    conn.stream = PartialStream()
    conn.sendall(b"abcdef")

    assert b"".join(conn.stream.chunks) == b"abcdef"
    assert conn.stream.flushed is True


def test_with_no_target_configured_records_go_to_stdout(monkeypatch, tmp_path):
    import io

    isolate_home(monkeypatch, tmp_path)
    links = poller.LinkSet(poller.create_links(os.environ, SERVICE, REVISION),
                           SERVICE, stdout=io.StringIO())
    links.send({"type": "auth-required", "secrets": ["futu-trade-password"]})

    line = json.loads(links.stdout.getvalue().strip())
    assert line == {"type": "auth-required", "secrets": ["futu-trade-password"],
                    "v": 1, "service": SERVICE}

def test_single_endpoint_fallback_retains_the_configured_token(monkeypatch, tmp_path):
    isolate_home(monkeypatch, tmp_path)
    targets = poller.load_targets({"ODK_FUTU_SOCKET": "tcp://127.0.0.1:9876",
                                   poller.TOKEN_ENV: str(tmp_path / "token")})
    assert len(targets) == 1
    assert targets[0].token_file == str(tmp_path / "token")
