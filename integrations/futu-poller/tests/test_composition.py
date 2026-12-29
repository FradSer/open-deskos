"""Local plugin composition preserves the poller wire contract."""
from types import SimpleNamespace

import pytest
import poller


@pytest.mark.parametrize("component,operation", [("publisher", "send"), ("gateway", "snapshot"), ("loop", "run"), ("transport", "connect")])
def test_replacement_requires_callable_operation_before_running(component, operation):
    closed = []
    class Invalid:
        def close(self): closed.append(component)
    resource = Invalid()
    setattr(resource, operation, "not callable")
    class Publisher:
        def send(self, _record): pass
    class Gateway:
        def snapshot(self): return {"positions": [], "totals": {}}
    factories = {"publisher_factory": lambda context: Publisher(), "gateway_factory": lambda context: Gateway()}
    factories[component + "_factory"] = lambda context: resource
    runtime = poller.create_poller({"FUTU_TRADE_PWD": "fixture"}, **factories)
    with pytest.raises(TypeError, match=component + " requires callable " + operation):
        runtime.start()
    runtime.close()
    assert closed == [component]
    assert all(item["state"] != "running" for item in runtime.catalog())


def test_replacement_components_preserve_records_and_close_order():
    events = []
    class Publisher:
        def send(self, record): events.append(record)
        def close(self): events.append("publisher.close")
    class Gateway:
        def snapshot(self): return {"positions": [], "totals": {}}
        def close(self): events.append("gateway.close")
    def wait(_interval): raise KeyboardInterrupt
    runtime = poller.create_poller(
        {"ODK_FUTU_CONTROL": "", "FUTU_TRADE_PWD": "fixture"},
        publisher_factory=lambda context: Publisher(),
        gateway_factory=lambda context: Gateway(),
        wait=wait, clock=lambda: 12.5,
    )
    runtime.run()
    runtime.close()
    assert events == [{"type": "data", "snapshot": {"positions": [], "totals": {}, "updatedAt": 12500}}, "gateway.close", "publisher.close"]
    assert all(entry["state"] == "stopped" for entry in runtime.catalog())


def test_no_credentials_does_not_open_gateway():
    records = []
    class Publisher:
        def send(self, record): records.append(record)
        def close(self): pass
    def forbidden(_context): raise AssertionError("SDK loaded")
    def wait(_interval): raise KeyboardInterrupt
    poller.create_poller({}, publisher_factory=lambda context: Publisher(), gateway_factory=forbidden, wait=wait).run()
    assert records == [{"type": "auth-required", "secrets": ["futu-trade-password"]}]


def test_poll_failure_keeps_error_record_and_next_iteration():
    records = []
    class Publisher:
        def send(self, record): records.append(record)
        def close(self): pass
    class Gateway:
        def snapshot(self): raise RuntimeError("fixture failure")
        def close(self): pass
    def wait(_interval): raise KeyboardInterrupt
    poller.create_poller({"FUTU_TRADE_PWD": "fixture"}, publisher_factory=lambda context: Publisher(), gateway_factory=lambda context: Gateway(), wait=wait).run()
    assert records == [{"type": "error", "code": "poll-failed", "message": "Futu holdings unavailable"}]


@pytest.mark.parametrize("startup", [True, False])
def test_incompatible_opend_is_unavailable_without_publishing_the_sdk_reply(monkeypatch, startup):
    import sys
    events = fake_sdk(monkeypatch)
    sdk = sys.modules["futu"]
    original = sdk.OpenSecTradeContext
    records = []
    private = ("proto_id:1001 conn_id:12 check sha error!" if startup else "InitConnect check sha error") + " (private fixture account)"
    class Publisher:
        def send(self, record): records.append(record)
    class Trade(original):
        def __init__(self, **options):
            if startup and options["filter_trdmarket"] == "US":
                raise RuntimeError(private)
            super().__init__(**options)
        def position_list_query(self, *, acc_id):
            if not records:
                return -1, private
            return super().position_list_query(acc_id=acc_id)
    sdk.OpenSecTradeContext = Trade
    def wait(_interval):
        if len(records) == 2: raise KeyboardInterrupt
    runtime = poller.create_poller({"FUTU_TRADE_PWD": "fixture", "FUTU_HOST": "fixture-host"},
        publisher_factory=lambda context: Publisher(), wait=wait, clock=lambda: 12.5)
    if startup:
        with pytest.raises(RuntimeError, match="OpenD client handshake rejected"):
            runtime.run()
        assert len(records) == 1
        assert "private fixture" not in str(runtime.catalog())
        assert events.count(("close", "HK")) == 1
    else:
        runtime.run()
        assert records[1]["type"] == "data"
        assert records[1]["snapshot"]["updatedAt"] == 12500
    assert records[0] == {"type": "error", "code": "gateway-incompatible", "message": "OpenD client handshake rejected"}


@pytest.mark.parametrize("startup", [True, False])
def test_sdk_retry_loop_cannot_hide_init_connect_rejection(monkeypatch, startup):
    import sys
    events = fake_sdk(monkeypatch)
    sdk = sys.modules["futu"]
    sdk.ContextStatus = SimpleNamespace(CONNECTED="CONNECTED")
    rejected = (-1, "proto_id:1001 conn_id:43 check sha error!")

    class RetryingTrade(sdk.OpenSecTradeContext):
        status = "CONNECTED"

        def __init__(self, **options):
            super().__init__(**options)
            self.reply = rejected if startup else (0, "")
            if self._send_init_connect_sync()[0] != 0:
                pytest.fail("The SDK would retry indefinitely")

        def _send_init_connect_sync(self):
            return self.reply

        def close(self, reason=None):
            if reason is None:
                return super().close()
            events.append(("disconnect", reason))

    sdk.OpenSecTradeContext = RetryingTrade
    records = []
    class Publisher:
        def send(self, record): records.append(record)
    runtime = poller.create_poller({"FUTU_TRADE_PWD": "fixture", "FUTU_HOST": "fixture-host"},
        publisher_factory=lambda context: Publisher())
    if startup:
        with pytest.raises(RuntimeError, match="OpenD client handshake rejected"):
            runtime.start()
        assert events.count(("close", "HK")) == 1
        assert [item["code"] for item in records] == ["gateway-incompatible"]
        return
    runtime.start()
    try:
        gateway = runtime.host.get(poller.PORTS["gateway"])
        trade = gateway.contexts[-1]
        trade.reply = rejected
        assert trade._send_init_connect_sync()[0] == -1
        assert events[-1] == ("disconnect", "read-failure")
        with pytest.raises(RuntimeError, match="OpenD client handshake rejected"):
            gateway.snapshot()
        assert not any(event[0] == "unlock" for event in events)
        trade.reply = (0, "")
        assert trade._send_init_connect_sync()[0] == 0
        assert gateway.snapshot()["positions"] == []
    finally:
        runtime.close()


def test_disconnect_or_connection_change_discards_the_whole_poll(monkeypatch):
    events = fake_sdk(monkeypatch)
    runtime = poller.create_poller({"FUTU_TRADE_PWD": "fixture", "FUTU_HOST": "fixture-host"},
        publisher_factory=lambda context: SimpleNamespace(send=lambda event: None))
    runtime.start()
    try:
        gateway = runtime.host.get(poller.PORTS["gateway"])
        first, last = gateway.contexts
        query = last.accinfo_query

        def reconnect_during_query(**options):
            first.connection += 1
            return query(**options)

        last.accinfo_query = reconnect_during_query
        with pytest.raises(RuntimeError, match="connection"):
            gateway.snapshot()
        last.accinfo_query = query
        first.connection = 0
        events.clear()
        with pytest.raises(RuntimeError, match="connection"):
            gateway.snapshot()
        assert not events
        first.connection = 3
        assert gateway.snapshot()["positions"] == []
        assert first.connect_timeout == last.connect_timeout == 0
    finally:
        runtime.close()


def fake_sdk(monkeypatch, fail_market=None, fail_close=False):
    import sys
    import types
    events = []
    class Frame:
        def __init__(self, records): self.records = records
        def to_dict(self, orient):
            assert orient == "records"
            return self.records
    class Trade:
        connection = 1
        def get_sync_conn_id(self): return self.connection
        def set_sync_query_connect_timeout(self, seconds): self.connect_timeout = seconds
        def __init__(self, **options):
            self.market = options["filter_trdmarket"]
            events.append(("open", options))
            if self.market == fail_market: raise RuntimeError("open failure")
        def unlock_trade(self, password):
            assert password == "fixture"
            events.append(("unlock", self.market))
            return 0, None
        def get_acc_list(self):
            return 0, Frame([{"trd_env": "REAL", "acc_id": 1 if self.market == "HK" else 2,
                              "trdmarket_auth": [self.market]}])
        def position_list_query(self, *, acc_id): return 0, Frame([])
        def accinfo_query(self, *, acc_id, currency): return 0, Frame([])
        def close(self):
            events.append(("close", self.market))
            if fail_close: raise RuntimeError("close failure")
    sdk = types.SimpleNamespace(
        OpenSecTradeContext=Trade, RET_OK=0,
        SecurityFirm=types.SimpleNamespace(FUTUSECURITIES="firm"),
        TrdMarket=types.SimpleNamespace(HK="HK", US="US"),
        TrdEnv=types.SimpleNamespace(REAL="REAL"), Currency=types.SimpleNamespace(HKD="HKD"),
        SysConfig=types.SimpleNamespace(
            enable_proto_encrypt=lambda value: events.append(("encrypt", value)),
            set_init_rsa_file=lambda value: events.append(("rsa", value)),
        ),
    )
    monkeypatch.setitem(sys.modules, "futu", sdk)
    monkeypatch.setitem(sys.modules, "futu.common.network_manager", SimpleNamespace(
        NetManager=SimpleNamespace(default=lambda: None),
        CloseReason=SimpleNamespace(ReadFail="read-failure"),
    ))
    return events


def test_network_manager_failure_precedes_callback_threads_and_allows_retry(monkeypatch, control_env):
    import sys
    events = fake_sdk(monkeypatch)
    sdk = sys.modules["futu"]
    manager = sys.modules["futu.common.network_manager"].NetManager
    failure = OSError("local control sockets unavailable")
    def unavailable():
        raise failure
    manager.default = unavailable
    class Trade(sdk.OpenSecTradeContext):
        def __init__(self, **options):
            # The locked SDK starts a callback thread before it asks for the shared manager.
            events.append("callback")
            manager.default()
            super().__init__(**options)
    sdk.OpenSecTradeContext = Trade
    runtime = poller.create_poller({**control_env, "FUTU_TRADE_PWD": "fixture", "FUTU_HOST": "fixture-host"},
                                   publisher_factory=lambda _: SimpleNamespace(send=lambda _: None))
    try:
        runtime.start()
        assert runtime.host.failure("odk.futu.gateway") is failure
        assert not events
        manager.default = lambda: None
        runtime.set_enabled("odk.futu.gateway", True)
        assert len(runtime.host.get(poller.PORTS["gateway"]).contexts) == 2
    finally:
        runtime.close()
    assert events.count("callback") == 2
    assert events[-2:] == [("close", "HK"), ("close", "US")]


def test_default_gateway_partial_initialization_closes_all_resources(monkeypatch):
    events = fake_sdk(monkeypatch, fail_market="US")
    class Publisher:
        def send(self, _record): pass
        def close(self): events.append("publisher.close")
    runtime = poller.create_poller({"FUTU_TRADE_PWD": "fixture", "FUTU_HOST": "fixture-host"}, publisher_factory=lambda context: Publisher())
    with pytest.raises(RuntimeError, match="open failure"): runtime.start()
    runtime.close()
    assert events[-2:] == [("close", "HK"), "publisher.close"]
    assert sum(item == ("close", "HK") for item in events) == 1


def test_default_gateway_retains_market_unlock_and_encryption(monkeypatch):
    events = fake_sdk(monkeypatch)
    records = []
    class Publisher:
        def send(self, record): records.append(record)
        def close(self): events.append("publisher.close")
    def wait(_interval): raise KeyboardInterrupt
    runtime = poller.create_poller({"FUTU_TRADE_PWD": "fixture", "FUTU_RSA_FILE": "/fixture/key", "FUTU_HOST": "fixture-host", "FUTU_PORT": "1234"}, publisher_factory=lambda context: Publisher(), wait=wait, clock=lambda: 2)
    runtime.run()
    assert events[:2] == [("encrypt", True), ("rsa", "/fixture/key")]
    assert [item for item in events if isinstance(item, tuple) and item[0] == "unlock"] == [("unlock", "HK"), ("unlock", "US")]
    assert events[-3:] == [("close", "HK"), ("close", "US"), "publisher.close"]
    assert records[0]["type"] == "data"
    assert records[0]["snapshot"]["updatedAt"] == 2000
    assert all(item[1]["host"] == "fixture-host" and item[1]["port"] == 1234 for item in events if isinstance(item, tuple) and item[0] == "open")


def test_gateway_retains_unresolved_sdk_failure_without_reclosing_successes():
    events = []
    fail = True
    class Trade:
        def __init__(self, market): self.market = market
        def close(self):
            events.append(self.market)
            if self.market == "HK" and fail: raise RuntimeError("context busy")
    gateway = object.__new__(poller.FutuGateway)
    hk, us = Trade("HK"), Trade("US")
    gateway.contexts = [hk, us]
    gateway._close_failures = {}
    with pytest.raises(RuntimeError, match="context busy"): gateway.close()
    assert events == ["HK", "US"]
    assert gateway.contexts == [hk]
    fail = False
    for _attempt in range(2):
        with pytest.raises(RuntimeError, match="context busy"): gateway.close()
    assert events == ["HK", "US"]
    assert gateway.contexts == [hk]


def test_loop_and_credential_grants_can_be_replaced_without_secret_metadata():
    calls = []
    class Publisher:
        def send(self, _record): pass
        def close(self): calls.append("publisher.close")
    class Loop:
        def run(self): calls.append("replacement.run")
    def replacement(context):
        with pytest.raises(ValueError, match="undeclared capability"):
            context.capability("futu.credentials")
        return Loop()
    runtime = poller.create_poller({}, publisher_factory=lambda context: Publisher(), loop_factory=replacement)
    runtime.run()
    assert calls == ["replacement.run", "publisher.close"]
    assert "password" not in repr(runtime.catalog())


def test_failed_reenable_retains_original_error_and_closes_publisher():
    events = []
    failure = RuntimeError("replacement failed")
    class Publisher:
        def send(self, _record): pass
        def close(self): events.append("publisher.close")
    class Gateway:
        def snapshot(self): return {"positions": [], "totals": {}}
        def close(self): events.append("gateway.close")
    attempts = 0
    def gateway(context):
        nonlocal attempts
        attempts += 1
        if attempts > 1: raise failure
        return Gateway()
    runtime = poller.create_poller({"FUTU_TRADE_PWD": "fixture"}, publisher_factory=lambda context: Publisher(), gateway_factory=gateway)
    runtime.start(); runtime.set_enabled("odk.futu.gateway", False); runtime.set_enabled("odk.futu.gateway", True)
    with pytest.raises(RuntimeError) as caught: runtime.start()
    assert caught.value is failure
    assert events == ["gateway.close", "publisher.close"]


@pytest.mark.parametrize("management", ["off", "available", "occupied"])
def test_copied_cli_refuses_stdout_fallback_without_loading_sdk(socket_dir, management, worker_env, request):
    import pathlib
    import shutil
    import subprocess
    import sys
    source = pathlib.Path(poller.__file__).parent
    for name in ("poller.py", "plugin_host.py", "plugin_config.py", "plugin_control.py", "management_channel.py"):
        shutil.copyfile(source / name, socket_dir / name)
    targets = socket_dir / "targets.json"
    targets.write_text('{"targets": []}', encoding="utf-8")
    code = """
import poller, threading, signal
original_run = poller.PollerRuntime.run
def supervised_run(self):
    # The supervisor installs signal handlers before calling runtime.run.
    timer = threading.Timer(0.2, signal.raise_signal, args=(signal.SIGTERM,))
    timer.daemon = True
    timer.start()
    original_run(self)
poller.PollerRuntime.run = supervised_run
poller.main()
"""
    env = {**worker_env, "ODK_FUTU_TARGETS_FILE": str(targets), "SERVICE_ID": "fixture-service"}
    if management != "off":
        env.pop("ODK_FUTU_CONTROL")
        env.update(request.getfixturevalue("occupied_control" if management == "occupied" else "control_env"))
    result = subprocess.run(
        [sys.executable, "-c", code], cwd=socket_dir, capture_output=True, text=True,
        env=env,
        timeout=10, check=False,
    )
    assert result.returncode == (0 if management == "available" else 1), result.stderr
    assert result.stdout == ""
    if management != "available":
        assert "No valid desk targets" in result.stderr
