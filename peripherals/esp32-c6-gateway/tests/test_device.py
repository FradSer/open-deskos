"""Check the gateway and acceptance tools without ESP-IDF or a serial device."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import MagicMock, patch


ROOT = Path(__file__).resolve().parents[1]


class FirmwareTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.work = Path(directory.name)

    def run_fixture(self, name, *extra):
        binary = self.work / name
        subprocess.run(["cc", "-std=c11", "-Wall", "-Wextra", "-Werror", "-I", ROOT / "main",
                        ROOT / "main/gateway_line.c", ROOT / "tests" / f"{name}_test.c", *extra, "-o", binary], check=True)
        subprocess.run([binary], timeout=5, check=True)

    def test_line_parser(self):
        self.run_fixture("line")

    def test_reconfigure_recovers_from_driver_errors(self):
        cjson = ROOT.parents[1] / "research/esp32-p4-c6-deskos/firmware/tests/host/vendor/cjson"
        source = (ROOT / "main/gateway.c").read_text()
        commands = source[source.index("#define RADIO_LIMIT"):source.index("void app_main")]
        (self.work / "gateway_commands.h").write_text(commands)
        vendor = self.work / "cjson.o"
        subprocess.run(["cc", "-std=c11", "-Wno-deprecated-declarations", "-c", cjson / "cJSON.c", "-o", vendor], check=True)
        self.run_fixture("radio", "-I", self.work, "-I", cjson, vendor)

    def test_bundle(self):
        subprocess.run(["node", "--test", ROOT / "tests/bundle.test.mjs"], check=True)


class DeviceTest(unittest.TestCase):
    def setUp(self):
        device = SimpleNamespace(vid=0x303A, pid=0x1001, serial_number="test", device="fixture")
        serial = MagicMock()
        serial.tools.list_ports.comports.return_value = [device]
        port = serial.Serial.return_value
        port.__enter__.return_value = port
        self.replies = []
        self.sent = []
        self.overrides = {}
        self.status = dict(board="m5stack-nanoc6", firmware="0.1.0", sourceRevision="test-build",
                           radio=True, channel=1, peers=0, session="session", mac="fixture")
        port.write.side_effect = self.request
        port.readline.side_effect = lambda _: self.replies.pop(0)
        tool = ROOT / "tools/check-device.py"
        scope = {"__name__": "device_test"}
        with patch.dict(sys.modules, {"serial": serial, "serial.tools": serial.tools}):
            exec(compile(tool.read_bytes(), str(tool), "exec", optimize=2), scope)
        self.check = scope["check_device"]

    def request(self, data):
        if b"discard-" in data:
            return
        request = json.loads(data)
        self.sent.append(request["id"])
        reply = {key: request[key] for key in ("v", "id", "type")}
        if request["type"] in ("hello", "status"):
            reply.update(self.status)
        elif request["type"] == "ping":
            reply["ok"] = True
        else:
            reply.update(type="error", ok=False)
        reply.update(self.overrides.get(request["id"], {}))
        self.replies.append(json.dumps(reply).encode() + b"\n")

    def test_optimized_interpreter_runs_every_check(self):
        result = self.check("test")
        self.assertEqual(result["usbPings"], 10)
        self.assertEqual(len([key for key in self.sent if key.startswith("accept-ping-")]), 10)
        self.assertIn("accept-invalid-config", self.sent)
        self.assertIn("accept-no-peer", self.sent)

    def test_conflicting_replies_stop_acceptance(self):
        for identity, fields in (
            ("accept-hello", {"type": "error", "ok": True}),
            ("accept-hello", {"v": True}),
            ("accept-hello", {"peers": False}),
            ("accept-ping-0", {"type": "error"}),
            ("accept-recovery", {"type": "hello"}),
            ("accept-invalid-config", {"ok": True}),
            ("accept-no-peer", {"ok": 0}),
            ("accept-status", {"type": "hello"}),
            ("accept-status", {"ok": False}),
            ("accept-status", {"channel": True}),
        ):
            with self.subTest(identity=identity, fields=fields):
                self.sent.clear()
                self.overrides = {identity: fields}
                with self.assertRaises(RuntimeError):
                    self.check("test")
                self.assertEqual(self.sent[-1], identity)

    def test_stop_before_tests_on_wrong_candidate(self):
        with tempfile.TemporaryDirectory() as directory:
            bundle = Path(directory)
            for mismatch in ({"firmware": "0.0.1"}, {"sourceRevision": "other"}):
                with self.subTest(mismatch=mismatch):
                    self.sent.clear()
                    (bundle / "firmware.json").write_text(json.dumps({**self.status, **mismatch}))
                    with self.assertRaises(RuntimeError):
                        self.check("test", bundle)
                    self.assertEqual(self.sent, ["accept-hello"])

    def test_stop_before_tests_on_provisioned_gateway(self):
        self.status["peers"] = 1
        with self.assertRaises(RuntimeError):
            self.check("test")
        self.assertEqual(self.sent, ["accept-hello"])
