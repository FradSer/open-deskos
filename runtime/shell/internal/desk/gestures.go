package desk

import (
	"math"
	"runtime"
	"time"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// One gesture owner per mounted desk or app. Touch reports all contacts,
// including a third finger outside the card. Pointer owns ordinary drags.
type deskGestures struct {
	desk                          *Desk
	root, content                 ui.Element
	app                           string
	shift                         ui.Signal[float32]
	start                         ui.Point
	dragging, suppress, scrolling bool

	fingers                    map[uint64]ui.Point
	initial                    span
	blocked, accepted, outside bool
	scale                      float32
	center                     ui.Point
	stop                       func()
}

func (d *Desk) newGestures(root ui.Element, app string) *deskGestures {
	g := &deskGestures{desk: d, root: root, app: app}
	c := ui.Current()
	ui.Watch(func() ui.Size { return d.viewport.Get() }, func(ui.Size, ui.Size) { g.cancel() })
	ui.Watch(func() string { return d.page.Get() }, func(string, string) { g.cancel() })
	ui.Watch(func() bool { return c.WindowActive().Get() && !c.WindowHidden().Get() && !d.picker.Get() }, func(bool, bool) { g.cancel() })
	ui.OnCleanup(g.cancelScale)
	return g
}

func (g *deskGestures) enabled() bool {
	d := g.desk
	return d.app.Peek() == g.app && d.inputActive() && !d.picker.Peek() && !d.inputContext.FocusInOverlay()
}

func (g *deskGestures) cancel() {
	if g.dragging {
		g.suppress = true
	}
	g.dragging = false
	g.scrolling = false
	g.shift.Set(0)
	g.blocked = len(g.fingers) > 0
	g.accepted = false
	g.cancelScale()
}

func (g *deskGestures) tap() bool {
	allow := !g.suppress && g.enabled()
	g.suppress = false
	return allow
}

func (g *deskGestures) bindHandle(el ui.Element) {
	el.DragAxis(s.Horizontal, s.Vertical).OnPointer(func(p ui.PointerEvent) { g.pointer(p, true) })
}

func (g *deskGestures) bindPages(body ui.Element) {
	g.content = body
	body.DragAxis(s.Horizontal).OnPointer(func(p ui.PointerEvent) { g.pointer(p, false) }).OnScroll(g.scroll)
}

func (g *deskGestures) pageOffset() s.Attr {
	return s.Dynamic(func() s.Attr { return s.Translate(g.shift.Get(), 0) })
}

func (g *deskGestures) bindApp(panel ui.Element) {
	g.content = panel
	size := panel.Size()
	panel.Style(s.Dynamic(func() s.Attr {
		dy := g.shift.Get()
		fade := min(.18, -dy/max(1, size.Get().Height)*.4)
		return s.Of(s.Translate(0, dy), s.Opacity(1-fade))
	}))
	// Windows maps Ctrl-wheel to the same scale event as a touchpad.
	// Contact IDs preserve the distinction on a handheld touchscreen.
	if runtime.GOOS != "windows" {
		panel.OnPinch(g.pinch)
	}
}

func (g *deskGestures) pointer(p ui.PointerEvent, handle bool) {
	if p.Button != 0 || p.Kind == ui.PointerCancel || !g.enabled() || len(g.fingers) > 1 || g.blocked {
		g.cancel()
		return
	}
	if p.Kind == ui.PointerPress {
		if !handle && !g.canSwipe() {
			return
		}
		g.scrolling = false
		g.start = p.Window
		g.dragging = true
		g.suppress = false
		return
	}
	if !g.dragging {
		return
	}
	dx, dy := p.Window.X-g.start.X, p.Window.Y-g.start.Y
	x, y := max(-dx, dx), max(-dy, dy)
	g.suppress = g.suppress || max(x, y) > 8
	offset := float32(0)
	threshold := float32(48)
	if g.app != "" {
		if dy < -10 && -dy > x*1.25 {
			offset = dy
		}
		threshold = min(96, max(48, g.content.Bounds().H*.12))
	} else {
		if x > 8 && x > y {
			offset = dx
		}
		if !handle {
			threshold = g.content.Bounds().W * .18
		}
	}
	if p.Kind == ui.PointerMove {
		g.shift.Set(offset)
		return
	}
	g.dragging = false
	g.shift.Set(0)
	if g.app != "" {
		if -offset >= threshold {
			g.desk.Back()
		}
	} else if handle && g.desk.installedPage() && -dy >= threshold && -dy > x*1.25 {
		g.desk.selectPage("home")
	} else {
		g.turnPage(offset, threshold)
	}
}

func (g *deskGestures) canSwipe() bool {
	pages := g.desk.desktop.Peek()
	return len(pages) > 0 && pages[g.desk.index()].Kind != "app"
}

func (g *deskGestures) turnPage(offset, threshold float32) {
	if offset < -threshold {
		g.desk.move(1)
	} else if offset > threshold {
		g.desk.move(-1)
	}
}

// Phased precision scrolling gives trackpads a release and a cancellation.
// Leave wheel events, vertical scrolling and momentum to the scroll view.
func (g *deskGestures) scroll(e ui.ScrollEvent) bool {
	if e.Momentum || !e.Precise || e.Phase == ui.ScrollNoPhase {
		return false
	}
	if e.Mods != 0 || g.dragging || !g.enabled() || len(g.fingers) > 0 || !g.canSwipe() || e.Phase == ui.ScrollCanceled {
		if g.scrolling {
			g.cancel()
		}
		return false
	}
	if e.Phase == ui.ScrollBegan {
		g.scrolling = true
		g.shift.Set(0)
	}
	if !g.scrolling {
		return false
	}
	offset := g.shift.Peek()
	if e.Phase == ui.ScrollEnded {
		g.scrolling = false
		g.shift.Set(0)
		g.turnPage(offset, g.content.Bounds().W*.18)
		return offset != 0
	}
	if offset == 0 && max(e.DY, -e.DY) > max(e.DX, -e.DX) {
		g.scrolling = false
		return false
	}
	g.shift.Set(offset - e.DX)
	return e.DX != 0
}

type span struct {
	center ui.Point
	width  float64
}

func distance(a, b ui.Point) float64 {
	return math.Hypot(float64(a.X-b.X), float64(a.Y-b.Y))
}

func (g *deskGestures) span() span {
	var a, b ui.Point
	for _, p := range g.fingers {
		a, b = b, p
	}
	return span{ui.Point{X: (a.X + b.X) / 2, Y: (a.Y + b.Y) / 2}, distance(a, b)}
}

func (g *deskGestures) touch(t ui.Touch) {
	root := g.root.Bounds()
	pos := ui.Point{X: root.X + t.X, Y: root.Y + t.Y}
	_, known := g.fingers[t.ID]
	switch t.Phase {
	case ui.TouchBegan:
		g.cancelScale()
		if len(g.fingers) == 0 {
			g.fingers = map[uint64]ui.Point{}
			g.blocked = false
			g.outside = !g.content.Bounds().Contains(pos)
		}
		g.fingers[t.ID] = pos
		if known || len(g.fingers) > 2 || !g.enabled() {
			g.cancel()
			return
		}
		if len(g.fingers) == 2 {
			g.dragging = false
			g.suppress = true
			g.shift.Set(0)
			g.blocked = g.blocked || g.outside || !g.content.Bounds().Contains(pos)
			g.initial = g.span()
		}
	case ui.TouchMoved:
		if !known || !g.enabled() {
			g.cancel()
			return
		}
		g.fingers[t.ID] = pos
		if g.app == "" || g.blocked || len(g.fingers) != 2 {
			return
		}
		before, after := g.initial, g.span()
		g.accepted = before.width-after.width >= max(48, before.width*.25) &&
			distance(before.center, after.center) <= max(24, before.width*.2)
	case ui.TouchEnded, ui.TouchCanceled:
		commit := known && t.Phase == ui.TouchEnded && g.accepted && !g.blocked && len(g.fingers) == 2 && g.enabled()
		delete(g.fingers, t.ID)
		if len(g.fingers) == 0 {
			g.blocked = false
		}
		if t.Phase == ui.TouchCanceled || !known || len(g.fingers) > 0 {
			g.cancel()
		}
		g.accepted = false
		if commit {
			g.desk.Back()
		}
	}
}

func (g *deskGestures) cancelScale() {
	if g.stop != nil {
		g.stop()
		g.stop = nil
	}
	g.scale = 0
}

// Trackpads and mobile report incremental scale without contact identity or
// an end phase. Only combine consecutive updates at a stable center.
func (g *deskGestures) pinch(p ui.Pinch) {
	c := g.desk.inputContext
	if !g.enabled() || len(g.fingers) > 0 || c.Modifiers() != 0 || p.Scale <= 0 {
		g.cancelScale()
		return
	}
	now := ui.Point{X: p.X, Y: p.Y}
	if g.stop != nil {
		g.stop()
	} else {
		g.center = now
		g.scale = 1
	}
	if distance(g.center, now) > 24 {
		g.cancelScale()
		return
	}
	g.scale *= p.Scale
	g.stop = c.After(180*time.Millisecond, func() {
		closeApp := g.scale > 0 && g.scale <= .7 && g.enabled() && c.Modifiers() == 0
		g.stop = nil
		g.scale = 0
		if closeApp {
			g.desk.Back()
		}
	})
}
