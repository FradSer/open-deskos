package mobile

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/FradSer/open-deskos/runtime/shell/assets"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/mobile"
)

func TestShortKeyboard(t *testing.T) {
	mobile.SetLook(mobile.Material)
	defer mobile.SetLook(mobile.Automatic)
	if err := assets.Load(); err != nil {
		t.Fatal(err)
	}
	task := map[string]any{"id": strings.Repeat("a", 64), "at": 3, "text": "Ready", "sources": []any{map[string]any{
		"key": "host/tool", "revision": strings.Repeat("b", 64), "threadId": "release", "sessionName": "Build release",
		"sessionId": "10000000-abcd-4000-b000-000000000001",
	}}}
	live, err := json.Marshal(snapshot{Revision: 1, Frame: map[string]any{
		"state": "idle", "textInput": true, "replyInput": true, "remote": map[string]any{"state": "live", "messages": []any{task}},
	}})
	if err != nil {
		t.Fatal(err)
	}
	const field = "Message Personal Agent"
	for _, theme := range []string{"system", "pixel", "instrument", "border-beam", "liquid-glass"} {
		t.Run(theme, func(t *testing.T) {
			dir := t.TempDir()
			if err := os.WriteFile(filepath.Join(dir, "appearance.json"), []byte(`{"theme":"`+theme+`"}`), 0600); err != nil {
				t.Fatal(err)
			}
			d, push := NewDesk(dir, nil, nil)
			tt := ui.NewTester(d.View, 720, 540)
			defer tt.Close()
			tt.SetWindowActive(true)
			tt.SetPreferences(ui.Preferences{TextScale: 1.5, ReduceMotion: true})
			push(live)
			tt.Advance(100 * time.Millisecond)
			click := func(name string) {
				t.Helper()
				if err := tt.Click(name); err != nil {
					t.Fatal(err, tt.Texts())
				}
			}
			edit := func(text string) {
				t.Helper()
				if err := tt.Focus(field); err != nil {
					t.Fatal(err)
				}
				tt.Type(text)
			}
			check := func(w, h float32, draft string, blocked bool, actions ...string) {
				t.Helper()
				tt.Resize(w, h)
				tt.Advance(100 * time.Millisecond)
				for _, label := range append(actions, field, "Send message") {
					a, ok := tt.AccessNamed(label)
					b := a.Bounds
					if !ok || b.W < 43.5 || b.H < 43.5 || b.W < a.UnclippedBounds.W-1 || b.H < a.UnclippedBounds.H-1 {
						t.Errorf("%s at %.0fx%.0f: visible %v, full %v", label, w, h, b, a.UnclippedBounds)
					}
				}
				f, _ := tt.AccessNamed(field)
				if caret, ok := tt.TextCaret(); !ok || !f.Bounds.Contains(caret.Center()) || f.Value != draft || !tt.Focused(field) {
					t.Errorf("draft %q, field %v, caret %v, active %v", f.Value, f.Bounds, caret, ok)
				}
				if send, ok := tt.AccessNamed("Send message"); !ok || send.Disabled != blocked {
					t.Errorf("send disabled = %v, want %v", send.Disabled, blocked)
				}
			}
			click("View task: Build release")
			edit("保留 draft")
			check(720, 220, "保留 draft", false, "Back to conversation")
			// Edge-to-edge Android can keep the full window and reserve the
			// keyboard in the safe area instead of resizing the window.
			tt.SetInsets(24, 48, 214, 49)
			check(851, 393, "保留 draft", false, "Back to conversation")
			tt.SetInsets(0, 0, 0, 0)
			click("Back to conversation")
			tt.Resize(720, 540)
			tt.Advance(100 * time.Millisecond)
			click("Reply to Build release")
			edit("\n2\n3\n4\n5")
			const draft = "保留 draft\n2\n3\n4\n5"
			check(720, 220, draft, false, "Cancel reply")
			tt.Resize(720, 540)
			tt.Compose("试", 1)
			check(720, 220, draft, false, "Cancel reply")
			tt.Compose("", 0)
			tt.SetInsets(24, 48, 214, 49)
			check(851, 393, draft, false, "Cancel reply")
			tt.SetInsets(0, 0, 0, 0)
			push([]byte(`{"revision":2,"frame":{"state":"unavailable"}}`))
			check(720, 180, draft, true, "Cancel reply", "Check status")
			if button, ok := tt.AccessNamed("Jump to latest"); ok {
				log, _ := tt.AccessNamed("Conversation")
				if button.Bounds.Y < log.Bounds.Y {
					t.Errorf("latest button %v covers the header above %v", button.Bounds, log.Bounds)
				}
			}
			if err := tt.Focus("Conversation"); err != nil {
				t.Fatal(err)
			}
			before, _ := tt.Find("Ready")
			tt.Key(0, ui.KeyPageDown)
			tt.Advance(100 * time.Millisecond)
			if after, ok := tt.Find("Ready"); !ok || after.Y >= before.Y {
				t.Errorf("Page Down did not scroll the conversation: %v to %v", before, after)
			}
			click("Cancel reply")
			tt.SetScale(2.75)
			tt.SetInsets(49, 0, 332, 0)
			check(393, 851, draft, true, "Check status")
			tt.SetInsets(24, 48, 214, 49)
			check(851, 393, draft, true, "Check status")
			tt.SetPreferences(ui.Preferences{TextScale: 2, ReduceMotion: true})
			check(851, 393, draft, true, "Check status")
			if _, ok := tt.Find("Desk controls"); ok {
				t.Error("the top bar occupies the editor area")
			}
			for _, label := range []string{field, "Send message", "Check status"} {
				item, _ := tt.AccessNamed(label)
				if b := item.Bounds; b.Y < 24 || b.Y+b.H > 393-214 {
					t.Errorf("%s outside landscape safe area: %v", label, b)
				}
			}
			tt.SetInsets(0, 0, 0, 0)
			check(360, 640, draft, true, "Check status")
			if _, ok := tt.Find("Appearance"); !ok {
				t.Error("the top bar did not return with the regular layout")
			}
			if _, ok := tt.AccessByRole(ui.RoleHeading, "Personal Agent"); !ok {
				t.Error("missing regular header")
			}
			if _, ok := tt.AccessNamed("Cancel reply"); ok {
				t.Error("reply still active")
			}
			push([]byte(`{"revision":3,"frame":{"state":"unavailable","needsLocalNetwork":true}}`))
			check(360, 640, draft, true, "Connect")
			check(720, 180, draft, true, "Connect")
			push([]byte(`{"revision":4,"frame":{"state":"idle","textInput":true}}`))
			check(360, 640, draft, false)
		})
	}
}
