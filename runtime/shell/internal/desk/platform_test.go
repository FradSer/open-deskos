package desk

import (
	"bytes"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/FradSer/open-deskos/runtime/shell/assets"
	"github.com/egoist/mygo"
	"github.com/egoist/mygo/plugins/sfsymbols"
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

func TestWindowToolbar(t *testing.T) {
	if err := assets.Load(); err != nil {
		t.Fatal(err)
	}
	for _, style := range []mygo.TitleBarStyle{"", mygo.TitleBarDefault, mygo.TitleBarHiddenInset} {
		d := New(Options{TitleBar: style, Retry: func() {}})
		tt := mountTestDesk(t, d, 1280, 776)
		unified := style == mygo.TitleBarHiddenInset
		if tt.HasText("Open DeskOS") == (style == mygo.TitleBarDefault) {
			t.Errorf("expected a single window title for style %q", style)
		}
		if got := tt.DragRegionAt(ui.Point{X: 400, Y: 24}); got != unified {
			t.Errorf("drag on toolbar for style %q: %v", style, got)
		}
		if !unified {
			continue
		}
		bar := ui.TitleBar{Height: 52, Left: 80, Bottom: 34}
		tt.SetTitleBar(bar)
		if title := touchArea(t, tt, "Open DeskOS"); title.X < bar.Left {
			t.Errorf("title overlaps window controls: %v", title)
		}
		tt.SetPreferences(ui.Preferences{TextScale: 2})
		d.Disconnect()
		d.gamepad.Set(true)
		for _, width := range []float32{320, 391, 421, 461, 521, 601, 681, 721, 801, 914} {
			tt.Resize(width, 540)
			tt.Frame()
			for _, name := range []string{"Appearance", "Built-in views", "Reconnect"} {
				item, ok := tt.AccessByRole(ui.RoleButton, name)
				r := item.Bounds
				if !ok || r.X < bar.Left || r.X+r.W > width || r.W < 43.999 || r.H < 44 || tt.DragRegionAt(r.Center()) {
					t.Errorf("%s at width %v has no independent touch target: %v", name, width, r)
				}
			}
		}
		tt.Resize(320, 540)
		nav := touchArea(t, tt, "Show Personal Agent")
		if nav.X < bar.Left {
			t.Errorf("navigation overlaps window controls: %v", nav)
		}
		tt.SetTitleBar(ui.TitleBar{})
		if touchArea(t, tt, "Show Personal Agent").X >= bar.Left {
			t.Error("window still reserves space in full screen")
		}
		activate(t, tt, "Appearance")
		if !d.picker.Peek() {
			t.Error("toolbar captured button press")
		}
		checkUI(t, tt)
	}
}

func TestToolbarMaterial(t *testing.T) {
	d, tt := newDeskTest(t, 1280, 776, "system", true)
	check := func(alpha uint8) {
		t.Helper()
		tt.Frame()
		img := tt.Image()
		if got := img.RGBAAt(420, 20).A; got != alpha {
			t.Errorf("toolbar alpha %v, want %v for %q", got, alpha, d.active.Peek())
		}
		if got := img.RGBAAt(3, 120).A; got != 255 {
			t.Errorf("reading area alpha %v", got)
		}
	}
	check(255)
	tt.SetVibrancy(true)
	check(0)
	for _, prefs := range []ui.Preferences{{HighContrast: true}, {ReduceTransparency: true}} {
		tt.SetPreferences(prefs)
		check(255)
	}
	tt.SetPreferences(ui.Preferences{})
	tt.SetDark(true)
	check(0)
	for _, theme := range themes[1:] {
		d.selected.Set(theme.id)
		check(255)
	}
	d.selected.Set("system")
	check(0)
	tt.SetVibrancy(false)
	check(255)
	checkUI(t, tt)
}

func TestAppearanceContextMenu(t *testing.T) {
	d, tt := newDeskTest(t, 1280, 776, "system", true)
	d.dir = t.TempDir()
	activate(t, tt, "Open Pomodoro")
	d.disabled.Set(map[string]bool{"odk.theme.instrument": true})
	open := func() {
		t.Helper()
		if err := tt.RightClick("Appearance"); err != nil {
			t.Fatal(err)
		}
		if !slices.Equal(tt.Menu(), []string{"System", "Pixel", "Instrument", "Border Beam", "Liquid Glass"}) {
			t.Fatalf("unexpected appearance menu %v", tt.Menu())
		}
	}
	choose := func(label string) {
		t.Helper()
		if err := tt.ChooseMenuItem(label); err != nil {
			t.Fatal(err)
		}
		tt.Advance(180 * time.Millisecond)
	}
	open()
	items := tt.SystemMenu().Items
	if !items[0].Checked || items[1].Checked || items[2].Enabled {
		t.Fatal("menu does not reflect current selection and availability")
	}
	d.disabled.Set(map[string]bool{"odk.theme.pixel": true})
	choose("Pixel")
	if d.selected.Peek() != "system" {
		t.Fatal("a stale choice changed the saved appearance")
	}
	d.disabled.Set(nil)
	open()
	choose("Pixel")
	if d.active.Peek() != "pixel" || d.picker.Peek() || d.app.Peek() != "pomodoro" || newAppearance(d.dir, "").selected.Peek() != "pixel" {
		t.Fatal("menu selection did not persist in the active App")
	}
	open()
	if !tt.SystemMenu().Items[1].Checked {
		t.Error("menu did not follow Pixel")
	}
	original := d.dir
	d.dir = filepath.Join(t.TempDir(), "file")
	if err := os.WriteFile(d.dir, nil, 0600); err != nil {
		t.Fatal(err)
	}
	choose("System")
	if !tt.HasText("Could not save this appearance.") {
		t.Error("no feedback when a menu choice could not be saved")
	}
	activate(t, tt, "Done")
	d.dir = original
	open()
	choose("System")
	if d.failed.Peek() || newAppearance(original, "").selected.Peek() != "system" {
		t.Error("reselecting a theme did not retry its failed save")
	}
	activate(t, tt, "Appearance")
	if !d.picker.Peek() {
		t.Error("ordinary click lost the touch dialog")
	}
	checkUI(t, tt)
}

func TestAppearanceKeyboardMenu(t *testing.T) {
	for _, native := range []bool{true, false} {
		d, tt := newDeskTest(t, 1280, 776, "system", true)
		tt.SetSystemMenus(native)
		if err := tt.Focus("Appearance"); err != nil {
			t.Fatal(err)
		}
		tt.Key(ui.Shift, ui.KeyF10)
		if native {
			if err := tt.ChooseMenuItem("Instrument"); err != nil {
				t.Fatal(err)
			}
		} else {
			d.disabled.Set(map[string]bool{"odk.theme.instrument": true})
			tt.Frame()
			if item, ok := tt.AccessByRole(ui.RoleMenuItemRadio, "Instrument"); !ok || !item.Disabled {
				t.Error("drawn menu did not update a disabled choice")
			}
			d.disabled.Set(nil)
			tt.Frame()
			activate(t, tt, "Instrument")
		}
		if d.active.Peek() != "instrument" || d.picker.Peek() || !tt.Focused("Appearance") {
			t.Errorf("appearance or focus lost after keyboard menu, native=%v", native)
		}
		checkUI(t, tt)
	}
}

func TestSystemSymbolTracksTheme(t *testing.T) {
	if err := assets.Load(); err != nil {
		t.Fatal(err)
	}
	a := newAppearance("", "system")
	tt := ui.NewTester(func() {
		a.bind()
		a.icon("settings", 22)
	}, 22, 22)
	defer tt.Close()
	for _, dark := range []bool{false, true} {
		tt.SetDark(dark)
		for _, id := range []string{"system", "pixel", "instrument", "border-beam", "liquid-glass", "system"} {
			a.selected.Set(id)
			tt.Frame()
			ref := ui.NewTester(func() {
				b := newAppearance("", id)
				b.bind()
				if id == "system" && sfsymbols.Available() {
					sfsymbols.Symbol("gearshape").Size(22).Fallback(assets.Icon("settings", false))
				} else {
					ui.Icon(assets.Icon("settings", id == "pixel")).Style(s.Width(22), s.Height(22))
				}
			}, 22, 22)
			ref.SetDark(dark)
			ref.Frame()
			if !bytes.Equal(tt.Image().Pix, ref.Image().Pix) {
				t.Errorf("settings icon does not match %s (dark=%v)", id, dark)
			}
			ref.Close()
		}
	}
	checkUI(t, tt)
}
