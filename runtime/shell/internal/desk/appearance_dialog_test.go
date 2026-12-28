package desk

import (
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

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
