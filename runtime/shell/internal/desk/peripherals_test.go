package desk

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

func TestPeripheralStatusWithoutCapture(t *testing.T) {
	for _, theme := range []string{"system", "pixel"} {
		t.Run(theme, func(t *testing.T) {
			d, tt := newDeskTest(t, 1024, 600, theme, false)
			camera := record{"present": true}
			queries := 0
			d.Send = func(method string, args []any, done func(any, error)) {
				switch method {
				case "odk-camera-frame":
					t.Fatal("status must never request a camera frame")
				case "odk-camera-status":
					if len(args) > 0 {
						t.Fatal("unexpected camera arguments")
					}
					queries++
					done(camera, nil)
				default:
					done(fixture(method), nil)
				}
			}
			d.Event("ready", nil)
			tt.Frame()
			check := func(remote, camera string) {
				t.Helper()
				tt.Frame()
				button, ok := tt.AccessByRole(ui.RoleButton, "Devices")
				if !ok || !strings.Contains(button.Description, remote) || !strings.Contains(button.Description, camera) {
					t.Errorf("unavailable Devices description for %s and %s: %q", remote, camera, button.Description)
				}
			}
			for _, state := range []struct{ wire, display string }{
				{"usb", "Remote USB"}, {"wireless", "Remote wireless"}, {"syncing", "Remote synchronizing"},
				{"disconnected", "Remote disconnected"}, {"unrecognized", "Remote unavailable"},
			} {
				d.Event("odk-remote-link-state", []any{record{"state": state.wire}})
				check(state.display, "P4 camera detected")
			}
			if queries != 1 {
				t.Fatalf("initial status calls %d", queries)
			}
			d.Event("odk-remote-link-state", []any{record{"state": "usb"}})
			instant := time.Date(2026, time.December, 26, 12, 10, 0, 0, time.Local)
			camera = record{"present": false, "capturedAt": float64(instant.UnixMilli())}
			d.refreshAll(15)
			check("Remote USB", "P4 camera not detected")
			activate(t, tt, "Devices")
			if !tt.HasText("Remote USB") || !tt.HasText("P4 camera not detected") || !tt.HasText("Cached frame") || !tt.HasText("12:10") {
				t.Fatalf("device and cache state lost %q", tt.Texts())
			}
			camera = record{"present": true}
			activate(t, tt, "Refresh")
			check("Remote USB", "P4 camera detected")
			if tt.HasText("Cached frame") {
				t.Fatal("old frame time survived a refresh")
			}
			d.Disconnect()
			check("Remote unavailable", "P4 camera unavailable")
			tt.Key(0, ui.KeyEscape)
			tt.Frame()
			if d.app.Peek() != "" {
				t.Fatal("offline Devices trapped keyboard input")
			}
			activate(t, tt, "Open Pomodoro")
			if d.app.Peek() != "pomodoro" {
				t.Fatal("offline Devices blocked direct input")
			}
			checkUI(t, tt)
		})
	}
}

func TestPeripheralControlsFitSmallWindows(t *testing.T) {
	for _, width := range []float32{421, 461, 681, 721, 914} {
		t.Run(fmt.Sprintf("%.0f", width), func(t *testing.T) {
			d, tt := newDeskTest(t, width, 480, "pixel", false)
			d.gamepad.Set(true)
			tt.SetPreferences(ui.Preferences{TextScale: 1.5})
			tt.Frame()
			for _, name := range []string{"Devices", "Appearance", "Built-in views"} {
				item, ok := tt.AccessByRole(ui.RoleButton, name)
				if !ok || item.Bounds.W < item.UnclippedBounds.W-1 || item.Bounds.H < 44 {
					t.Errorf("%s clipped: %+v", name, item.Bounds)
				}
			}
			checkUI(t, tt)
		})
	}
}
