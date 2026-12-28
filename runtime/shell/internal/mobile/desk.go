package mobile

import (
	"github.com/FradSer/open-deskos/runtime/shell/internal/desk"
	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
)

// NewDesk binds the native desk to one Android application process.
func NewDesk(stateDir string, call Call, post func(func())) (*desk.Desk, func([]byte)) {
	home, development := ui.NewSignal(false), ui.NewSignal(false)
	link := newSession(call, post, func(h, d bool) {
		home.Set(h)
		development.Set(d)
	})
	var d *desk.Desk
	d = desk.New(desk.Options{
		Mobile: true, StateDir: stateDir, Send: link.Send,
		HomeVisible: home.Get, Development: development.Get,
		HomeSettings: func() { link.HomeSettings(func() { d.Event("error", nil) }) },
	})
	return d, func(data []byte) {
		if frame := link.Push(data); frame != nil {
			d.Event("odk-personal-agent-status", []any{frame})
		}
	}
}

// BindBars keeps Android's edge-to-edge status and navigation icons legible
// even when the desk overrides a light system appearance with a dark theme.
func BindBars(set func(mygo.BarStyle)) {
	c := ui.Current()
	ui.Watch(func() bool { return c.Theme().Dark }, func(dark, _ bool) {
		if dark {
			set(mygo.BarStyleLight)
		} else {
			set(mygo.BarStyleDark)
		}
	})
}
