package desk

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/FradSer/open-deskos/runtime/shell/assets"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/mobile"
)

func TestMobileAppearanceSheet(t *testing.T) {
	if err := assets.Load(); err != nil {
		t.Fatal(err)
	}
	mobile.SetLook(mobile.Material)
	defer mobile.SetLook(mobile.Automatic)
	d := New(Options{Mobile: true, StateDir: t.TempDir(), Disabled: []string{"odk.theme.instrument"}})
	tt := mountTestDesk(t, d, 412, 914)
	tt.SetInsets(32, 0, 26, 0)
	activate(t, tt, "Appearance")
	tt.Advance(time.Second)
	sheet, ok := tt.AccessByRole(ui.RoleDialog, "Appearance settings")
	r := sheet.Bounds
	if !ok || r.W != 412 || r.Y < 32 || r.Y+r.H != 914 {
		t.Fatalf("expected a bottom sheet, got %v", r)
	}
	if choice, ok := tt.AccessByRole(ui.RoleRadio, "Instrument"); !ok || !choice.Disabled {
		t.Fatal("disabled theme was available in the sheet")
	}
	at := touchArea(t, tt, "Pixel").Center()
	before := tt.Image().RGBAAt(int(at.X), int(at.Y))
	tt.FingerDown(at)
	tt.Advance(120 * time.Millisecond)
	if tt.Image().RGBAAt(int(at.X), int(at.Y)) == before {
		t.Error("no touch feedback at the press point")
	}
	tt.FingerUp(at)
	tt.Advance(180 * time.Millisecond)
	if current, ok := tt.AccessByRole(ui.RoleDialog, "Appearance settings"); !ok || current.ID != sheet.ID || d.active.Peek() != "pixel" {
		t.Fatal("changing the theme replaced the open sheet")
	}
	tt.Key(0, ui.KeyEscape)
	tt.Advance(time.Second)
	if d.picker.Peek() || !d.agentOnly.Peek() {
		t.Fatal("Back should dismiss only the sheet")
	}
	activate(t, tt, "Appearance")
	if r := touchArea(t, tt, "Appearance settings"); r.W >= 412 || r.Y+r.H >= 914 {
		t.Fatalf("Pixel did not open the original dialog: %v", r)
	}
	edge := ui.Point{X: 1, Y: 440}
	tt.FingerDown(edge)
	tt.FingerCancel()
	if !d.picker.Peek() {
		t.Fatal("a cancelled edge touch dismissed the dialog before Android sent Back")
	}
	tt.Key(0, ui.KeyEscape)
	tt.Frame()
	if d.picker.Peek() || !d.agentOnly.Peek() {
		t.Fatal("Back navigated past the appearance dialog")
	}
	activate(t, tt, "Appearance")
	tt.FingerDown(edge)
	tt.FingerUp(edge)
	if d.picker.Peek() || !d.agentOnly.Peek() {
		t.Fatal("a tap outside must dismiss only the dialog")
	}
	activate(t, tt, "Appearance")
	activate(t, tt, "System")
	activate(t, tt, "Done")
	activate(t, tt, "Appearance")
	tt.Advance(time.Second)
	r = touchArea(t, tt, "Appearance settings")
	fingerSwipe(tt, ui.Point{X: r.Center().X, Y: r.Y + 12}, 0, r.H*.75, false)
	if d.picker.Peek() || !d.agentOnly.Peek() {
		t.Fatal("a downward swipe should dismiss only the sheet")
	}
	checkUI(t, tt)
}

func TestMobileAppearanceSheetInLandscape(t *testing.T) {
	if err := assets.Load(); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(t.TempDir(), "blocked")
	if err := os.WriteFile(file, nil, 0600); err != nil {
		t.Fatal(err)
	}
	d := New(Options{Mobile: true, StateDir: file})
	tt := mountTestDesk(t, d, 320, 640)
	tt.SetPreferences(ui.Preferences{TextScale: 1.5, ReduceMotion: true})
	activate(t, tt, "Appearance")
	tt.Resize(640, 320)
	tt.SetInsets(24, 40, 24, 0)
	tt.Advance(time.Second)
	tt.Scroll(touchArea(t, tt, "Appearance settings").Center(), 0, 360)
	tt.Advance(300 * time.Millisecond)
	activate(t, tt, "Liquid Glass")
	if d.active.Peek() != "liquid-glass" || !tt.HasText("Could not save this appearance.") {
		t.Fatal("the last theme or save error was inaccessible")
	}
	if r := touchArea(t, tt, "Done"); r.X+r.W > 600 || r.Y+r.H > 296 || r.H < 44 {
		t.Fatalf("Done is behind the system bars: %v", r)
	}
	activate(t, tt, "Done")
	if d.picker.Peek() {
		t.Fatal("Done left the sheet open")
	}
	checkUI(t, tt)
}

func TestShortAppearanceDialog(t *testing.T) {
	for _, theme := range []string{"system", "pixel"} {
		t.Run(theme, func(t *testing.T) {
			d, tt := newDeskTest(t, 320, 340, theme, true)
			d.dir = t.TempDir()
			activate(t, tt, "Appearance")
			check := func() {
				t.Helper()
				panel := touchArea(t, tt, "Appearance settings")
				done := touchArea(t, tt, "Done")
				size := d.viewport.Get()
				if panel.X < 0 || panel.Y < 0 || panel.X+panel.W > size.Width || panel.Y+panel.H > size.Height || done.H < 44 || done.Y+done.H > size.Height {
					t.Fatalf("Appearance panel %v or Done button %v does not fit %v", panel, done, size)
				}
			}
			check()
			tt.Resize(640, 360)
			tt.SetPreferences(ui.Preferences{TextScale: 1.5, ReduceMotion: true})
			tt.Advance(180 * time.Millisecond)
			check()
			tt.Scroll(touchArea(t, tt, "Appearance settings").Center(), 0, 360)
			tt.Advance(300 * time.Millisecond)
			activate(t, tt, "Liquid Glass")
			if d.active.Peek() != "liquid-glass" {
				t.Fatal("last theme could not be selected")
			}
			tt.Resize(800, 320)
			tt.Advance(180 * time.Millisecond)
			check()
			activate(t, tt, "Done")
			if d.picker.Peek() {
				t.Fatal("Done did not close the dialog")
			}
			checkUI(t, tt)
		})
	}
}
