package desk

import (
	"cmp"
	"fmt"
	"math"
	"slices"
	"strings"

	"github.com/FradSer/open-deskos/runtime/shell/assets"
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/mobile"
)

type appInfo struct{ id, name, icon string }

var apps = []appInfo{
	{"pi-sessions", "Agent Sessions", "terminal-2"},
	{"pomodoro", "Pomodoro", "clock"},
	{"futu", "Futu holdings", "chart-line"},
	{"year", "Year progress", "calendar"},
	{"weather", "Weather", "weather-cloud"},
	{"quota", "AI usage & quotas", "gauge"},
	{"hydra", "Hydra plants", "leaf"},
	{"weread", "WeRead", "book-open"},
	{"devices", "Devices", "camera-viewfinder"},
	{"app-manager", "Built-in views", "apps"},
}

func info(id string) appInfo {
	for _, app := range apps {
		if app.id == id {
			return app
		}
	}
	return appInfo{}
}

func (d *Desk) open(id string) {
	if d.pending != "" || d.app.Peek() == id || info(id).id == "" {
		return
	}
	if d.disabled.Peek()["odk.app."+id] {
		d.notice.Set("This app is disabled.")
		return
	}
	previous := d.app.Peek()
	d.pending = id
	d.notice.Set("")
	show := func() {
		d.pending = ""
		if previous == "" {
			d.source = id
			if id == "app-manager" {
				d.catalogQuery.Set("")
			}
		}
		d.agentOnly.Set(false)
		d.app.Set(id)
		d.sessions.reset()
		d.publishPage()
		switch id {
		case "devices":
			d.refresh("devices", false)
			d.refresh("hydra-device", false)
		case "app-manager":
			d.loadCatalog()
		}
	}
	// The timer, date and last readings still open if the service is down.
	if !d.online.Peek() || d.Mobile {
		show()
		return
	}
	d.send("odk-app-manager-intent", []any{record{"type": "open-app", "appId": id}}, func(v any, err error) {
		d.pending = ""
		if err != nil || !object(v).flag("ok") {
			d.notice.Set("Could not open " + info(id).name + ".")
			return
		}
		show()
	})
}

func (d *Desk) Back() bool {
	if d.picker.Peek() {
		d.picker.Set(false)
		return true
	}
	if d.pending != "" {
		return true
	}
	id := d.app.Peek()
	if id == "" {
		if d.agent.Back() {
			return true
		}
		if d.agentOnly.Peek() {
			d.agentOnly.Set(false)
			return true
		}
		if d.page.Peek() != "home" {
			d.selectPage("home")
			return true
		}
		return false
	}
	if id == "pi-sessions" && d.sessions.key.Peek() != "" {
		d.sessions.key.Set("")
		d.publishPage()
		return true
	}
	if d.source == "app-manager" && id != "app-manager" && !d.disabled.Peek()["odk.app.app-manager"] {
		d.open("app-manager")
		return true
	}
	restore := func() {
		d.pending = ""
		d.notice.Set("")
		d.app.Set("")
		d.publishPage()
	}
	if !d.online.Peek() || d.Mobile {
		restore()
		return true
	}
	d.pending = id
	d.send("odk-app-manager-intent", []any{record{"type": "action", "appId": id, "action": "stop"}}, func(v any, err error) {
		if err != nil || !object(v).flag("ok") {
			d.pending = ""
			d.notice.Set("Could not close this app. Try Back again.")
			return
		}
		restore()
	})
	return true
}

func (d *Desk) selectPage(id string) {
	if d.pending != "" || d.app.Peek() != "" || d.picker.Peek() {
		return
	}
	if !slices.ContainsFunc(d.desktop.Peek(), func(p assets.Page) bool { return p.ID == id }) {
		return
	}
	if d.page.Peek() != id && d.inputContext != nil && d.focusedTarget() != nil {
		d.inputContext.Blur()
	}
	d.agentOnly.Set(false)
	d.page.Set(id)
	d.publishPage()
}

func (d *Desk) index() int {
	id := d.page.Get()
	return max(0, slices.IndexFunc(d.desktop.Get(), func(p assets.Page) bool { return p.ID == id }))
}

func (d *Desk) move(delta int) {
	if d.app.Peek() != "" || d.picker.Peek() {
		return
	}
	pages := d.desktop.Peek()
	if len(pages) > 0 {
		d.selectPage(pages[min(max(0, d.index()+delta), len(pages)-1)].ID)
	}
}

func (d *Desk) publishPage() {
	if d.Mobile || !d.online.Peek() {
		return
	}
	pages := d.desktop.Peek()
	i := d.index()
	if i >= len(pages) {
		return
	}
	state := record{"page": i + 1, "pages": len(pages), "name": pages[i].Name, "mode": "browse", "surface": "display", "canFocus": true}
	if app := d.app.Peek(); app != "" || pages[i].Kind == "app" {
		state["mode"] = "focus"
		state["surface"] = "app"
		if app != "" {
			state["name"] = info(app).name
		}
		if app == "pi-sessions" && d.sessions.key.Peek() == "" {
			state["actions"] = []record{{"id": "pi-session-filter", "label": sessionFilters[d.sessions.filter.Peek()]}}
		}
	}
	if active := d.focusedTarget(); active != nil && active.id != "" {
		state["mode"] = "focus"
	}
	d.send("odk-remote-publish-page-state", []any{state}, nil)
}

// Targets belong to the mounted branch. Register the same action for touch,
// keyboard and the paired Remote without exposing host commands to it.
type target struct {
	id      string
	element ui.Element
	run     func()
}

func (d *Desk) target(el ui.Element, run func()) ui.Element {
	d.remoteTarget(el, run)
	return el.OnClick(run)
}

// Keep a native control's own click handler when it already edits its selection.
func (d *Desk) remoteTarget(el ui.Element, run func()) {
	item := &target{element: el, run: run}
	d.targets = append(d.targets, item)
	ui.OnCleanup(func() {
		d.targets = slices.DeleteFunc(d.targets, func(t *target) bool { return t == item })
	})
}

func (d *Desk) button(label string, run func()) ui.Element {
	return d.target(ui.Button(label).Style(s.MinHeight(44)), run)
}

func (d *Desk) focusedTarget() *target {
	for _, item := range d.targets {
		if item.element.Focused() {
			return item
		}
	}
	return nil
}

func (d *Desk) inputActive() bool {
	c := d.inputContext
	return c != nil && c.WindowActive().Get() && !c.WindowHidden().Get() && d.pending == ""
}

// Navigation keys belong to a field, a selection or a menu while it has focus.
// Remote events can arrive even when the native window is in the background.
func (d *Desk) navigationReady() bool {
	c := d.inputContext
	return d.inputActive() && !d.picker.Peek() && !c.FocusInOverlay() && !c.FocusTakesText() && !c.FocusSelectsText()
}

func (d *Desk) input(key, action string) {
	// The same physical button finishes the active recording even if a
	// notification took focus. A new recording requires normal focus.
	if key == "mic" && d.agent.Recording() {
		d.agent.Mic()
		return
	}
	if key == "back" {
		if !d.inputActive() {
			return
		}
		c := d.inputContext
		switch {
		case d.picker.Peek():
			d.Back()
		case c.FocusInOverlay():
			return
		case c.FocusTakesText() || c.FocusSelectsText():
			c.Blur()
		case d.app.Peek() == "" && d.focusedTarget() != nil:
			c.Blur()
			d.publishPage()
		default:
			d.Back()
		}
		return
	}
	if !d.navigationReady() {
		return
	}
	switch key {
	case "page-previous":
		d.move(-1)
		return
	case "page-next":
		d.move(1)
		return
	case "mic":
		if d.Mobile || d.disabled.Peek()["odk.page.personal-agent"] || d.compact() && d.app.Peek() != "" {
			return
		}
		if d.compact() {
			d.agentOnly.Set(true)
		}
		d.agent.Mic()
		return
	case "action":
		if d.app.Peek() == "pi-sessions" && action == "pi-session-filter" && d.sessions.key.Peek() == "" {
			d.sessions.filter.Set((d.sessions.filter.Peek() + 1) % len(sessionFilters))
			d.publishPage()
		}
		return
	case "left", "right", "down", "up", "primary":
	default:
		return
	}
	if d.app.Peek() == "pi-sessions" && d.sessions.key.Peek() != "" {
		switch key {
		case "left", "right":
			d.switchSession(key == "left")
		case "up":
			d.sessions.detail.ScrollTo(0, d.sessions.detail.Y()-108)
		case "down":
			d.sessions.detail.ScrollTo(0, d.sessions.detail.Y()+108)
		case "primary":
			d.Back()
		}
		return
	}
	current := d.focusedTarget()
	if current == nil && d.app.Peek() == "" && (key == "left" || key == "right") {
		if key == "left" {
			d.move(-1)
		} else {
			d.move(1)
		}
		return
	}
	if key == "primary" && current != nil {
		current.run()
		return
	}
	if d.moveFocus(current, key) && current == nil && d.app.Peek() == "" {
		d.publishPage()
	}
}

// Focus() refuses disabled, hidden and inert elements. Try the candidates
// in order so an unavailable control never traps the user beside it.
func (d *Desk) moveFocus(current *target, key string) bool {
	type candidate struct {
		element ui.Element
		cost    float64
	}
	var origin ui.Rect
	if current != nil {
		origin = current.element.Bounds()
	}
	candidates := make([]candidate, 0, len(d.targets))
	for _, item := range d.targets {
		if item == current {
			continue
		}
		cost := 0.0
		if current != nil {
			b := item.element.Bounds()
			dx := float64(b.X + b.W/2 - origin.X - origin.W/2)
			dy := float64(b.Y + b.H/2 - origin.Y - origin.H/2)
			if key == "down" || key == "up" {
				dx, dy = dy, dx
			}
			if key == "left" || key == "up" {
				dx = -dx
			}
			if dx <= .5 {
				continue
			}
			cost = dx + 2*math.Abs(dy)
		}
		candidates = append(candidates, candidate{item.element, cost})
	}
	slices.SortStableFunc(candidates, func(a, b candidate) int { return cmp.Compare(a.cost, b.cost) })
	for _, item := range candidates {
		item.element.Focus(ui.FocusOptions{FocusVisible: true})
		if item.element.Focused() {
			return true
		}
	}
	return false
}

// MyGo advertises an installed Escape shortcut as a Back handler to Android.
// At the root the operating system must receive Back itself.
func (d *Desk) handlesBack() bool {
	return !d.Mobile || d.app.Get() != "" || d.picker.Get() || d.page.Get() != "home" ||
		d.showAgent() && (d.compact() || d.agent.HasConversationBack())
}

func (d *Desk) shortcuts() {
	c := ui.Current()
	d.inputContext = c
	ui.OnCleanup(func() { d.inputContext = nil })
	ui.Show(d.handlesBack, func() {
		ui.Shortcut(0, ui.KeyEscape, func() {
			if d.inputActive() && !c.ShortcutRepeated() {
				d.Back()
			}
		})
	})
	for key, delta := range map[ui.Key]int{ui.KeyLeft: -1, ui.KeyRight: 1, ui.KeyHome: -1000, ui.KeyEnd: 1000} {
		ui.Shortcut(0, key, func() {
			if c.ShortcutRepeated() || !d.navigationReady() {
				return
			}
			if d.app.Peek() != "" {
				switch key {
				case ui.KeyLeft:
					d.input("left", "")
				case ui.KeyRight:
					d.input("right", "")
				}
				return
			}
			d.move(delta)
		})
	}
}

func (d *Desk) handle(g *deskGestures) {
	c := ui.Current()
	app := g.app != ""
	if !app || d.app.Peek() == "pi-sessions" {
		ui.Shortcut(0, ui.KeyDown, func() { d.input("down", "") })
		ui.Shortcut(0, ui.KeyUp, func() { d.input("up", "") })
	}
	activate := func() {
		switch {
		case app:
			d.Back()
		case d.installedPage():
			d.selectPage("home")
		default:
			d.move(1)
		}
	}
	handle := func(el ui.Element) ui.Element {
		g.bindHandle(el)
		return el.Style(s.MinHeight(44), s.Width(s.Fill)).OnClick(func() {
			if g.tap() {
				activate()
			}
		}).OnKey(func(e ui.KeyEvent) bool {
			if (!app && !d.installedPage()) || e.Mods != 0 || e.Key != ui.KeyUp && e.Key != ui.KeyEnter && e.Key != ui.KeySpace {
				return false
			}
			if !e.Repeat && g.enabled() {
				activate()
			}
			return true
		})
	}
	if app {
		const help = "Tap or swipe up to return"
		ui.Show(d.system, func() {
			ui.Toolbar(func() { handle(ui.Button("Back")).Description(help) }).
				Label("App navigation").Style(s.Width(s.Fill), s.Padding(0))
		}, func() {
			handle(ui.ButtonBase()).Label("Back").Description(help).Children(func() {
				ui.Box().Style(s.Width(98), s.Height(5), s.Radius(func() float32 { return min(3, c.Theme().Radius) }), s.Background(s.Palette.TextMuted))
			})
		})
		return
	}
	handle(ui.ButtonBase()).Style(s.Gap(8)).Label(func() string {
		pages := d.desktop.Get()
		return fmt.Sprintf("%s, page %d of %d", pages[d.index()].Name, d.index()+1, len(pages))
	}).Description(func() string {
		if d.installedPage() {
			return "Tap or swipe up to return Home. Swipe left or right to change pages."
		}
		return "Swipe left or right to change pages"
	}).Children(func() {
		ui.Dynamic(func() {
			if d.system() {
				mobile.PageDots(ui.NewSignal(d.index()), len(d.desktop.Get()))
				return
			}
			for _, p := range d.desktop.Get() {
				ui.Box().Style(s.Width(8), s.Height(6), s.Radius(func() float32 { return min(3, c.Theme().Radius) }),
					s.When(func() bool { return d.page.Get() == p.ID }, s.Width(32)), s.Background(func() s.Color {
						if d.page.Get() != p.ID {
							return s.Palette.BorderStrong
						}
						if d.active.Get() == "pixel" {
							return s.Palette.Success
						}
						return s.Palette.Accent
					}))
			}
		})
	})
}

func (d *Desk) installedPage() bool {
	return strings.HasPrefix(d.page.Get(), "installed:")
}

func (d *Desk) renderPackage(id string) {
	appID := strings.TrimPrefix(id, "installed:")
	type document struct{ revision, kind string }
	ui.DynamicOn(func() document {
		for _, app := range d.packages.Get() {
			if app.text("id") == appID {
				return document{app.text("revision"), app.text("kind")}
			}
		}
		return document{}
	}, func(doc document) {
		if d.Package == nil || doc.revision == "" {
			ui.Text("Package unavailable")
			return
		}
		var back func()
		if doc.kind == "app" {
			back = func() { d.Back() }
		}
		d.Package(appID, doc.revision, d.active, back)
	})
}
