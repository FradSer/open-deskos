package desk

import (
	"runtime"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

func touchArea(t *testing.T, tt *ui.Tester, label string) ui.Rect {
	t.Helper()
	r, ok := tt.Find(label)
	if !ok {
		t.Fatalf("cannot find %s %q", label, tt.Texts())
	}
	return r
}

func fingerSwipe(tt *ui.Tester, from ui.Point, dx, dy float32, cancel bool) {
	to := ui.Point{X: from.X + dx, Y: from.Y + dy}
	tt.FingerDown(from)
	tt.FingerMove(to)
	if cancel {
		tt.FingerCancel()
	} else {
		tt.FingerUp(to)
	}
	tt.Advance(100 * time.Millisecond)
}

func TestGestureHandle(t *testing.T) {
	for _, kind := range []string{"short", "down", "horizontal", "diagonal", "cancel", "content", "resize", "blur", "hidden", "picker", "secondary", "up"} {
		t.Run(kind, func(t *testing.T) {
			d, tt := newDeskTest(t, 1024, 600, "pixel", true)
			activate(t, tt, "Open Weather")
			start := touchArea(t, tt, "Back").Center()
			app := touchArea(t, tt, "Weather")
			move := start
			move.Y -= 96
			switch kind {
			case "short":
				move.Y = start.Y - 30
			case "down":
				move.Y = start.Y + 96
			case "horizontal":
				move.Y = start.Y
				move.X += 90
			case "diagonal":
				move.X += 100
			case "content":
				start = app.Center()
				move = start
				move.Y -= 96
			}
			tt.FingerDown(start)
			tt.FingerMove(move)
			tt.Frame()
			if d.app.Peek() != "weather" {
				t.Fatal("returned before release")
			}
			switch kind {
			case "cancel":
				tt.FingerCancel()
			case "resize":
				tt.Resize(1080, 620)
			case "blur":
				tt.SetWindowActive(false)
				tt.Frame()
				tt.SetWindowActive(true)
			case "hidden":
				tt.SetWindowHidden(true)
				tt.Frame()
				tt.SetWindowHidden(false)
			case "picker":
				d.picker.Set(true)
				tt.Frame()
				d.picker.Set(false)
			case "secondary":
				tt.Touch(1, ui.TouchBegan, start)
				tt.Touch(2, ui.TouchBegan, app.Center())
				tt.Touch(2, ui.TouchEnded, app.Center())
				tt.Touch(1, ui.TouchEnded, start)
			}
			if kind != "cancel" {
				tt.FingerUp(move)
			}
			tt.Advance(120 * time.Millisecond)
			if kind == "up" {
				if d.app.Peek() != "" || !tt.Focused("Open Weather") {
					t.Fatalf("return didn't restore source %s", d.app.Peek())
				}
			} else if d.app.Peek() != "weather" {
				t.Errorf("%s gesture closed app", kind)
			}
			checkUI(t, tt)
		})
	}
}

func TestGesturePages(t *testing.T) {
	d, tt := newDeskTest(t, 1280, 776, "system", true)
	handle := touchArea(t, tt, "Home, page 1 of 3").Center()
	for _, p := range []ui.Point{{X: -42}, {Y: -60}, {X: -56, Y: -75}} {
		fingerSwipe(tt, handle, p.X, p.Y, false)
		if d.page.Peek() != "home" {
			t.Fatalf("invalid drag changed page to %q", d.page.Peek())
		}
	}
	fingerSwipe(tt, handle, -95, 0, true)
	if d.page.Peek() != "home" {
		t.Fatal("cancelled drag changed page")
	}
	fingerSwipe(tt, handle, -95, 0, false)
	if d.page.Peek() != "desk" {
		t.Fatalf("left swipe %q", d.page.Peek())
	}
	fingerSwipe(tt, handle, 95, 0, false)
	if d.page.Peek() != "home" {
		t.Fatalf("right swipe %q", d.page.Peek())
	}
	tile := touchArea(t, tt, "Open Pomodoro").Center()
	fingerSwipe(tt, tile, -42, 0, false)
	if d.app.Peek() != "" || d.page.Peek() != "home" {
		t.Fatalf("short swipe clicked or turned page %q %q", d.app.Peek(), d.page.Peek())
	}
	fingerSwipe(tt, tile, -205, 0, false)
	if d.app.Peek() != "" || d.page.Peek() != "desk" {
		t.Fatalf("widget swipe %q %q", d.app.Peek(), d.page.Peek())
	}
	overview := touchArea(t, tt, "Overview").Center()
	tt.Drag(overview, ui.Point{X: overview.X + 200, Y: overview.Y})
	tt.Frame()
	if d.page.Peek() != "home" {
		t.Fatalf("overview drag %q", d.page.Peek())
	}
	checkUI(t, tt)
}

func TestGestureTouchPinch(t *testing.T) {
	for _, kind := range []string{"parallel", "spread", "short", "drift", "third", "foreign", "cancel", "resize", "blur", "dialog", "valid"} {
		t.Run(kind, func(t *testing.T) {
			d, tt := newDeskTest(t, 1024, 600, "system", true)
			activate(t, tt, "Open Weather")
			c := touchArea(t, tt, "Weather").Center()
			send := func(id uint64, phase ui.TouchPhase, x, y float32) {
				tt.Touch(id, phase, ui.Point{X: c.X + x, Y: c.Y + y})
			}
			send(1, ui.TouchBegan, -100, 0)
			send(2, ui.TouchBegan, 100, 0)
			a, b, dy := float32(-60), float32(60), float32(0)
			switch kind {
			case "parallel":
				a, b, dy = -100, 100, -80
			case "spread":
				a, b = -140, 140
			case "short":
				a, b = -80, 80
			case "drift":
				a, b = 20, 140
			}
			send(1, ui.TouchMoved, a, dy)
			send(2, ui.TouchMoved, b, dy)
			// Some systems emit PointerZoom in addition to raw contact events.
			tt.Pinch(c, .60)
			tt.Advance(300 * time.Millisecond)
			if d.app.Peek() != "weather" {
				t.Fatal("pinch returned before release")
			}
			switch kind {
			case "third":
				send(3, ui.TouchBegan, 0, 0)
				send(3, ui.TouchEnded, 0, 0)
			case "foreign":
				tt.Touch(3, ui.TouchBegan, ui.Point{X: 12, Y: 86})
				tt.Touch(3, ui.TouchEnded, ui.Point{X: 12, Y: 86})
			case "cancel":
				send(1, ui.TouchCanceled, a, dy)
			case "resize":
				tt.Resize(1050, 600)
			case "blur":
				tt.SetWindowActive(false)
				tt.Frame()
				tt.SetWindowActive(true)
			case "dialog":
				d.picker.Set(true)
				tt.Frame()
				d.picker.Set(false)
			}
			send(1, ui.TouchEnded, a, dy)
			send(2, ui.TouchEnded, b, dy)
			tt.Advance(250 * time.Millisecond)
			if (d.app.Peek() == "") != (kind == "valid") {
				t.Errorf("wrong result %q for %q", d.app.Peek(), kind)
			}
			checkUI(t, tt)
		})
	}
}

func TestGestureTrackpad(t *testing.T) {
	d, tt := newDeskTest(t, 1280, 776, "system", true)
	activate(t, tt, "Open Weather")
	c := touchArea(t, tt, "Weather").Center()
	tt.Scroll(c, 0, -100)
	tt.HoldModifiers(ui.Ctrl)
	tt.Pinch(c, .50)
	tt.Advance(350 * time.Millisecond)
	tt.HoldModifiers(0)
	for range 3 {
		tt.Pinch(c, .80)
		tt.Advance(450 * time.Millisecond)
	}
	if d.app.Peek() != "weather" {
		t.Fatal("unrelated gestures accumulated into a pinch")
	}
	if runtime.GOOS != "windows" {
		tt.Pinch(c, .80)
		tt.Pinch(c, .80)
		tt.Advance(350 * time.Millisecond)
		if d.app.Peek() != "" {
			t.Fatal("trackpad contraction did not return")
		}
	}
	checkUI(t, tt)
}

func TestGestureReleasedContacts(t *testing.T) {
	d, tt := newDeskTest(t, 1024, 600, "system", true)
	activate(t, tt, "Open Weather")
	c := touchArea(t, tt, "Weather").Center()
	p := func(offset float32) ui.Point { return ui.Point{X: c.X + offset, Y: c.Y} }
	tt.Touch(8, ui.TouchBegan, ui.Point{X: 140, Y: c.Y})
	tt.Touch(8, ui.TouchMoved, p(-100))
	tt.Touch(9, ui.TouchBegan, p(100))
	tt.Touch(8, ui.TouchMoved, p(-60))
	tt.Touch(9, ui.TouchMoved, p(60))
	tt.Touch(8, ui.TouchEnded, p(-60))
	tt.Touch(9, ui.TouchEnded, p(60))
	if d.app.Peek() != "weather" {
		t.Fatal("foreign contact became a pinch")
	}
	tt.Touch(1, ui.TouchBegan, p(-100))
	tt.Touch(2, ui.TouchBegan, p(100))
	tt.Touch(1, ui.TouchCanceled, p(-100))
	tt.Touch(2, ui.TouchEnded, p(100))
	start := touchArea(t, tt, "Back").Center()
	tt.Drag(start, ui.Point{X: start.X, Y: start.Y - 100})
	tt.Frame()
	if d.app.Peek() != "" {
		t.Fatal("lifted contacts blocked a mouse return")
	}
	checkUI(t, tt)
}

func TestGestureTrackpadPages(t *testing.T) {
	d, tt := newDeskTest(t, 1280, 776, "pixel", true)
	over := touchArea(t, tt, "Overview").Center()
	send := func(phase ui.ScrollPhase, x, y float32, momentum bool) {
		tt.SendScroll(over, ui.ScrollEvent{DX: x, DY: y, Phase: phase, Precise: true, Momentum: momentum})
		tt.Frame()
	}
	send(ui.ScrollBegan, 0, 0, false)
	send(ui.ScrollMoved, 205, 0, false)
	send(ui.ScrollCanceled, 0, 0, false)
	send(ui.ScrollBegan, 0, 0, false)
	send(ui.ScrollMoved, 24, 210, false)
	send(ui.ScrollEnded, 0, 0, false)
	if d.page.Peek() != "home" {
		t.Fatal("vertical or canceled gesture changed page")
	}
	send(ui.ScrollBegan, 0, 0, false)
	send(ui.ScrollMoved, 100, 2, false)
	send(ui.ScrollMoved, 102, 0, false)
	if d.page.Peek() != "home" {
		t.Fatal("page changed before release")
	}
	send(ui.ScrollEnded, 0, 0, false)
	send(ui.ScrollNoPhase, 300, 0, true)
	if d.page.Peek() != "desk" {
		t.Errorf("trackpad %q", d.page.Peek())
	}
	checkUI(t, tt)
}

func TestGestureCompactVerticalScroll(t *testing.T) {
	d, tt := newDeskTest(t, 320, 540, "pixel", true)
	before := touchArea(t, tt, "Overview")
	fingerSwipe(tt, before.Center(), 0, -103, false)
	after := touchArea(t, tt, "Overview")
	if after.Y >= before.Y || d.page.Peek() != "home" || d.app.Peek() != "" {
		t.Fatalf("vertical scroll blocked %v %v", before, after)
	}
	checkUI(t, tt)
}

func TestGestureHandleKeyboard(t *testing.T) {
	d, tt := newDeskTest(t, 1024, 600, "system", true)
	for _, key := range []ui.Key{ui.KeyEnter, ui.KeySpace, ui.KeyUp} {
		activate(t, tt, "Open Weather")
		if err := tt.Focus("Back"); err != nil {
			t.Fatal(err)
		}
		tt.KeyRepeat(0, key)
		tt.Frame()
		if d.app.Peek() != "weather" {
			t.Fatalf("held key %v returned", key)
		}
		tt.Key(0, key)
		tt.Frame()
		if d.app.Peek() != "" {
			t.Fatalf("key %v did not return", key)
		}
	}
	checkUI(t, tt)
}
