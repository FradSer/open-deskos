//go:build !android && !ios

package main

import (
	"reflect"
	"testing"
	"time"

	"github.com/egoist/mygo"
)

type panelProbe struct {
	bounds                                           mygo.Rectangle
	hidden, closed, minimized, maximized, background bool
	drop                                             int
	events                                           []string
}

func (p *panelProbe) IsDestroyed() bool      { return p.closed }
func (p *panelProbe) IsVisible() bool        { return !p.hidden }
func (p *panelProbe) IsMinimized() bool      { return p.minimized }
func (p *panelProbe) IsFocused() bool        { return !p.background }
func (p *panelProbe) IsMaximized() bool      { return p.maximized }
func (p *panelProbe) Bounds() mygo.Rectangle { return p.bounds }
func (p *panelProbe) Unmaximize() {
	p.events = append(p.events, "restore")
	p.maximized = false
}
func (p *panelProbe) SetFullScreen(v bool) {
	if v {
		p.events = append(p.events, "fullscreen")
	}
}
func (p *panelProbe) SetBounds(b mygo.Rectangle) {
	p.events = append(p.events, "bounds")
	if p.drop == 0 {
		p.bounds = b
	} else {
		p.drop--
	}
}

func TestPanelCorrection(t *testing.T) {
	full := mygo.Rectangle{X: -1280, Y: 30, Width: 1280, Height: 800}
	area := full
	area.Height -= 40
	offset := full
	offset.Y++
	for _, tc := range []struct {
		name  string
		probe panelProbe
		want  []string
	}{
		{"work area with first request dropped", panelProbe{bounds: area, maximized: true, drop: 1}, []string{"restore", "fullscreen", "bounds", "fullscreen", "bounds"}},
		{"origin alone differs", panelProbe{bounds: offset}, []string{"fullscreen", "bounds"}},
		{"background keeps focus elsewhere", panelProbe{bounds: area, background: true}, []string{"bounds"}},
		{"covered", panelProbe{bounds: full}, nil},
		{"closed", panelProbe{closed: true}, nil},
		{"hidden", panelProbe{hidden: true}, nil},
		{"minimized", panelProbe{minimized: true}, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var checks int
			correctPanel(&tc.probe, full, func(delay time.Duration, check func()) {
				checks++
				if checks > 2 {
					t.Fatal("correction continued after the window settled")
				}
				if want := []time.Duration{600 * time.Millisecond, 400 * time.Millisecond}[checks-1]; delay != want {
					t.Fatalf("check %d after %v, want %v", checks, delay, want)
				}
				check()
			})
			if checks == 0 || !reflect.DeepEqual(tc.probe.events, tc.want) || tc.want != nil && tc.probe.bounds != full {
				t.Fatalf("checks=%d, panel=%+v", checks, tc.probe)
			}
		})
	}
}

func TestPanelBoundedRetry(t *testing.T) {
	probe := &panelProbe{drop: 9}
	attempts := 0
	correctPanel(probe, mygo.Rectangle{Width: 1280, Height: 800}, func(delay time.Duration, check func()) {
		attempts++
		if attempts > 8 || attempts > 1 && delay != 400*time.Millisecond {
			t.Fatalf("unexpected attempt %d after %v", attempts, delay)
		}
		check()
	})
	if attempts != 8 || probe.drop != 1 {
		t.Fatalf("attempts=%d, probe=%+v", attempts, probe)
	}
}

func TestPanelOrdinaryWindow(t *testing.T) {
	settleWindowsPanel(nil, false)
}
