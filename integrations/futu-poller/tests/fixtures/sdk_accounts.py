"""Run the locked SDK's account selection and protobuf conversion without OpenD."""
from pathlib import Path
import sys
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
import poller
from futu import Currency, OpenSecTradeContext, SecurityFirm, TrdEnv, TrdMarket
from futu.common.open_context_base import OpenContextBase
from futu.common.pb import Trd_Common_pb2, Trd_GetAccList_pb2, Trd_GetFunds_pb2, Trd_GetPositionList_pb2
from futu.trade.trade_query import AccInfoQuery, GetAccountList, PositionListQuery


def accounts(*entries):
    reply = Trd_GetAccList_pb2.Response(retType=0)
    for identity, markets in [(1, ("HK", "US")), *entries]:
        row = reply.s2c.accList.add()
        row.accID = identity
        row.trdEnv = TrdEnv.to_number(TrdEnv.SIMULATE if identity == 1 else TrdEnv.REAL)[1]
        row.securityFirm = SecurityFirm.to_number(SecurityFirm.FUTUSECURITIES)[1]
        row.trdMarketAuthList.extend(TrdMarket.to_number(m)[1] for m in markets)
    return reply


class OfflineTrade(OpenSecTradeContext):
    def get_login_user_id(self): return 1
    def get_sync_conn_id(self): return 1

    def _get_sync_query_processor(self, pack, unpack):
        def query(**params):
            if unpack.__self__ == GetAccountList:
                return unpack(next(self.lists, self.default))
            identity = int(params["acc_id"])
            if unpack.__self__ == AccInfoQuery:
                self.queries.append(("cash", identity, params["trd_market"], params["currency"]))
                reply = Trd_GetFunds_pb2.Response(retType=0)
                reply.s2c.funds.cash = 123
                reply.s2c.funds.currency = Currency.to_number("HKD")[1]
                return unpack(reply)
            assert unpack.__self__ == PositionListQuery
            self.queries.append(("positions", identity, params["trd_mkt"], params["currency"]))
            reply = Trd_GetPositionList_pb2.Response(retType=0)
            for market in self.holdings:
                row = reply.s2c.positionList.add()
                row.accID, row.positionID = identity, identity + 100000
                row.code, row.qty, row.val = "FIXTURE", 2, 20
                row.price = float("inf") if self.invalid else 10
                row.secMarket = getattr(Trd_Common_pb2, "TrdSecMarket_" + market)
                row.trdMarket = TrdMarket.to_number(market)[1]
                row.currency = Currency.to_number("HKD" if market == "HK" else "USD")[1]
            return unpack(reply)
        return query


def check(case):
    shared = (42001, ("HK", "US"))
    separate = (42002, ("HK",))
    queries = []

    def trade(market, *entries, holdings=("HK",), first=None, invalid=False):
        with patch.object(OpenContextBase, "__init__", return_value=None):
            ctx = OfflineTrade(filter_trdmarket=market, security_firm=SecurityFirm.FUTUSECURITIES)
        ctx.queries, ctx.default, ctx.lists = queries, accounts(*entries), iter([first] if first else [])
        ctx.holdings, ctx.invalid = holdings, invalid
        return ctx

    if case == "shared":
        contexts = [trade(m, shared, holdings=("HK", "US")) for m in ("HK", "US")]
    elif case == "markets":
        contexts = [trade("HK", shared), trade("US", (42001, ("US", "HK")), holdings=("US",))]
    elif case == "reordered":
        contexts = [trade("HK", separate, shared, first=accounts(shared, separate))]
    elif case == "missing":
        contexts = [trade("HK")]
    else:
        contexts = [trade("HK", separate, shared), trade("US", separate, shared, invalid=case == "invalid")]
    try:
        snapshot = poller.poll_once(contexts)
    except (RuntimeError, ValueError) as error:
        assert case in ("invalid", "missing") and poller.gateway_error(error)["code"] == "poll-failed"
        return
    assert case not in ("invalid", "missing")
    if case in ("shared", "reordered"):
        assert queries == [("positions", 42001, "HK", "USD"), ("cash", 42001, "HK", "HKD")]
    assert snapshot["totals"]["cash"] == (123 if case in ("shared", "reordered") else 246)
    if case in ("shared", "markets"):
        assert [row["market"] for row in snapshot["positions"]] == ["HK", "US"]
        assert [row["currency"] for row in snapshot["positions"]] == ["HKD", "USD"]
        assert snapshot["totals"]["marketVal"] is None
    else:
        assert snapshot["totals"]["marketVal"] == (20 if case == "reordered" else 40)
    payload = poller.frame(snapshot)
    assert all(key not in payload for key in (b"acc_id", b"position_id", b"42001", b"42002"))


if __name__ == "__main__":
    with patch("socket.socket.connect", side_effect=AssertionError("offline test")):
        check(sys.argv[1])
