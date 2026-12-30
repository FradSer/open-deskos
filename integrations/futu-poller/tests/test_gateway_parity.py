"""Shared protocol acceptance for default and independently loaded gateways."""
import importlib.util
import io
import json
from pathlib import Path
import subprocess
import sys

import poller
import pytest

from test_composition import fake_sdk


@pytest.mark.parametrize("case", ["shared", "separate", "markets", "invalid", "reordered", "missing"])
def test_locked_sdk_account_selection(case, worker_env, tmp_path):
    # Isolate the SDK log files and SIGINT handler from the test runner.
    script = Path(__file__).parent / "fixtures/sdk_accounts.py"
    subprocess.run([sys.executable, "-IB", str(script.resolve()), case], cwd=tmp_path,
                   env=worker_env, check=True, timeout=60)


def test_mixed_currencies_stay_separate_even_when_only_one_currency_is_visible(monkeypatch):
    monkeypatch.setattr(poller, "MAX_POSITIONS", 1)
    positions = [
        {"code": "HK.LARGE", "currency": "HKD", "market_val": 200, "pl_val": 25, "today_pl_val": 20},
        {"code": "US.SMALL", "currency": "USD", "market_val": 100, "pl_val": 15, "today_pl_val": 10},
    ]
    result = poller.snapshot_from_frames([dict(p, qty=1, nominal_price=p["market_val"]) for p in positions], [{"cash": 7}])
    assert result["totals"] == {"marketVal": None, "plVal": None, "dayPlVal": None, "plRatio": None,
                                "cash": 7, "dayByCcy": {"HKD": 20, "USD": 10}}
    [visible] = result["positions"]
    assert (visible["code"], visible["marketVal"], visible["plVal"], visible["dayPlVal"]) == ("HK.LARGE", 200, 25, 20)
    assert visible["dayRatio"] == pytest.approx(20 / 180)


def test_sdk_optional_values_do_not_hide_quotes_or_invent_totals():
    row = {"code": "HK.TEST", "position_market": "HK", "qty": 2, "market_val": 10, "nominal_price": 5,
           "cost_price": "N/A", "cost_price_valid": False, "pl_val": 0, "pl_val_valid": False,
           "pl_ratio": "N/A", "pl_ratio_valid": False, "today_pl_val": "N/A", "currency": "HKD"}
    other = dict(row, code="US.TEST", currency="USD", position_market="US", today_pl_val=2,
                 pl_val_valid=True, cost_price_valid=True, cost_price=0, pl_ratio_valid=True, pl_ratio=0)
    result = poller.snapshot_from_frames([row, other, dict(other, code="HK.NEXT", currency="HKD")], [])
    missing, known, _ = result["positions"]
    assert (missing["market"], missing["price"]) == ("HK", 5)
    assert all(missing[key] is None for key in ("cost", "plVal", "plRatio", "dayPlVal", "dayRatio"))
    assert (known["cost"], known["plVal"], known["plRatio"], known["dayRatio"]) == (0, 0, 0, 0.25)
    totals = result["totals"]
    assert totals["marketVal"] is None
    assert poller.snapshot_from_frames([row], [])["totals"]["marketVal"] == 10
    assert totals["dayByCcy"] == {"HKD": None, "USD": 2}
    assert all(totals[key] is None for key in ("plVal", "dayPlVal", "plRatio"))
    json.dumps(result, allow_nan=False)


@pytest.mark.parametrize("field,value", [
    ("market_val", float("nan")), ("nominal_price", float("inf")), ("qty", None), ("cash", float("-inf")),
])
def test_invalid_required_snapshot_numbers_fail_the_poll(field, value):
    row = {"code": "US.TEST", "market_val": 10, "nominal_price": 5, "qty": 2}
    funds = {"cash": 7}
    (funds if field == "cash" else row)[field] = value
    with pytest.raises(ValueError) as caught:
        poller.snapshot_from_frames([row], [funds])
    assert poller.gateway_error(caught.value)["code"] == "poll-failed"


def test_frame_rejects_nonfinite_plugin_values():
    with pytest.raises(ValueError):
        poller.frame({"type": "data", "snapshot": {"value": float("nan")}})


def test_portfolio_daily_ratio_includes_positions_outside_the_published_rows(monkeypatch):
    monkeypatch.setattr(poller, "MAX_POSITIONS", 3)
    positions = [
        {"code": "US.SMALL", "market_val": 80, "today_pl_val": -20, "currency": "USD"},
        {"code": "US.LARGE", "market_val": 520, "today_pl_val": 20, "currency": "USD"},
        {"code": "US.MIDDLE", "market_val": 205, "today_pl_val": 5, "currency": "USD"},
        {"code": "US.THIRD", "market_val": 110, "today_pl_val": 10, "currency": "USD"},
    ]
    snapshot = poller.snapshot_from_frames([dict(p, qty=2, nominal_price=5) for p in positions], [])
    assert [position["code"] for position in snapshot["positions"]] == ["US.LARGE", "US.MIDDLE", "US.THIRD"]
    assert snapshot["totals"]["plRatio"] == pytest.approx(15 / 900)


@pytest.fixture(params=("default", "replacement"))
def gateway_factory(request, monkeypatch):
    source = Path(__file__).parent / "fixtures/replacement_gateway.py"
    spec = importlib.util.spec_from_file_location("futu_gateway_parity_fixture", source)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    if request.param == "replacement":
        def forbidden(*_args, **_kwargs): raise AssertionError("built-in gateway used by replacement")
        monkeypatch.setattr(poller, "FutuGateway", forbidden)
        monkeypatch.setattr(poller, "poll_once", forbidden)
        return lambda fail_once: lambda context: module.ReplacementGateway(context, fail_once), module.SNAPSHOT
    fake_sdk(monkeypatch)
    sdk = sys.modules["futu"]
    class Frame:
        def __init__(self, records): self.records = records
        def to_dict(self, orient):
            assert orient == "records"
            return self.records
    def create(fail_once):
        remaining_failure = fail_once
        def positions(trade, *, acc_id):
            nonlocal remaining_failure
            if remaining_failure:
                remaining_failure = False
                return 1, "fixture failure"
            return 0, Frame([{"code": "HK.fixture", "stock_name": "Fixture", "position_market": "HK", "qty": 2,
                              "cost_price": 4, "nominal_price": 5, "market_val": 10, "pl_val": 2,
                              "pl_ratio": 0.25, "today_pl_val": 1, "currency": "hkd"}] if trade.market == "HK" else [])
        sdk.OpenSecTradeContext.position_list_query = positions
        sdk.OpenSecTradeContext.accinfo_query = lambda trade, **options: (0, Frame([{"cash": 7 if trade.market == "HK" else 3}]))
        return poller.FutuGateway
    return create, module.SNAPSHOT


@pytest.mark.parametrize("fail_once", (False, True))
def test_gateway_preserves_protocol_values_timing_and_failure_recovery(gateway_factory, fail_once):
    create, expected = gateway_factory
    output = io.StringIO()
    intervals = []
    def publisher(context):
        service, _revision = context.capability("desk.identity")
        return poller.LinkSet([], service, stdout=output)
    def wait(interval):
        intervals.append(interval)
        if len(intervals) == 2: raise KeyboardInterrupt
    runtime = poller.create_poller({"ODK_FUTU_CONTROL": "", "FUTU_TRADE_PWD": "fixture", "FUTU_HOST": "fixture-host", "FUTU_INTERVAL": "7", "SERVICE_ID": "fixture-service"},
                                  publisher_factory=publisher, gateway_factory=create(fail_once), wait=wait, clock=lambda: 12.5)
    runtime.run()
    records = [json.loads(line) for line in output.getvalue().splitlines()]
    data = {"v": 1, "service": "fixture-service", "type": "data", "snapshot": {**expected, "updatedAt": 12500}}
    first = {"v": 1, "service": "fixture-service", "type": "error", "code": "poll-failed",
             "message": "Futu holdings unavailable"} if fail_once else data
    assert records == [first, data]
    assert intervals == [7, 7]
    assert all(item["state"] == "stopped" for item in runtime.catalog())


def test_gateway_factory_is_excluded_without_authentication(gateway_factory):
    create, _expected = gateway_factory
    selected = create(False)
    calls = []
    def factory(context):
        calls.append("gateway")
        return selected(context)
    output = io.StringIO()
    def wait(_interval): raise KeyboardInterrupt
    runtime = poller.create_poller({"ODK_FUTU_CONTROL": ""}, gateway_factory=factory,
                                  publisher_factory=lambda context: poller.LinkSet([], "fixture", stdout=output), wait=wait)
    runtime.run()
    assert calls == []
    assert json.loads(output.getvalue()) == {"v": 1, "service": "fixture", "type": "auth-required", "secrets": ["futu-trade-password"]}


def test_gateway_disable_blocks_polling_and_preserves_publisher(gateway_factory):
    create, _expected = gateway_factory
    calls = []
    selected = create(False)
    def factory(context):
        calls.append("gateway")
        return selected(context)
    runtime = poller.create_poller({"ODK_FUTU_CONTROL": "", "FUTU_TRADE_PWD": "fixture"}, gateway_factory=factory,
                                  publisher_factory=lambda context: poller.LinkSet([], "fixture", stdout=io.StringIO()),
                                  disabled=("odk.futu.gateway",))
    states = {item["manifest"]["id"]: item["state"] for item in runtime.start()}
    assert states == {"odk.futu.publisher": "running", "odk.futu.gateway": "disabled", "odk.futu.loop": "blocked", "odk.futu.transport": "running"}
    assert calls == []
    runtime.close()
