"""Explicit hardware acceptance. Opens one selected USB device and sends bounded test requests."""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import time

import serial
from serial.tools import list_ports


def require(condition: bool, reason: str) -> None:
    if not condition:
        raise RuntimeError(reason)


def check_device(serial_number: str, bundle: Path | None = None) -> dict[str, object]:
    plan = json.loads((bundle / "firmware.json").read_text(encoding="utf-8")) if bundle else None
    matches = [p for p in list_ports.comports()
               if p.vid == 0x303A and p.pid == 0x1001 and p.serial_number
               and p.serial_number.lower() == serial_number.lower()]
    if len(matches) != 1:
        raise RuntimeError("Selected USB identity is missing or ambiguous")
    port = serial.Serial(port=None, baudrate=115200, timeout=0.1, write_timeout=1)
    port.dtr = False
    port.rts = False
    port.port = matches[0].device
    with port:
        def request(kind: str, identity: str, *, expect_error: bool = False, **fields: object) -> dict[str, object]:
            record = {"v": 1, "type": kind, "id": identity, **fields}
            port.write(json.dumps(record, separators=(",", ":")).encode() + b"\n")
            deadline = time.monotonic() + 3
            while time.monotonic() < deadline:
                line = port.readline(513)
                if not line:
                    continue
                reply = json.loads(line.decode("utf-8"))
                require(isinstance(reply, dict), "Unexpected firmware reply")
                require(not str(reply.get("id", "")).startswith("discard-"), "Malformed command accepted")
                if reply.get("id") == identity:
                    require(type(reply.get("v")) is int and reply["v"] == 1, "Unexpected protocol version")
                    require(reply.get("type") == ("error" if expect_error else kind),
                            "Unexpected reply type: " + identity)
                    # The firmware omits ok on successful hello and status replies.
                    if expect_error or kind == "ping" or "ok" in reply:
                        require(reply.get("ok") is (not expect_error), "Unexpected command result: " + identity)
                    if not expect_error and kind in ("hello", "status"):
                        require(type(reply.get("peers")) is int and type(reply.get("channel")) is int,
                                "Invalid radio status")
                    return reply
            raise RuntimeError("Firmware reply deadline: " + identity)

        hello = request("hello", "accept-hello")
        require(hello["board"] == "m5stack-nanoc6" and hello["firmware"] == "0.1.0", "Unexpected gateway")
        if bundle:
            require(all(plan[key] and plan[key] == hello.get(key)
                        for key in ("board", "firmware", "sourceRevision")), "Gateway differs from bundle")
        require(hello["radio"] is True, "Radio unavailable")
        require(hello["peers"] == 0, "Acceptance requires an unprovisioned gateway")
        for index in range(10):
            request("ping", "accept-ping-" + str(index))
        invalid = [
            b'x' * 600 + b'{"v":1,"type":"ping","id":"discard-tail"}\n',
            b'{"v":2,"type":"ping","id":"discard-version"}\n',
            b'{"v":1,"type":"ping","id":"discard-utf8","x":"\xff"}\n',
            b'{"v":1,"v":1,"type":"ping","id":"discard-duplicate"}\n',
            b'{"v":1,"type":"ping","id":"discard-nul"}\x00\n',
        ]
        for packet in invalid:
            port.write(packet)
        # Any incorrectly accepted bad request will arrive before this ping reply.
        request("ping", "accept-recovery")
        request("configure", "accept-invalid-config", expect_error=True, channel=99, pmk="bad")
        request("send", "accept-no-peer", expect_error=True, peer="02:11:22:33:44:55", payload="eA==")
        state = request("status", "accept-status")
        require(state["session"] == hello["session"], "Boot session changed")
        require(state["peers"] == 0 and state["channel"] == 1, "Gateway state changed")
        return {"result": "PASS", "board": hello["board"], "firmware": hello["firmware"],
                "sourceRevision": hello.get("sourceRevision"), "bundleChecked": bundle is not None,
                "mac": hello["mac"], "radioInitialized": hello["radio"], "channel": state["channel"],
                "peers": state["peers"], "usbPings": 10, "malformedCases": len(invalid),
                "invalidConfigurationRejected": True, "unconfiguredSendRejected": True}


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--serial-number", required=True)
    parser.add_argument("--bundle", type=Path, help="Compare the gateway with this candidate bundle")
    args = parser.parse_args()
    print(json.dumps(check_device(args.serial_number, args.bundle), separators=(",", ":")))


if __name__ == "__main__":
    main()
