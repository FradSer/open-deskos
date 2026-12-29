package desk

import (
	"testing"
	"time"

	"github.com/FradSer/open-deskos/runtime/shell/assets"
	"github.com/egoist/mygo/ui"
)

func TestDeskInputPagesAndFocus(t *testing.T) {
	d, tt := newDeskTest(t, 1280, 776, "pixel", true)
	var mode string
	d.Send = func(method string, args []any, done func(any, error)) {
		if method == "odk-remote-publish-page-state" {
			mode = object(args[0]).text("mode")
		}
		done(fixture(method), nil)
	}
	press := func(key string) {
		d.Event("odk-remote-input", []any{record{"input": key}})
		tt.Frame()
	}
	press("primary")
	if !tt.Focused("Open Agent Sessions") || mode != "focus" {
		t.Errorf("primary did not focus widget, mode %q", mode)
	}
	press("right")
	if !tt.Focused("Open Pomodoro") {
		t.Errorf("direction did not focus the adjacent widget")
	}
	press("back")
	if tt.Focused("Open Pomodoro") || mode != "browse" {
		t.Errorf("back did not return to page navigation, mode %q", mode)
	}
	press("primary")
	press("page-next")
	if d.page.Peek() != "desk" || mode != "browse" {
		t.Errorf("right shoulder %s %s", d.page.Peek(), mode)
	}
	press("page-previous")
	if d.page.Peek() != "home" {
		t.Errorf("left shoulder %q", d.page.Peek())
	}
	press("primary")
	press("primary")
	if d.app.Peek() != "pi-sessions" {
		t.Errorf("primary did not open the focused app: %s", d.app.Peek())
	}
	checkUI(t, tt)
}

func TestDeskInputHonorsDisabledTargets(t *testing.T) {
	d, tt := newDeskTest(t, 1280, 776, "system", true)
	d.disabled.Set(map[string]bool{"odk.app.pi-sessions": true, "odk.app.futu": true})
	tt.Frame()
	d.input("primary", "")
	tt.Frame()
	if !tt.Focused("Open Pomodoro") {
		t.Fatal("disabled widget blocked the focus path")
	}
	d.input("right", "")
	tt.Frame()
	if tt.Focused("Open Futu holdings") {
		t.Fatal("disabled widget received focus")
	}
	checkUI(t, tt)
}

func TestDeskInputGuards(t *testing.T) {
	for _, state := range []string{"inactive", "hidden", "dialog", "draft"} {
		t.Run(state, func(t *testing.T) {
			d, tt := newDeskTest(t, 1280, 776, "system", true)
			switch state {
			case "inactive":
				tt.SetWindowActive(false)
			case "hidden":
				tt.SetWindowHidden(true)
			case "dialog":
				activate(t, tt, "Appearance")
			case "draft":
				activate(t, tt, "Switch to keyboard input")
				if err := tt.Focus("Message Personal Agent"); err != nil {
					t.Fatal(err)
				}
				tt.Type("保留草稿")
			}
			tt.Frame()
			mic := 0
			d.Send = func(method string, args []any, done func(any, error)) {
				if method == "odk-personal-agent-toggle" {
					mic++
				}
				done(fixture(method), nil)
			}
			d.Event("odk-personal-agent-mic", nil)
			d.Event("odk-remote-navigation", []any{record{"direction": "next"}})
			for _, key := range []string{"right", "primary", "primary", "mic"} {
				d.Event("odk-remote-input", []any{record{"input": key}})
				tt.Frame()
			}
			if d.page.Peek() != "home" || d.app.Peek() != "" || mic != 0 {
				t.Errorf("unexpected action %s %s mic=%d", d.page.Peek(), d.app.Peek(), mic)
			}
			if state == "draft" {
				tt.Key(0, ui.KeyLeft)
				tt.Type("好")
				tt.Frame()
				if !tt.Focused("Message Personal Agent") || !tt.HasText("保留草好稿") {
					t.Fatal(tt.Texts())
				}
			}
			checkUI(t, tt)
		})
	}
}

func TestDeskInputKeyboard(t *testing.T) {
	d, tt := newDeskTest(t, 1024, 600, "pixel", true)
	tt.Key(0, ui.KeyRight)
	tt.KeyRepeat(0, ui.KeyRight)
	tt.Frame()
	if d.page.Peek() != "desk" {
		t.Errorf("a held page key skipped %q", d.page.Peek())
	}
	tt.Key(0, ui.KeyEnd)
	tt.Frame()
	if d.page.Peek() != "reading" {
		t.Errorf("end %q", d.page.Peek())
	}
	tt.Key(0, ui.KeyHome)
	tt.Frame()
	activate(t, tt, "Open Agent Sessions")
	tt.Key(0, ui.KeyDown)
	tt.Frame()
	if !tt.Focused("Review the weekly report") {
		t.Errorf("first session not focused")
	}
	tt.Key(0, ui.KeyDown)
	tt.Frame()
	if !tt.Focused("Update the reading list") {
		t.Errorf("second session not focused")
	}
	tt.Key(0, ui.KeyEnter)
	tt.Advance(160 * time.Millisecond)
	if !tt.HasText("/demo/books") || d.sessions.key.Peek() == "" {
		t.Errorf("second session did not open %q", tt.Texts())
	}
	tt.Key(0, ui.KeyEscape)
	tt.Frame()
	if d.app.Peek() != "pi-sessions" || d.sessions.key.Peek() != "" {
		t.Fatalf("did not return to list %q", tt.Texts())
	}
	checkUI(t, tt)
}
func TestCompactVoiceAndReconnect(t *testing.T) {
	d, tt := newDeskTest(t, 320, 640, "pixel", true)
	mic := 0
	d.Send = func(method string, _ []any, done func(any, error)) {
		if method == "odk-personal-agent-toggle" {
			mic++
		}
		done(fixture(method), nil)
	}
	d.Event("odk-personal-agent-mic", nil)
	tt.Frame()
	if !d.agentOnly.Peek() || mic != 1 {
		t.Error("compact microphone failed to reveal the Agent")
	}
	d.Event("odk-personal-agent-status", []any{record{"state": "recording", "cancelInput": true}})
	tt.Frame()
	tt.SetWindowActive(false)
	d.Event("odk-personal-agent-mic", nil)
	if mic != 2 {
		t.Error("cannot stop a recording")
	}
	tt.SetWindowActive(true)
	d.agentOnly.Set(false)
	attempts := 0
	d.Retry = func() { attempts++ }
	d.Disconnect()
	tt.Frame()
	activate(t, tt, "Reconnect")
	if attempts != 1 || tt.HasText("Reconnect") {
		t.Fatal("expected one reconnect attempt")
	}
	checkUI(t, tt)
}
func TestLinkedDisplayBackAtRoot(t *testing.T) {
	if err := assets.Load(); err != nil {
		t.Fatal(err)
	}
	d := New(Options{Mobile: true})
	tt := ui.NewTester(d.View, 360, 640)
	defer tt.Close()
	tt.SetWindowActive(true)
	check := func(want bool) {
		t.Helper()
		tt.Advance(200 * time.Millisecond)
		if d.handlesBack() != want {
			t.Fatalf("handles back=%v expected %v: %q", d.handlesBack(), want, tt.Texts())
		}
	}
	check(true)
	tt.Key(0, ui.KeyEscape)
	check(false)
	activate(t, tt, "Appearance")
	check(true)
	tt.Key(0, ui.KeyEscape)
	check(false)
	tt.Advance(time.Second) // Let the sheet finish dismissing before the next tap.
	activate(t, tt, "Open Pomodoro")
	check(true)
	tt.Key(0, ui.KeyEscape)
	check(false)
	activate(t, tt, "Show Personal Agent")
	check(true)
	tt.Resize(1280, 776)
	check(false)
	checkUI(t, tt)
}
