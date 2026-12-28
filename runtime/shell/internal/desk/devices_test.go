package desk

import (
	"reflect"
	"slices"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

const (
	fixtureController = "02:00:00:00:00:01"
	fixtureSpare      = "02:00:00:00:00:02"
)

func fixtureGateway() record {
	return record{"status": "live", "gateway": record{"status": "live", "mac": "02:00:00:00:00:03", "serialNumber": "fixture", "firmware": "v2", "channel": float64(5)},
		"remote": record{"status": "syncing", "mac": "02:00:00:00:00:04"}, "peers": []any{record{"role": "remote", "mac": "02:00:00:00:00:04"}, record{"role": "device", "mac": fixtureController, "status": "stale"}}}
}

func fixtureHydra() record {
	return record{"transport": "esp-now", "status": "live", "peer": fixtureController, "firmware": "v3", "clockValid": false,
		"availablePeers": []any{fixtureController, fixtureSpare},
		"nodes": []any{record{"id": float64(1), "soilPercent": float64(0), "online": true, "stale": false, "status": "dry"},
			record{"id": float64(2), "online": false, "stale": true}},
		"control": record{"available": true, "planSequence": record{"available": true}, "lease": record{"active": false}}}
}

type deviceCall struct {
	method  string
	request record
	done    func(any, error)
}

type deviceTest struct {
	*ui.Tester
	t              *testing.T
	d              *Desk
	mounted        *ui.Signal[bool]
	gateway, hydra record
	calls          []deviceCall
}

func deviceHarness(t *testing.T, width, height float32) *deviceTest {
	t.Helper()
	f := &deviceTest{t: t, gateway: fixtureGateway(), hydra: fixtureHydra(), mounted: ui.NewSignal(true)}
	f.d = New(Options{StateDir: t.TempDir(), Send: func(method string, args []any, done func(any, error)) {
		if method == "odk-camera-status" && len(args) == 0 {
			done(record{"present": false}, nil)
			return
		}
		if method != "odk-device-gateway" && method != "odk-hydra-device" || len(args) != 1 {
			t.Fatalf("unexpected device request %q %#v", method, args)
		}
		request := object(args[0])
		f.calls = append(f.calls, deviceCall{method, request, done})
		switch request.text("type") {
		case "control-visibility":
			done(record{"ok": true}, nil)
		case "status":
			if method == "odk-device-gateway" {
				done(f.gateway, nil)
			} else {
				done(f.hydra, nil)
			}
		}
	}})
	f.d.online.Set(true)
	f.d.app.Set("devices")
	f.d.readings["devices"].data.Set(f.gateway)
	f.d.readings["hydra-device"].data.Set(f.hydra)
	f.Tester = ui.NewTester(func() { ui.Column().Style(whole, stack).Children(func() { ui.Show(f.mounted, f.d.deviceApp) }) }, width, height)
	t.Cleanup(func() {
		f.Close()
		if u := slices.Concat(f.Untracked(), f.OwnedWrites(), f.StoreWrites(), f.StaticEffects()); len(u) > 0 {
			t.Errorf("reactive errors %v", u[:min(8, len(u))])
		}
	})
	return f
}
func (f *deviceTest) messages(want ...string) {
	f.t.Helper()
	for _, text := range want {
		if !f.HasText(text) {
			f.t.Fatalf("missing %q in %q", text, f.Texts())
		}
	}
}
func (f *deviceTest) absent(want ...string) {
	f.t.Helper()
	for _, text := range want {
		if f.HasText(text) {
			f.t.Fatalf("unexpected %q in %q", text, f.Texts())
		}
	}
}
func (f *deviceTest) click(label string) {
	f.t.Helper()
	if panel, ok := f.Find("Device management"); ok && label != "Refresh" {
		if target, ok := f.Find(label); ok && (target.Y < panel.Y || target.Y+target.H > panel.Y+panel.H) {
			f.Scroll(panel.Center(), 0, target.Center().Y-panel.Center().Y)
			f.Frame()
		}
	}
	if err := f.Click(label); err != nil {
		f.t.Fatalf("click %q failed %v in %q", label, err, f.Texts())
	}
}
func (f *deviceTest) sent(kind string) []deviceCall {
	var out []deviceCall
	for _, c := range f.calls {
		if c.request.text("type") == kind {
			out = append(out, c)
		}
	}
	return out
}
func (f *deviceTest) request(n int, want record) deviceCall {
	f.t.Helper()
	kind := want.text("type")
	calls := f.sent(kind)
	if len(calls) <= n {
		f.t.Fatalf("missing device command %s[%d], got %q", kind, n, f.Texts())
	}
	got := calls[n]
	method := "odk-hydra-device"
	if kind == "ping" {
		method = "odk-device-gateway"
	}
	if got.method != method || !reflect.DeepEqual(got.request, want) {
		f.t.Fatalf("command %s[%d] %s %#v, want %s %#v", kind, n, got.method, got.request, method, want)
	}
	return got
}
func (f *deviceTest) update(value record) {
	f.hydra = value
	f.d.readings["hydra-device"].data.Set(f.hydra)
	f.Frame()
}

func TestDevicesGatewayAndTelemetry(t *testing.T) {
	f := deviceHarness(t, 620, 720)
	f.messages("NanoC6 connected", "S3 synchronizing", "No recent packets", "02:00:00:00:00:01", "0% soil", "Offline", "Not set")
	f.click("Check gateway")
	ping := f.request(0, record{"type": "ping"})
	f.gateway = record{"status": "disconnected"}
	f.d.readings["devices"].data.Set(f.gateway)
	f.Frame()
	ping.done(record{"ok": true}, nil)
	f.Frame()
	f.messages("Bridge disconnected")
	f.absent("Gateway reply received")
	f.gateway = fixtureGateway()
	f.click("Refresh")
	f.click("Check gateway")
	f.request(1, record{"type": "ping"}).done(record{"ok": true}, nil)
	f.Frame()
	f.messages("Gateway reply received")
}

func TestDevicesPresenceAndInvalidation(t *testing.T) {
	f := deviceHarness(t, 620, 720)
	f.request(0, record{"type": "control-visibility", "visible": true})
	f.Advance(500 * time.Millisecond)
	f.request(1, record{"type": "control-visibility", "visible": true})
	f.click("Review watering")
	delayed := f.request(0, record{"type": "prepare-water", "node": 1, "durationMs": 5000})
	f.SetWindowActive(false)
	f.Frame()
	f.request(2, record{"type": "control-visibility", "visible": false})
	f.Advance(2 * time.Second)
	if len(f.sent("control-visibility")) != 3 {
		t.Fatal("background heartbeat still active")
	}
	delayed.done(record{"ok": true, "token": "example-token", "expiresInMs": float64(30000), "summary": record{"action": "water", "node": float64(1), "durationMs": float64(5000)}}, nil)
	f.Frame()
	f.absent("Confirm Hydra action", "example-token")
	f.SetWindowActive(true)
	f.Frame()
	f.request(3, record{"type": "control-visibility", "visible": true})
	f.mounted.Set(false)
	f.Frame()
	f.request(4, record{"type": "control-visibility", "visible": false})
	if len(f.sent("confirm")) != 0 {
		t.Fatal("late acknowledgement became a command")
	}
}

func (f *deviceTest) prepare(req deviceCall, summary record, deadline float64) {
	f.t.Helper()
	status := fixtureHydra()
	pending := record{"token": "example-token", "expiresInMs": deadline, "summary": summary}
	status.obj("control")["pending"] = pending
	f.hydra = status
	req.done(record{"ok": true, "token": "example-token", "expiresInMs": deadline, "summary": summary}, nil)
	f.Frame()
	f.absent("example-token")
}

func TestDevicesTokenAndOutcome(t *testing.T) {
	f := deviceHarness(t, 620, 720)
	f.click("Review watering")
	request := f.request(0, record{"type": "prepare-water", "node": 1, "durationMs": 5000})
	f.prepare(request, record{"action": "water", "node": float64(1), "durationMs": float64(5000)}, 30000)
	f.messages("Confirm Hydra action", "Water Plant 1 for 5 seconds.", "Confirmation expires")
	if len(f.sent("confirm")) != 0 {
		t.Fatal("review sent a command")
	}
	f.click("Confirm")
	confirm := f.request(0, record{"type": "confirm", "token": "example-token"})
	f.absent("Confirm Hydra action", "example-token")
	f.hydra = fixtureHydra()
	f.hydra.obj("control")["result"] = record{"state": "awaiting-ack", "commandId": "first"}
	confirm.done(record{"ok": true, "state": "awaiting-ack", "commandId": "first"}, nil)
	f.Frame()
	f.messages("Waiting for the controller")
	update := fixtureHydra()
	update.obj("control")["result"] = record{"state": "accepted-main", "commandId": "first"}
	update.obj("control")["lease"] = record{"active": true, "remainingMs": float64(3400)}
	f.update(update)
	f.messages("Controller accepted", "Pump operation is not confirmed")
	f.Advance(2 * time.Second)
	if len(f.sent("confirm")) != 1 {
		t.Fatal("a confirmation was repeated")
	}
}

func (f *deviceTest) choose(field, option string) {
	f.t.Helper()
	f.click(field)
	if err := f.Click(option); err != nil {
		f.t.Fatalf("menu %s option %s failed %v %q", field, option, err, f.Texts())
	}
}
func (f *deviceTest) replace(label, text string) {
	f.t.Helper()
	f.click(label)
	f.Key(0, ui.KeyEnd)
	for i := 0; i < 4; i++ {
		f.Key(0, ui.KeyBackspace)
	}
	f.Type(text)
}
func (f *deviceTest) disabled(label string) bool {
	f.t.Helper()
	for _, field := range f.AccessAll() {
		if field.Name == label {
			return field.Disabled
		}
	}
	f.t.Fatalf("missing accessible control %s in %q", label, f.Texts())
	return false
}

func TestDevicesControllerAssociation(t *testing.T) {
	f := deviceHarness(t, 620, 720)
	f.choose("Hydra controller", fixtureSpare)
	f.click("Use for Hydra")
	cancel := f.request(0, record{"type": "cancel"})
	if len(f.sent("bind")) != 0 {
		t.Fatal("associated before cancelling old control")
	}
	changed := fixtureHydra()
	changed["availablePeers"] = []any{fixtureController}
	f.update(changed)
	cancel.done(record{"ok": true}, nil)
	f.Frame()
	f.messages("Association unchanged")
	if len(f.sent("bind")) != 0 {
		t.Fatal("bound a controller that disappeared")
	}
	f.update(fixtureHydra())
	f.choose("Hydra controller", fixtureSpare)
	f.click("Use for Hydra")
	f.request(1, record{"type": "cancel"}).done(record{"ok": true}, nil)
	f.hydra = fixtureHydra()
	f.hydra["peer"] = fixtureSpare
	f.request(0, record{"type": "bind", "peer": fixtureSpare}).done(record{"ok": true}, nil)
	f.Frame()
	f.messages("Hydra association saved.")
	f.click("Remove association")
	f.request(2, record{"type": "cancel"}).done(record{"ok": true}, nil)
	f.hydra = record{"status": "unconfigured", "availablePeers": []any{fixtureSpare}}
	f.request(0, record{"type": "unbind"}).done(record{"ok": true}, nil)
	f.Frame()
	f.messages("Hydra association removed.", "Select a paired Hydra controller.")
	if !f.disabled("Review watering") {
		t.Fatal("unbound device controls are still active")
	}
}

func TestDevicesReviewAndCancelStop(t *testing.T) {
	f := deviceHarness(t, 560, 720)
	f.choose("Select plant", "Plant 4")
	f.click("Review stop")
	r := f.request(0, record{"type": "prepare-stop", "node": 4})
	f.prepare(r, record{"action": "stop", "node": float64(4)}, 30000)
	f.messages("Release desktop watering for Plant 4", "Physical watering is independent")
	f.click("Cancel")
	f.hydra = fixtureHydra()
	f.request(0, record{"type": "cancel"}).done(record{"ok": true}, nil)
	f.Frame()
	f.absent("Confirm Hydra action")
	f.messages("Confirmation cancelled.", "Pump stop is not confirmed.")
	if len(f.sent("confirm")) != 0 {
		t.Fatal("cancel sent a confirmation")
	}
}

func TestDevicesExpiryAndMismatch(t *testing.T) {
	for _, scenario := range []string{"expires", "token", "malformed", "peer", "key", "offline", "gateway", "visibility", "appearance", "hidden"} {
		t.Run(scenario, func(t *testing.T) {
			f := deviceHarness(t, 620, 720)
			f.click("Review watering")
			req := f.request(0, record{"type": "prepare-water", "node": 1, "durationMs": 5000})
			summary := record{"action": "water", "node": float64(1), "durationMs": float64(5000)}
			if scenario == "malformed" {
				summary["node"] = float64(2)
			}
			f.prepare(req, summary, 500)
			if scenario != "malformed" {
				f.messages("Confirm Hydra action")
			}
			switch scenario {
			case "expires":
				f.Advance(500 * time.Millisecond)
			case "token":
				changed := fixtureHydra()
				changed.obj("control")["pending"] = record{"token": "replacement-token", "expiresInMs": float64(30000), "summary": summary}
				f.update(changed)
			case "peer":
				changed := fixtureHydra()
				changed["peer"] = fixtureSpare
				f.update(changed)
			case "key":
				changed := fixtureHydra()
				changed["control"] = record{"available": false, "reason": "key-unavailable"}
				f.update(changed)
				f.messages("Remote control is not configured", "0% soil")
			case "offline":
				f.d.online.Set(false)
			case "gateway":
				f.d.readings["devices"].data.Set(record{"status": "disconnected"})
			case "visibility":
				f.SetWindowActive(false)
			case "appearance":
				f.d.picker.Set(true)
			case "hidden":
				f.SetWindowHidden(true)
			}
			f.Frame()
			f.absent("Confirm Hydra action", "example-token")
			if len(f.sent("confirm")) != 0 {
				t.Fatal("a revoked review was sent")
			}
		})
	}
}

func TestDevicesPlanAndPause(t *testing.T) {
	f := deviceHarness(t, 640, 700)
	f.choose("Select plant", "Plant 3")
	f.click("Four-hour plan")
	f.choose("Select season", "Autumn")
	f.choose("Entry 1 watering intent", "Deep soak")
	f.choose("Entry 1 day or night", "Night")
	f.click("Add entry")
	f.click("Review plan")
	entries := []any{record{"offsetMinutes": 0, "intent": 4, "night": true}, record{"offsetMinutes": 60, "intent": 3, "night": false}}
	req := f.request(0, record{"type": "prepare-plan", "node": 3, "season": 2, "entries": entries})
	f.prepare(req, record{"action": "plan", "node": float64(3), "season": float64(2), "entries": entries, "windowSeq": float64(8)}, 30000)
	f.messages("Replace the four-hour plan for Plant 3", "Autumn", "After 0 min · Deep soak · Night", "After 60 min · Standard · Day")
	changed := fixtureHydra()
	changed.obj("control")["pending"] = record{"token": "example-token", "expiresInMs": float64(30000), "summary": record{"action": "plan", "node": float64(3), "season": float64(2), "entries": entries, "windowSeq": float64(9)}}
	f.update(changed)
	f.absent("Confirm Hydra action")
	f.click("Review routine pause")
	pause := f.request(1, record{"type": "prepare-plan", "node": 3, "season": 2, "entries": []any{}})
	f.prepare(pause, record{"action": "plan", "node": float64(3), "season": float64(2), "entries": []any{}, "windowSeq": float64(10)}, 30000)
	f.messages("Pause routine watering for Plant 3", "Critical dry protection stays active")
	changed = fixtureHydra()
	changed.obj("control")["planSequence"] = record{"available": false}
	f.update(changed)
	f.absent("Confirm Hydra action")
	if !f.disabled("Review plan") || !f.disabled("Review routine pause") {
		t.Fatal("unsupported plan control stayed enabled")
	}
}

func TestDevicesValidationAndBoundedPlan(t *testing.T) {
	f := deviceHarness(t, 640, 660)
	f.replace("Duration in seconds", "31")
	f.click("Review watering")
	f.messages("1 to 30 whole seconds")
	if len(f.sent("prepare-water")) != 0 {
		t.Fatal("duration limit not enforced")
	}
	f.click("Four-hour plan")
	f.click("Add entry")
	f.click("Add entry")
	f.click("Add entry")
	if !f.disabled("Add entry") {
		t.Fatal("plan exceeded four entries")
	}
	f.replace("Entry 4 minutes", "120")
	f.click("Review plan")
	f.messages("Use increasing offsets")
	if len(f.sent("prepare-plan")) != 0 {
		t.Fatal("duplicate offset was accepted")
	}
	f.click("Remove Entry 3")
	f.click("Review plan")
	entries := []any{
		record{"offsetMinutes": 0, "intent": 3, "night": false},
		record{"offsetMinutes": 60, "intent": 3, "night": false},
		record{"offsetMinutes": 120, "intent": 3, "night": false},
	}
	f.request(0, record{"type": "prepare-plan", "node": 1, "season": 1, "entries": entries})
}

func TestDevicesCompactControls(t *testing.T) {
	for _, w := range []float32{264, 320, 620, 1024} {
		f := deviceHarness(t, w, 420)
		f.SetDark(w == 264 || w == 620)
		f.click("Four-hour plan")
		for _, label := range []string{"Refresh", "Check gateway", "Hydra controller", "Use for Hydra", "Remove association", "Review watering", "Review stop",
			"Duration in seconds", "Add entry", "Review plan", "Review routine pause", "Entry 1 watering intent", "Entry 1 day or night", "Remove Entry 1"} {
			b, ok := f.Find(label)
			if !ok || b.X < 0 || b.X+b.W > w+1 || b.H < 44 {
				t.Errorf("width %.0f, %s outside panel %+v", w, label, b)
			}
		}
		f.click("Review watering")
		r := f.request(0, record{"type": "prepare-water", "node": 1, "durationMs": 5000})
		f.prepare(r, record{"action": "water", "node": float64(1), "durationMs": float64(5000)}, 30000)
		f.click("Cancel")
		f.request(0, record{"type": "cancel"})
	}
}
