// Package desk owns the native Shell. All mutable view state lives on the UI thread.
package desk

import (
	"errors"
	"maps"
	"reflect"
	"slices"
	"strings"
	"time"

	"github.com/FradSer/open-deskos/runtime/shell/assets"
	"github.com/FradSer/open-deskos/runtime/shell/internal/agentui"
	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
)

// Send accepts only local service calls. The transport delivers results on the UI thread.
type Send func(method string, args []any, done func(any, error))

type Options struct {
	StateDir, Theme          string
	Disabled                 []string
	ShowReasoning            bool
	Mobile                   bool
	TitleBar                 mygo.TitleBarStyle
	Send                     Send
	OpenURL                  func(string)
	Package                  func(id, revision string, theme ui.Reader[string], back func())
	Ready                    func()
	Retry                    func()
	HomeSettings             func()
	HomeVisible, Development func() bool
}

type Desk struct {
	Options
	*appearance
	agent                               *agentui.Screen
	now                                 *ui.Signal[time.Time]
	timer                               *ui.Signal[timer]
	page, app                           *ui.Signal[string]
	online, agentOnly                   *ui.Signal[bool]
	status, remote, notice              *ui.Signal[string]
	briefing                            ui.Signal[record]
	readings                            map[string]*reading
	packages                            ui.Signal[[]record]
	packageBusy, packageUnavailable     ui.Signal[bool]
	placementIssues                     ui.Signal[[]string]
	catalog                             ui.Signal[map[string]string]
	catalogQuery                        ui.Signal[string]
	catalogBusy                         ui.Signal[bool]
	catalogVersion                      uint64
	desktop                             ui.Signal[[]assets.Page]
	agentVersion, epoch, packageVersion uint64
	smokePending                        bool
	pending                             string
	sessions                            sessionView
	targets                             []*target
	source                              string
	viewport                            ui.Reader[ui.Size]
	netAvailable                        ui.Signal[bool]
	gamepad                             ui.Signal[bool]
	inputContext                        *ui.Context
}

type record map[string]any

func object(v any) record {
	if r, ok := v.(record); ok {
		return r
	}
	r, _ := v.(map[string]any)
	return r
}
func stringOf(v any) string             { s, _ := v.(string); return s }
func (r record) text(key string) string { return stringOf(r[key]) }
func (r record) obj(key string) record  { return object(r[key]) }
func (r record) flag(key string) bool   { b, _ := r[key].(bool); return b }
func rows(v any) []record {
	values, _ := v.([]any)
	items := make([]record, 0, len(values))
	for _, x := range values {
		if r := object(x); r != nil {
			items = append(items, r)
		}
	}
	return items
}
func (r record) rows(key string) []record { return rows(r[key]) }
func first(values ...string) string {
	for _, v := range values {
		if strings.TrimSpace(v) != "" {
			return v
		}
	}
	return ""
}

type reading struct {
	method       string
	cadence      int
	data         ui.Signal[record]
	busy         ui.Signal[bool]
	dirty, force bool
}

func newReading(method string, seconds int) *reading {
	return &reading{method: method, cadence: seconds}
}

func New(options Options) *Desk {
	d := &Desk{Options: options, appearance: newAppearance(options.StateDir, options.Theme),
		now: ui.NewSignal(time.Now()), timer: ui.NewSignal(newTimer()),
		page: ui.NewSignal("home"), app: ui.NewSignal(""), agentOnly: ui.NewSignal(options.Mobile), sessions: sessionView{list: ui.NewScrollState(), detail: ui.NewScrollState()},
		online: ui.NewSignal(false), status: ui.NewSignal("Connecting"), notice: ui.NewSignal(""), remote: ui.NewSignal("disconnected"),
		readings: map[string]*reading{
			"pi-sessions":  newReading("odk-pi-sessions", 5),
			"weather":      newReading("odk-weather-status", 60),
			"futu":         newReading("odk-futu-holdings", 30),
			"quota":        newReading("odk-opencode-go-status", 60),
			"hydra":        newReading("odk-hydra-status", 5),
			"weread":       newReading("odk-weread-highlight", 60),
			"camera":       newReading("odk-camera-status", 15),
			"devices":      newReading("odk-device-gateway", 5),
			"hydra-device": newReading("odk-hydra-device", 5),
		},
	}
	d.agent = agentui.New(d.send)
	d.agent.Avatar = d.avatar
	d.agent.Icon = func(id string) { d.icon(id, 24) }
	if d.Mobile {
		d.agent.UseDisplayLink()
	}
	d.configure(nil)
	return d
}

func (d *Desk) configure(config record) {
	disabled := map[string]bool{}
	for _, id := range d.Disabled {
		disabled[id] = true
	}
	for _, item := range asArray(config["disabledPlugins"]) {
		disabled[stringOf(item)] = true
	}
	d.disabled.Set(disabled)
	colors := map[string]map[string]string{}
	for _, item := range config.rows("appearanceReplacements") {
		decl := item.obj("appearance")
		tokens := map[string]string{}
		for key, v := range decl.obj("tokens") {
			tokens[key] = stringOf(v)
		}
		colors[decl.text("theme")] = tokens
	}
	d.colors.Set(colors)
	d.reconcile()
}

func asArray(v any) []any { arr, _ := v.([]any); return arr }

func (d *Desk) send(method string, args []any, done func(any, error)) {
	if done == nil {
		done = func(any, error) {}
	}
	if d.Send == nil || !d.online.Peek() {
		done(nil, errors.New("service unavailable"))
		return
	}
	epoch := d.epoch
	d.Send(method, args, func(v any, err error) {
		if d.epoch == epoch {
			done(v, err)
		}
	})
}

func (d *Desk) Event(event string, args []any) {
	var v any
	if len(args) > 0 {
		v = args[0]
	}
	r := object(v)
	switch event {
	case "ready":
		d.online.Set(true)
		d.status.Set("")
		if d.Mobile {
			d.ready()
			return
		}
		d.send("odk-shell-config", nil, func(value any, err error) {
			if err != nil {
				d.Disconnect()
				return
			}
			d.configure(object(value))
			d.refreshAll(0)
			d.publishGeometry()
			d.loadPackages()
			if d.app.Peek() == "app-manager" {
				d.loadCatalog()
			}
			d.publishPage()
			d.ready()
		})
	case "odk-personal-agent-status":
		d.agentVersion++
		d.agent.Status(v)
		if b := r.obj("briefing"); b != nil {
			d.briefing.Set(b)
		} else if r.text("state") == "unavailable" {
			d.staleBriefing()
		}
	case "odk-personal-agent-mic":
		d.input("mic", "")
	case "odk-remote-link-state":
		d.remote.Set(r.text("state"))
	case "odk-remote-navigation":
		if r.text("direction") == "next" {
			d.input("page-next", "")
		} else if r.text("direction") == "previous" {
			d.input("page-previous", "")
		}
	case "odk-remote-input":
		d.input(first(r.text("input"), stringOf(v)), r.text("action"))
	case "odk-data-changed":
		for _, id := range asArray(v) {
			key := stringOf(id)
			switch key {
			case "futu-poller":
				key = "futu"
			case "odk.tile.weread.latest":
				key = "weread"
			case "odk.app.pi-sessions.completed":
				key = "pi-sessions"
			default:
				key = key[strings.LastIndex(key, ".")+1:]
			}
			if source := d.readings[key]; source != nil && source.busy.Peek() {
				source.dirty = true
			} else {
				d.refresh(key, false)
			}
		}
	case "odk-user-apps-changed":
		d.loadPackages()
	case "odk-open-external":
		if url := stringOf(v); d.OpenURL != nil && ui.SafeToOpen(url) && strings.HasPrefix(url, "https://") {
			d.OpenURL(url)
		}
	case "odk-plugin-runtime-request", "odk-renderer-control-request":
		d.control(event, r)
	case "error":
		d.notice.Set("Service request failed.")
	}
}

func (d *Desk) ready() {
	version := d.agentVersion
	d.send("odk-personal-agent-status", nil, func(v any, err error) {
		if d.agentVersion == version {
			if err != nil || object(v).text("state") == "" {
				v = record{"state": "unavailable"}
			}
			d.Event("odk-personal-agent-status", []any{v})
		}
		if d.Ready != nil {
			d.smokePending = true
			d.finishSmoke()
		}
	})
}

// Only smoke sets Ready. A refresh with a previous result can already render.
func (d *Desk) finishSmoke() {
	for _, r := range d.readings {
		if r.busy.Peek() && r.data.Peek() == nil {
			return
		}
	}
	capture := d.Ready
	d.smokePending, d.Ready = false, nil
	capture()
}

func (d *Desk) staleBriefing() {
	if b := maps.Clone(d.briefing.Peek()); len(b.rows("items")) > 0 {
		b["state"] = "stale"
		d.briefing.Set(b)
	} else {
		d.briefing.Set(record{"state": "unavailable"})
	}
}

func (d *Desk) Disconnect() {
	d.epoch++
	d.smokePending = false
	d.pending = ""
	d.online.Set(false)
	d.status.Set("Service unavailable")
	d.remote.Set("disconnected")
	d.Event("odk-personal-agent-status", []any{map[string]any{"state": "unavailable", "message": "Personal Agent service unavailable"}})
	for _, source := range d.readings {
		source.busy.Set(false)
		source.data.Set(nil)
		source.dirty, source.force = false, false
	}
	d.packages.Set(nil)
	d.packageBusy.Set(false)
	d.packageUnavailable.Set(false)
	d.catalog.Set(nil)
	d.catalogBusy.Set(false)
	d.reconcile()
}

func (d *Desk) refreshAll(seconds int) {
	for id, r := range d.readings {
		if (id == "devices" || id == "hydra-device") && d.app.Peek() != "devices" {
			continue
		}
		if seconds%r.cadence == 0 {
			d.refresh(id, false)
		}
	}
}
func (d *Desk) refresh(id string, force bool) {
	r := d.readings[id]
	if r == nil || !d.online.Peek() || d.Mobile {
		return
	}
	if r.busy.Peek() {
		r.dirty, r.force = r.dirty || force, r.force || force
		return
	}
	var args []any
	switch id {
	case "devices", "hydra-device":
		args = []any{record{"type": "status"}}
	case "weather", "quota", "futu":
		args = []any{record{"force": force}}
	}
	r.busy.Set(true)
	d.send(r.method, args, func(v any, err error) {
		r.busy.Set(false)
		next := object(v)
		if err != nil || next == nil {
			next = record{"state": "unavailable", "status": "unavailable"}
		}
		if !reflect.DeepEqual(r.data.Peek(), next) {
			r.data.Set(next)
		}
		if d.smokePending {
			d.finishSmoke()
		}
		if r.dirty {
			again := r.force
			r.dirty, r.force = false, false
			d.refresh(id, again)
		}
	})
}

// An invalid list cannot remove a mounted package. Only a successful
// response for the latest request can replace the visible catalog.
func installedApps(result record) ([]record, bool) {
	items, ok := result["apps"].([]any)
	if !result.flag("ok") || !ok {
		return nil, false
	}
	seen := make(map[string]bool, len(items))
	apps := make([]record, 0, len(items))
	for _, value := range items {
		app := object(value)
		id, kind := app.text("id"), app.text("kind")
		if id == "" || seen[id] || app.text("revision") == "" || kind != "app" && kind != "widget" {
			return nil, false
		}
		seen[id] = true
		apps = append(apps, app)
	}
	return apps, true
}

func (d *Desk) loadPackages() {
	d.packageVersion++
	d.packageBusy.Set(true)
	version := d.packageVersion
	d.send("odk-user-apps-list", nil, func(v any, err error) {
		if version != d.packageVersion {
			return
		}
		d.packageBusy.Set(false)
		apps, ok := installedApps(object(v))
		if err != nil || !ok {
			d.packageUnavailable.Set(true)
			return
		}
		d.packageUnavailable.Set(false)
		if !reflect.DeepEqual(apps, d.packages.Peek()) {
			d.packages.Set(apps)
			d.reconcile()
			d.publishGeometry()
			d.publishPage()
		}
	})
}

func (d *Desk) loadCatalog() {
	d.catalogVersion++
	version := d.catalogVersion
	d.catalogBusy.Set(true)
	d.send("odk-app-manager-list", nil, func(v any, err error) {
		if version != d.catalogVersion {
			return
		}
		d.catalogBusy.Set(false)
		items, ok := v.([]any)
		if err != nil || !ok {
			d.catalog.Set(nil)
			return
		}
		states := make(map[string]string, len(items))
		for _, item := range rows(items) {
			if item.text("state") != "removed" {
				states[item.text("appId")] = item.text("state")
			}
		}
		d.catalog.Set(states)
	})
}

func (d *Desk) reconcile() {
	disabled := d.disabled.Peek()
	var pages []assets.Page
	for _, p := range assets.Layout.Pages {
		if p.Kind != "grid" || d.Mobile && p.ID != "home" {
			continue
		}
		p.Widgets = slices.DeleteFunc(slices.Clone(p.Widgets), func(w assets.Widget) bool {
			return disabled[w.ID] || d.Mobile && w.OpensApp != "pomodoro" && w.OpensApp != "year"
		})
		if d.Mobile {
			for i := range p.Widgets {
				p.Widgets[i].Col = string(rune('1' + i))
				p.Widgets[i].Row = "1"
			}
		}
		pages = append(pages, p)
	}
	var issues []string
	for _, app := range d.packages.Peek() {
		id := app.text("id")
		if app.text("kind") == "app" {
			pages = append(pages, assets.Page{ID: "installed:" + id, Name: app.text("name"), Kind: "app"})
			continue
		}
		pos := app.obj("placement")
		i := slices.IndexFunc(pages, func(p assets.Page) bool { return p.Kind == "grid" && p.ID == pos.text("pageId") })
		if app.text("placementError") != "" || i < 0 {
			issues = append(issues, placementIssue(app))
			continue
		}
		pages[i].Widgets = append(pages[i].Widgets, assets.Widget{ID: "installed:" + id, Col: pos.text("col"), Row: pos.text("row")})
	}
	d.placementIssues.Set(issues)
	d.desktop.Set(pages)
	if !slices.ContainsFunc(pages, func(p assets.Page) bool { return p.ID == d.page.Peek() }) {
		d.page.Set("home")
	}
}

func (d *Desk) publishGeometry() {
	var pages []record
	for _, p := range assets.Layout.Pages {
		if p.Kind != "grid" {
			continue
		}
		occupied := []record{}
		for _, w := range p.Widgets {
			if !d.disabled.Peek()[w.ID] {
				occupied = append(occupied, record{"id": w.ID, "col": w.Col, "row": w.Row})
			}
		}
		pages = append(pages, record{"id": p.ID, "index": len(pages) + 1, "columns": 3, "rows": max(p.PlacementRows, p.GridRows), "occupied": occupied})
	}
	for _, p := range d.desktop.Peek() {
		if p.Kind == "app" {
			pages = append(pages, record{"id": p.ID, "index": len(pages) + 1, "columns": 0, "rows": 0, "occupied": []record{}})
		}
	}
	d.send("odk-user-apps-geometry", []any{pages}, nil)
}
