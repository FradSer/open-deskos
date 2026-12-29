package desk

import (
	"bytes"
	"encoding/json"
	"fmt"
	"math"
	"slices"
	"strconv"
	"strings"
	"time"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// A review belongs to this mounted, active Devices view only. The host owns
// the controller, its credentials, the command sequence and the final check.
type devicePanel struct {
	*Desk
	ctx                                      *ui.Context
	active                                   ui.Reader[bool]
	presence, pinging, managing, sending     ui.Signal[bool]
	peer                                     ui.Signal[string]
	plant, duration, season                  *ui.Signal[string]
	entries                                  *ui.Signal[[]*planEntry]
	showPlan                                 ui.Signal[bool]
	gatewayNote, associationNote, actionNote ui.Signal[string]
	review                                   ui.Signal[*hydraReview]
	seconds, leaseSeconds                    ui.Signal[int]
	leaseUntil                               time.Time
	generation, actionVersion, pingVersion   uint64
}

type hydraReview struct {
	token, peer, summary string
	sequence             float64
	until                time.Time
	request              record
}

type planEntry struct {
	minutes, intent, period *ui.Signal[string]
}

var (
	seasons = []string{"Spring", "Summer", "Autumn", "Winter"}
	intents = []string{"Top up", "Standard", "Deep soak"}
)

func (d *Desk) remoteStatus() string {
	if d.online.Get() {
		switch d.remote.Get() {
		case "usb":
			return "Remote USB"
		case "wireless":
			return "Remote wireless"
		case "syncing":
			return "Remote synchronizing"
		case "disconnected":
			return "Remote disconnected"
		}
	}
	return "Remote unavailable"
}

func (d *Desk) cameraStatus() string {
	if present, ok := d.readings["camera"].data.Get()["present"].(bool); ok {
		if present {
			return "P4 camera detected"
		}
		return "P4 camera not detected"
	}
	return "P4 camera unavailable"
}

func (d *Desk) peripheralsButton() {
	ui.Button("").Label("Devices").
		Tooltip(func() string { return d.remoteStatus() + " · " + d.cameraStatus() }).
		OnClick(func() { d.open("devices") }).Style(row, s.Height(44), s.PaddingX(8)).Children(func() {
		ui.DynamicOn(func() s.Color {
			switch d.remote.Get() {
			case "usb", "wireless":
				return s.Palette.Success
			case "syncing":
				return s.Palette.Accent
			default:
				return s.Palette.TextMuted
			}
		}, func(color s.Color) { d.drawIcon("server", "", 20, color) })
		ui.DynamicOn(func() s.Color {
			if d.readings["camera"].data.Get().flag("present") {
				return s.Palette.Success
			}
			return s.Palette.TextMuted
		}, func(color s.Color) { d.drawIcon("camera", "", 20, color) })
	})
}

func (d *Desk) deviceApp() {
	ctx := ui.Current()
	p := &devicePanel{Desk: d, ctx: ctx, active: ctx.WindowActive()}
	p.plant = ui.NewSignal("Plant 1")
	p.duration = ui.NewSignal("5")
	p.season = ui.NewSignal("Summer")
	p.entries = ui.NewSignalFunc([]*planEntry{newPlanEntry(0)}, slices.Equal)
	ui.Watch(p.shown, func(on, _ bool) {
		if on {
			p.refresh("camera", false)
			p.beginPresence()
		}
	})
	ui.WatchFunc(p.hydra, p.hydraChanged, nil)
	ui.Watch(p.review.Get, func(review, _ *hydraReview) {
		if review != nil {
			ui.OnCleanup(ctx.After(max(0, review.until.Sub(ctx.Now())), func() {
				if p.review.Peek() == review {
					p.updateCountdown(ctx.Now())
				}
			}))
		}
	})
	ui.Watch(func() string {
		if g := p.gateway(); gatewayLive(g) {
			return g.obj("gateway").text("mac")
		}
		return ""
	}, func(mac, previous string) {
		p.pingVersion++
		p.pinging.Set(false)
		p.gatewayNote.Set("")
		if previous != "" && previous != mac {
			p.invalidateControl(true)
		}
	})
	ui.Row().Style(splitRow).Children(func() {
		d.title("Devices")
		deviceButton("Refresh", func() {
			d.refresh("camera", true)
			d.refresh("devices", true)
			d.refresh("hydra-device", true)
		}).
			Disabled(func() bool {
				return !p.shown() || p.pinging.Get() || d.readings["devices"].busy.Get() || d.readings["hydra-device"].busy.Get()
			})
	})
	ui.ScrollView().Style(stack, grow, s.Padding(4)).Label("Device management").Children(func() {
		p.section("Peripherals")
		ui.Text(d.remoteStatus).Role(ui.RoleStatus)
		ui.Text(d.cameraStatus).Role(ui.RoleStatus)
		deviceStatus(func() string {
			if at := stamp(d.readings["camera"].data.Get()["capturedAt"]); !at.IsZero() {
				return "Cached frame · " + at.Format("2006-01-02 15:04")
			}
			return ""
		})
		p.gatewayView()
		p.hydraView()
		p.controlView()
	})
}

func deviceButton(label string, click func()) ui.Element {
	return ui.Button(label).Style(s.MinHeight(44), s.MaxWidth(s.Fill)).OnClick(click)
}
func deviceStatus(status func() string) {
	ui.Show(func() bool { return status() != "" }, func() { ui.Text(status).Style(muted).Role(ui.RoleStatus) })
}
func (p *devicePanel) gateway() record { return p.readings["devices"].data.Get() }
func (p *devicePanel) hydra() record   { return p.readings["hydra-device"].data.Get() }
func (p *devicePanel) shown() bool {
	return !p.Mobile && p.online.Get() && p.app.Get() == "devices" && !p.picker.Get() && p.active.Get() && !p.ctx.WindowHidden().Get()
}
func (p *devicePanel) call(request record, done func(record, error)) {
	version := p.generation
	p.send("odk-hydra-device", []any{request}, func(v any, err error) {
		if p.generation == version && p.shown() {
			done(object(v), err)
		}
	})
}

// The resident times out after one second without presence. Invalidate local
// reviews on the same boundary, including after a suspended UI thread.
func (p *devicePanel) beginPresence() {
	p.generation++
	var beat uint64
	var last time.Time
	var timer func()
	var pulse func()
	pulse = func() {
		if !p.shown() {
			return
		}
		now := p.ctx.Now()
		if !last.IsZero() && now.Sub(last) >= time.Second {
			p.presence.Set(false)
			p.invalidateControl(false)
		}
		p.updateCountdown(now)
		beat++
		current := beat
		p.call(record{"type": "control-visibility", "visible": true}, func(r record, err error) {
			if current != beat {
				return
			}
			if err != nil || !r.flag("ok") {
				p.presence.Set(false)
				p.invalidateControl(false)
				return
			}
			last = p.ctx.Now()
			if !p.presence.Peek() {
				p.presence.Set(true)
				p.refresh("hydra-device", true)
			}
		})
		timer = p.ctx.After(500*time.Millisecond, pulse)
	}
	pulse()
	ui.OnCleanup(func() {
		if timer != nil {
			timer()
		}
		p.generation++
		p.pingVersion++
		p.presence.Set(false)
		p.pinging.Set(false)
		p.managing.Set(false)
		p.invalidateControl(false)
		p.send("odk-hydra-device", []any{record{"type": "control-visibility", "visible": false}}, nil)
	})
}

func gatewayLive(g record) bool {
	return g.text("status") == "live" && g.obj("gateway").text("status") == "live"
}

func (p *devicePanel) ping() {
	if !p.shown() || p.pinging.Peek() || !gatewayLive(p.gateway()) {
		return
	}
	p.pinging.Set(true)
	p.gatewayNote.Set("Checking gateway…")
	p.pingVersion++
	version := p.pingVersion
	p.send("odk-device-gateway", []any{record{"type": "ping"}}, func(reply any, err error) {
		if version != p.pingVersion || !p.shown() || !gatewayLive(p.gateway()) {
			return
		}
		p.pinging.Set(false)
		if err == nil && object(reply).flag("ok") {
			p.gatewayNote.Set("Gateway reply received.")
		} else {
			p.gatewayNote.Set("No gateway reply. Check the connection, then refresh.")
		}
	})
}

func (p *devicePanel) gatewayView() {
	p.section("NanoC6 gateway")
	ui.DynamicOnFunc(p.gateway, func(r record) {
		if !gatewayLive(r) {
			message := map[string]string{"unconfigured": "Select a NanoC6 gateway in Bridge, then refresh.", "disconnected": "Bridge disconnected. Check the Bridge service, then refresh."}[r.text("status")]
			if r == nil && p.online.Peek() {
				message = "Checking Bridge…"
			}
			ui.Text(first(message, "Gateway unavailable. Check Bridge and the NanoC6 connection.")).Role(ui.RoleStatus)
			p.hint("S3 gateway status unavailable.")
			return
		}
		ui.Text("NanoC6 connected through Bridge.").Role(ui.RoleStatus)
		g := r.obj("gateway")
		p.pair("Gateway", "M5Stack NanoC6")
		p.pair("USB identity", g.text("serialNumber"))
		p.pair("MAC address", g.text("mac"))
		p.pair("Firmware", g.text("firmware"))
		p.pair("Radio channel", measurement(g["channel"], 0, ""))
		peers := r.rows("peers")
		p.pair("Paired devices", strconv.Itoa(len(peers)))
		remote := r.obj("remote")
		state := map[string]string{"ready": "S3 ready. Desktop state acknowledged.", "syncing": "S3 synchronizing. Waiting for desktop state acknowledgement."}[remote.text("status")]
		if state == "" && remote.text("mac") == "" {
			state = "S3 not configured."
		}
		ui.Text(first(state, "S3 disconnected from this gateway.")).Role(ui.RoleStatus)
		for _, peer := range peers[:min(7, len(peers))] {
			if peer.text("role") == "remote" {
				p.pair("S3 Remote", peer.text("mac"))
				continue
			}
			p.pair("ESP-NOW device", peer.text("mac"))
			state := "Paired. No packet received."
			if peer.text("status") == "stale" {
				state = "Paired. No recent packets."
			} else if peer["lastSeen"] != nil {
				state = "Paired. Packet received."
			}
			p.pair("Device state", state)
		}
	}, nil)
	deviceButton("Check gateway", p.ping).Disabled(func() bool { return !p.shown() || p.pinging.Get() || !gatewayLive(p.gateway()) })
	deviceStatus(p.gatewayNote.Get)
}

func pairedControllers(r record) []string {
	var choices []string
	for _, raw := range asArray(r["availablePeers"]) {
		if peer := stringOf(raw); peer != "" && !slices.Contains(choices, peer) {
			choices = append(choices, peer)
			if len(choices) == 7 {
				break
			}
		}
	}
	return choices
}

func (p *devicePanel) hydraView() {
	p.section("Hydra")
	ui.DynamicOnFunc(p.hydra, func(r record) {
		summary := map[string]string{"unconfigured": "Select a paired Hydra controller.", "unavailable": "Hydra unavailable. Check the controller and gateway.", "syncing": "Waiting for Hydra telemetry.", "live": "Hydra connected through ESP-NOW."}[r.text("status")]
		if r == nil && p.online.Peek() {
			summary = "Checking Hydra…"
		}
		ui.Text(first(summary, "Hydra management unavailable.")).Role(ui.RoleStatus)
		if peer := r.text("peer"); peer != "" {
			p.pair("Controller", peer)
		}
		if version := r.text("firmware"); version != "" {
			p.pair("Firmware", version)
		}
		if clock, ok := r["clockValid"].(bool); ok {
			label := "Not set"
			if clock {
				label = "Available"
			}
			p.pair("Controller clock", label)
		}
		nodes := r.rows("nodes")
		for _, n := range nodes[:min(6, len(nodes))] {
			soil := "Soil unavailable"
			if v, ok := numeric(n["soilPercent"]); ok && v >= 0 && v <= 100 {
				soil = strconv.FormatFloat(v, 'f', -1, 64) + "% soil"
			}
			state := "Stale"
			if n["online"] == false {
				state = "Offline"
			} else if n.flag("online") && n["stale"] == false && r.text("status") == "live" {
				state = "Current"
			}
			parts := []string{soil}
			if text := n.text("status"); text != "" {
				parts = append(parts, text)
			}
			p.pair("Plant "+measurement(n["id"], 0, ""), strings.Join(append(parts, state), " · "))
		}
	}, nil)
	p.hint("Paired controller")
	ui.SelectNamed(&p.peer, func() []string { return append([]string{""}, pairedControllers(p.hydra())...) }, func(peer string) string {
		if peer != "" {
			return peer
		}
		if len(pairedControllers(p.hydra())) == 0 {
			return "No paired controller available"
		}
		return "Select a paired controller"
	}).Label("Hydra controller").Style(s.MinHeight(44), s.MaxWidth(s.Fill)).Disabled(p.locked)
	ui.Row().Style(row, s.Wrap(true)).Children(func() {
		deviceButton("Use for Hydra", func() { p.associate(true) }).Disabled(func() bool { return p.locked() || !p.canBind(p.peer.Get()) })
		deviceButton("Remove association", func() { p.associate(false) }).Disabled(func() bool { return p.locked() || p.hydra().text("peer") == "" })
	})
	deviceStatus(p.associationNote.Get)
}
func (p *devicePanel) locked() bool {
	return !p.shown() || !p.presence.Get() || p.managing.Get() || p.sending.Get()
}
func (p *devicePanel) canBind(peer string) bool {
	r := p.hydra()
	return peer != "" && peer != r.text("peer") && slices.Contains(pairedControllers(r), peer)
}
func (p *devicePanel) associate(bind bool) {
	peer, previous := p.peer.Peek(), p.hydra().text("peer")
	if p.locked() || bind && !p.canBind(peer) || !bind && previous == "" {
		return
	}
	p.managing.Set(true)
	p.invalidateControl(false)
	p.associationNote.Set("Saving Hydra association…")
	p.call(record{"type": "cancel"}, func(reply record, err error) {
		if err != nil || !reply.flag("ok") || !p.presence.Peek() || previous != p.hydra().text("peer") || bind && !p.canBind(peer) {
			p.managing.Set(false)
			p.associationNote.Set("Association unchanged. Refresh and try again.")
			return
		}
		action, success := record{"type": "unbind"}, "Hydra association removed."
		if bind {
			action, success = record{"type": "bind", "peer": peer}, "Hydra association saved."
		}
		p.call(action, func(result record, err error) {
			p.managing.Set(false)
			if err == nil && result.flag("ok") {
				p.associationNote.Set(success)
			} else {
				p.associationNote.Set("Association not confirmed. Refresh before retrying.")
			}
			p.refresh("hydra-device", true)
		})
	})
}

func (p *devicePanel) controlAvailable() bool {
	h := p.hydra()
	return gatewayLive(p.gateway()) && h.text("status") == "live" && h.text("peer") != "" && h.obj("control").flag("available")
}
func (p *devicePanel) planAvailable() bool {
	return p.hydra().obj("control").obj("planSequence").flag("available")
}
func (p *devicePanel) controlsLocked() bool {
	return p.locked() || p.review.Get() != nil || !p.controlAvailable() || p.hydra().obj("control").obj("result").text("state") == "awaiting-ack"
}
func (p *devicePanel) plansLocked() bool { return p.controlsLocked() || !p.planAvailable() }
func (p *devicePanel) invalidateControl(release bool) {
	engaged := p.review.Peek() != nil || p.sending.Peek() || p.leaseSeconds.Peek() > 0
	p.actionVersion++
	p.review.Set(nil)
	p.sending.Set(false)
	p.actionNote.Set("")
	p.leaseUntil = time.Time{}
	p.leaseSeconds.Set(0)
	if release && engaged && p.shown() && p.presence.Peek() {
		p.send("odk-hydra-device", []any{record{"type": "cancel"}}, nil)
	}
}
func (p *devicePanel) updateCountdown(now time.Time) {
	p.leaseSeconds.Set(max(0, int(math.Ceil(p.leaseUntil.Sub(now).Seconds()))))
	if review := p.review.Peek(); review != nil {
		seconds := int(math.Ceil(review.until.Sub(now).Seconds()))
		p.seconds.Set(max(0, seconds))
		if seconds <= 0 {
			p.invalidateControl(true)
			p.actionNote.Set("Confirmation expired. Review a new action to continue.")
		}
	}
}

var controllerMessages = map[string]string{
	"awaiting-ack":   "Waiting for the controller acknowledgement.",
	"accepted-main":  "Controller accepted the action. Plant execution is not confirmed.",
	"leaf-installed": "Plant node acknowledged plan installation. Watering execution is not confirmed.",
	"leaf-rejected":  "Plant node rejected the plan.",
	"unknown":        "Outcome unknown. The action will not be sent again automatically.",
}

func (p *devicePanel) hydraChanged(r, previous record) {
	peers := pairedControllers(r)
	if !slices.Contains(peers, p.peer.Peek()) || previous.text("peer") != r.text("peer") {
		selected := ""
		if slices.Contains(peers, r.text("peer")) {
			selected = r.text("peer")
		}
		p.peer.Set(selected)
	}
	control := r.obj("control")
	if !p.controlAvailable() || previous != nil && previous.text("peer") != r.text("peer") {
		p.invalidateControl(true)
		return
	}
	now := p.ctx.Now()
	if pending := p.review.Peek(); pending != nil {
		snapshot := control.obj("pending")
		verified := validateReview(pending.request, snapshot, pending.peer, now)
		if verified == nil || verified.token != pending.token || verified.summary != pending.summary || verified.sequence != pending.sequence ||
			pending.request.text("type") == "prepare-plan" && !p.planAvailable() {
			p.invalidateControl(false)
			p.actionNote.Set("Confirmation unavailable. Review a new action to continue.")
			return
		}
		if verified.until.Before(pending.until) {
			p.review.Set(verified)
		}
	}
	p.leaseUntil = time.Time{}
	if lease := control.obj("lease"); lease.flag("active") {
		if ms, ok := numeric(lease["remainingMs"]); ok && ms > 0 && ms <= 30000 {
			p.leaseUntil = now.Add(time.Duration(ms) * time.Millisecond)
		}
	}
	p.updateCountdown(now)
	if result := control.obj("result"); result != nil && !p.sending.Peek() && p.review.Peek() == nil {
		p.actionNote.Set(first(controllerMessages[result.text("state")], "Action state unavailable."))
	}
}

func newPlanEntry(offset int) *planEntry {
	return &planEntry{minutes: ui.NewSignal(strconv.Itoa(offset)), intent: ui.NewSignal("Standard"), period: ui.NewSignal("Day")}
}
func (p *devicePanel) addEntry() {
	entries := p.entries.Peek()
	if len(entries) >= 4 {
		return
	}
	p.entries.Set(append(slices.Clone(entries), newPlanEntry(len(entries)*60)))
}

func (p *devicePanel) reviewRequest(kind string) record {
	plant := slices.Index(plantNames, p.plant.Peek()) + 1
	if plant < 1 {
		return nil
	}
	switch kind {
	case "water":
		seconds, err := strconv.Atoi(p.duration.Peek())
		if err != nil || seconds < 1 || seconds > 30 {
			p.actionNote.Set("Choose a duration from 1 to 30 whole seconds.")
			return nil
		}
		return record{"type": "prepare-water", "node": plant, "durationMs": seconds * 1000}
	case "stop":
		return record{"type": "prepare-stop", "node": plant}
	case "plan", "pause":
		if !p.planAvailable() {
			return nil
		}
		season := slices.Index(seasons, p.season.Peek())
		if season < 0 {
			return nil
		}
		entries := []any{}
		if kind == "plan" {
			list := p.entries.Peek()
			if len(list) < 1 || len(list) > 4 {
				p.actionNote.Set("Add one to four plan entries.")
				return nil
			}
			last := -1
			for _, e := range list {
				minutes, err := strconv.Atoi(e.minutes.Peek())
				if err != nil || minutes <= last || minutes > 239 {
					p.actionNote.Set("Use increasing offsets from 0 to 239 whole minutes.")
					return nil
				}
				last = minutes
				intent := slices.Index(intents, e.intent.Peek())
				if intent < 0 {
					return nil
				}
				entries = append(entries, record{"offsetMinutes": minutes, "intent": intent + 2, "night": e.period.Peek() == "Night"})
			}
		}
		return record{"type": "prepare-plan", "node": plant, "season": season, "entries": entries}
	}
	return nil
}

// Verify every owner-selected field in the broker summary before displaying
// it. Only a plan adds a host-owned sequence to the requested fields.
func validateReview(request, reply record, peer string, now time.Time) *hydraReview {
	token := reply.text("token")
	ttl, ok := numeric(reply["expiresInMs"])
	if len(token) < 8 || len(token) > 128 || !ok || ttl <= 0 || ttl > 30000 {
		return nil
	}
	actual := reply.obj("summary")
	expected := record{"action": strings.TrimPrefix(request.text("type"), "prepare-")}
	for k, v := range request {
		if k != "type" {
			expected[k] = v
		}
	}
	var sequence float64
	if expected["action"] == "plan" {
		var valid bool
		sequence, valid = numeric(actual["windowSeq"])
		if !valid || sequence < 1 || sequence > math.MaxUint32 || math.Trunc(sequence) != sequence {
			return nil
		}
		expected["windowSeq"] = sequence
	}
	got, err := json.Marshal(actual)
	want, encodeErr := json.Marshal(expected)
	if err != nil || encodeErr != nil || !bytes.Equal(got, want) {
		return nil
	}
	summary := reviewSummary(request)
	if summary == "" {
		return nil
	}
	return &hydraReview{peer: peer, request: request, token: token, summary: summary, sequence: sequence, until: now.Add(time.Duration(ttl) * time.Millisecond)}
}

func secondsLabel(n int) string {
	if n == 1 {
		return "1 second"
	}
	return fmt.Sprintf("%d seconds", n)
}
func reviewSummary(request record) string {
	plant := request["node"]
	switch request.text("type") {
	case "prepare-stop":
		return fmt.Sprintf("Release desktop watering for Plant %v. Physical watering is independent.", plant)
	case "prepare-water":
		return fmt.Sprintf("Water Plant %v for %s.", plant, secondsLabel(request["durationMs"].(int)/1000))
	case "prepare-plan":
		entries := request.rows("entries")
		if len(entries) == 0 {
			return fmt.Sprintf("Pause routine watering for Plant %v. Critical dry protection stays active.", plant)
		}
		summary := fmt.Sprintf("Replace the four-hour plan for Plant %v · %s", plant, seasons[request["season"].(int)])
		for _, e := range entries {
			period := "Day"
			if e.flag("night") {
				period = "Night"
			}
			summary += fmt.Sprintf("\nAfter %d min · %s · %s", e["offsetMinutes"], intents[e["intent"].(int)-2], period)
		}
		return summary
	}
	return ""
}

func (p *devicePanel) prepare(kind string) {
	if p.controlsLocked() {
		return
	}
	request := p.reviewRequest(kind)
	if request == nil {
		return
	}
	p.sending.Set(true)
	p.actionVersion++
	version, peer, start := p.actionVersion, p.hydra().text("peer"), p.ctx.Now()
	p.actionNote.Set("Checking the controller before confirmation…")
	p.call(request, func(reply record, err error) {
		if version != p.actionVersion {
			return
		}
		p.sending.Set(false)
		review := validateReview(request, reply, peer, start)
		if err != nil || !reply.flag("ok") || review == nil || !review.until.After(p.ctx.Now()) || p.controlsLocked() || p.hydra().text("peer") != peer ||
			request.text("type") == "prepare-plan" && !p.planAvailable() {
			if reply.flag("ok") {
				p.send("odk-hydra-device", []any{record{"type": "cancel"}}, nil)
			}
			p.actionNote.Set("Action could not be prepared. Check the connection and control configuration.")
			return
		}
		p.actionNote.Set("")
		p.review.Set(review)
		p.updateCountdown(p.ctx.Now())
		p.refresh("hydra-device", true)
	})
}

func (p *devicePanel) confirm(current *hydraReview) {
	if p.review.Peek() != current || p.locked() || !p.controlAvailable() || p.hydra().text("peer") != current.peer ||
		current.request.text("type") == "prepare-plan" && !p.planAvailable() {
		return
	}
	if !current.until.After(p.ctx.Now()) {
		p.updateCountdown(p.ctx.Now())
		return
	}
	p.review.Set(nil)
	p.sending.Set(true)
	p.actionVersion++
	version := p.actionVersion
	p.actionNote.Set("Sending the confirmed action…")
	p.call(record{"type": "confirm", "token": current.token}, func(reply record, err error) {
		if version != p.actionVersion {
			return
		}
		p.sending.Set(false)
		switch {
		case err != nil || reply == nil:
			p.actionNote.Set(controllerMessages["unknown"])
		case reply.flag("ok"):
			p.actionNote.Set(controllerMessages["awaiting-ack"])
		default:
			p.actionNote.Set("Action was not confirmed. Review a new action to try again.")
		}
		p.refresh("hydra-device", true)
	})
}

func (p *devicePanel) cancel(current *hydraReview) {
	if p.review.Peek() != current || p.locked() {
		return
	}
	p.invalidateControl(false)
	version := p.actionVersion
	p.sending.Set(true)
	p.actionNote.Set("Cancelling desktop control…")
	p.call(record{"type": "cancel"}, func(reply record, err error) {
		if version != p.actionVersion {
			return
		}
		p.sending.Set(false)
		if err == nil && reply.flag("ok") {
			p.actionNote.Set("Confirmation cancelled. Desktop contact released. Pump stop is not confirmed.")
		} else {
			p.actionNote.Set("Cancellation unconfirmed. Pump stop is not confirmed.")
		}
		p.refresh("hydra-device", true)
	})
}

var plantNames = []string{"Plant 1", "Plant 2", "Plant 3", "Plant 4", "Plant 5", "Plant 6"}

func deviceChoice(label string, current *ui.Signal[string], choices []string, disabled func() bool) {
	ui.Select(current, choices).Label(label).Style(s.MinHeight(44), s.MaxWidth(s.Fill)).Disabled(disabled)
}

func (p *devicePanel) controlView() {
	p.section("Watering")
	deviceStatus(func() string {
		if !p.shown() {
			return "Activate Devices to control Hydra."
		}
		control := p.hydra().obj("control")
		if p.controlAvailable() && p.presence.Get() {
			return "Review each action before sending it to Hydra."
		}
		return first(map[string]string{
			"key-unavailable":   "Remote control is not configured. Telemetry remains available.",
			"devices-inactive":  "Open Devices to use remote control.",
			"hydra-unavailable": "Remote control unavailable. Check Hydra and the gateway.",
		}[control.text("reason")], "Remote control unavailable.")
	})
	p.hint("Keep Devices active during desktop watering. Leaving Devices releases desktop contact. Physical controls stay independent.")
	ui.Row().Style(row, s.Wrap(true)).Children(func() {
		ui.Column().Style(stack, s.Gap(4), s.Grow(1), s.Basis(116)).Children(func() {
			p.hint("Plant")
			deviceChoice("Select plant", p.plant, plantNames, p.controlsLocked)
		})
		ui.Column().Style(stack, s.Gap(4), s.Grow(1), s.Basis(135)).Children(func() {
			p.hint("Seconds · 1–30")
			ui.TextInput(p.duration).Label("Duration in seconds").Style(s.MinHeight(44), s.MinWidth(0)).Disabled(p.controlsLocked)
		})
	})
	ui.Row().Style(row, s.Wrap(true)).Children(func() {
		deviceButton("Review watering", func() { p.prepare("water") }).Disabled(p.controlsLocked)
		deviceButton("Review stop", func() { p.prepare("stop") }).Disabled(p.controlsLocked)
	})
	ui.Checkbox(&p.showPlan, "Four-hour plan").Style(s.MinHeight(44))
	ui.Show(&p.showPlan, p.planView)
	ui.DynamicOn(p.review.Get, func(review *hydraReview) {
		if review == nil {
			return
		}
		ui.Column().Style(stack, s.Padding(12), s.BorderWidth(1), s.BorderColor(s.Palette.Border), s.Radius(func() float32 { return p.ctx.Theme().Radius })).
			Role(ui.RoleGroup).Children(func() {
			ui.Text("Confirm Hydra action").Role(ui.RoleHeading).Level(4).Focusable().AutoFocus()
			ui.Text(review.summary)
			ui.Text(func() string { return "Confirmation expires in " + secondsLabel(p.seconds.Get()) + "." }).Style(muted)
			ui.Row().Style(row, s.Wrap(true)).Children(func() {
				deviceButton("Cancel", func() { p.cancel(review) }).Disabled(p.locked)
				ui.PrimaryButton("Confirm").Style(s.MinHeight(44)).Disabled(func() bool { return p.locked() || p.seconds.Get() <= 0 || !p.controlAvailable() }).
					OnClick(func() { p.confirm(review) })
			})
		})
	})
	deviceStatus(p.actionNote.Get)
	deviceStatus(func() string {
		if seconds := p.leaseSeconds.Get(); seconds > 0 {
			return "Desktop contact remaining · " + secondsLabel(seconds) + ". Pump operation is not confirmed."
		}
		if p.hydra().obj("control").flag("physicalOwner") {
			return "The controller last reported independent physical watering."
		}
		return ""
	})
}
func (p *devicePanel) planView() {
	p.hint("Offsets start when the plant installs the plan. Add up to four entries in time order.")
	ui.Show(func() bool { return !p.planAvailable() }, func() { p.hint("Plan updates are unavailable for this controller.") })
	p.hint("Season")
	deviceChoice("Select season", p.season, seasons, p.plansLocked)
	ui.DynamicOnFunc(p.entries.Get, func(items []*planEntry) {
		for i, item := range items {
			name := fmt.Sprintf("Entry %d", i+1)
			ui.Column().Style(stack, s.Gap(6)).Children(func() {
				ui.Row().Style(row, s.Wrap(true), s.Justify(s.SpaceBetween)).Children(func() {
					ui.Text(name).Role(ui.RoleHeading).Level(4)
					deviceButton("Remove", func() {
						if p.plansLocked() {
							return
						}
						list := p.entries.Peek()
						p.entries.Set(slices.DeleteFunc(slices.Clone(list), func(e *planEntry) bool { return e == item }))
					}).Label("Remove " + name).Disabled(p.plansLocked)
				})
				p.hint("After minutes · 0–239")
				ui.TextInput(item.minutes).Label(name+" minutes").Style(s.MinHeight(44), s.MinWidth(0)).Disabled(p.plansLocked)
				ui.Row().Style(row, s.Wrap(true)).Children(func() {
					deviceChoice(name+" watering intent", item.intent, intents, p.plansLocked)
					deviceChoice(name+" day or night", item.period, []string{"Day", "Night"}, p.plansLocked)
				})
			})
		}
	}, nil)
	ui.Row().Style(row, s.Wrap(true)).Children(func() {
		deviceButton("Add entry", func() {
			if !p.plansLocked() {
				p.addEntry()
			}
		}).Disabled(func() bool { return p.plansLocked() || len(p.entries.Get()) >= 4 })
		deviceButton("Review plan", func() { p.prepare("plan") }).Disabled(p.plansLocked)
		deviceButton("Review routine pause", func() { p.prepare("pause") }).Disabled(p.plansLocked)
	})
	p.hint("A routine pause sends an empty plan. Critical dry protection stays active.")
}
