package desk

import (
	"math"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/FradSer/open-deskos/runtime/shell/assets"
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

func TestAppearanceFollowsPlatformAndRemembersPixel(t *testing.T) {
	if err := assets.Load(); err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	a := newAppearance(dir, "")
	var current *ui.Context
	tt := ui.NewTester(func() {
		current = ui.Current()
		a.bind()
		ui.Button("Appearance").OnClick(func() { a.picker.Set(true) })
		a.dialog()
	}, 600, 640)
	tt.SetDark(false)
	if current.Theme().Dark || a.active.Get() != "system" {
		t.Fatal("system by default")
	}
	tt.SetDark(true)
	if !current.Theme().Dark {
		t.Fatal("missed appearance change")
	}
	click := func(label string) {
		t.Helper()
		if err := tt.Click(label); err != nil {
			t.Fatal(err, tt.Texts())
		}
	}
	click("Appearance")
	click("Pixel")
	if current.Theme().Font != "Zpix" || current.Theme().Radius != 0 {
		t.Fatalf("Pixel: %+v", current.Theme())
	}
	click("Done")
	if newAppearance(dir, "").selected.Peek() != "pixel" {
		t.Fatal("preference not saved")
	}
	if newAppearance(dir, "instrument").selected.Peek() != "instrument" {
		t.Fatal("launch override ignored")
	}
	click("Appearance")
	click("System")
	click("Done")
	tt.SetDark(false)
	tt.SetPreferences(ui.Preferences{Accent: s.Hex("#048576"), TextScale: 1.3})
	if current.Theme().Dark || current.Theme().Font != "" || current.Theme().FontSize <= ui.LightTheme().FontSize {
		t.Fatal("platform settings not restored")
	}
	if err := os.WriteFile(filepath.Join(dir, "appearance.json"), []byte("{"), 0600); err != nil {
		t.Fatal(err)
	}
	if newAppearance(dir, "unknown").selected.Peek() != "system" {
		t.Fatal("invalid selection accepted")
	}
	if u := tt.Untracked(); len(u) != 0 {
		t.Error(u)
	}
}
func TestPixelInstrumentGeometry(t *testing.T) {
	d, tt := newDeskTest(t, 1280, 776, "pixel", true)
	d.now.Set(time.Date(2026, 9, 1, 10, 15, 0, 0, time.UTC))
	tt.Frame()
	rect := func(label string) ui.Rect {
		r, found := tt.Find(label)
		if !found {
			t.Fatal("missing", label)
		}
		return r
	}
	count := func(r ui.Rect, c s.Color) int {
		image := tt.Image()
		n := 0
		for x := int(math.Round(float64(r.X))); x < int(math.Round(float64(r.X+r.W))); x++ {
			for y := int(math.Round(float64(r.Y))); y < int(math.Round(float64(r.Y+r.H))); y++ {
				color := image.RGBAAt(x, y)
				if color.R == c.R && color.G == c.G && color.B == c.B {
					n++
				}
			}
		}
		return n
	}
	green := s.Hex(assets.Colors["instrument"]["--odk-accent-green"])
	blue := s.Hex(assets.Colors["instrument"]["--odk-accent-blue"])
	if count(rect("Home, page 1 of 3"), green) < 120 {
		t.Error("pixel page marker is not green")
	}
	bar := rect("Year elapsed")
	bar.W = 2
	if count(bar, blue) < int(2*bar.H)-1 {
		t.Errorf("rounded pixel meter %v count=%d", bar, count(bar, blue))
	}
	dial := rect("Open Pomodoro")
	if count(dial, blue) > 0 {
		t.Error("idle timer is active")
	}
	d.timer.Update(func(v timer) timer { return v.action(tt.Now(), "Start") })
	tt.Frame()
	if count(dial, blue) < 1000 {
		t.Error("started timer has no active ring")
	}
	d.timer.Update(func(v timer) timer { return v.settle(tt.Now().Add(20 * time.Minute)) })
	tt.Frame()
	if count(dial, blue) > 900 {
		t.Error("ring did not follow elapsed time")
	}
}
func TestNumeralFontSwitch(t *testing.T) {
	if err := assets.Load(); err != nil {
		t.Fatal(err)
	}
	a := newAppearance("", "system")
	tt := ui.NewTester(func() {
		a.bind()
		ui.Column().Style(s.Align(s.Start), s.FontSize(52)).Children(func() {
			text := func(label string) ui.Element { return ui.Text("12:45").Label(label) }
			text("primary").Style(a.numeral())
			text("native").Style(a.heading())
			text("display").Style(s.Font("Montserrat"), s.FontWeight(s.Bold))
			text("bitmap").Style(s.Font("Zpix"), s.FontWeight(s.Regular))
		})
	}, 580, 400)
	width := func(label string) float32 {
		r, ok := tt.Find(label)
		if !ok || r.W == 0 {
			t.Fatalf("missing %q", label)
		}
		return r.W
	}
	for _, choice := range []struct{ theme, ref string }{
		{"instrument", "display"}, {"border-beam", "display"}, {"pixel", "bitmap"}, {"system", "native"},
	} {
		a.selected.Set(choice.theme)
		tt.Frame()
		if actual, ref := width("primary"), width(choice.ref); actual != ref {
			t.Errorf("%s reading is %.2f wide, want %.2f", choice.theme, actual, ref)
		}
	}
}

func TestAppearancePolicyFallback(t *testing.T) {
	if err := assets.Load(); err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	a := newAppearance(dir, "")
	var c *ui.Context
	tt := ui.NewTester(func() { c = ui.Current(); a.bind(); a.surface(ui.Column()) }, 300, 340)
	a.selected.Set("border-beam")
	tt.Frame()
	tt.Advance(150 * time.Millisecond)
	if a.angle.Get() == 45 {
		t.Fatal("edge did not animate")
	}
	tt.SetPreferences(ui.Preferences{ReduceMotion: true})
	tt.Advance(time.Second)
	if a.angle.Get() != 45 {
		t.Fatal("animated with reduced motion")
	}
	a.disabled.Set(map[string]bool{"odk.theme.border-beam": true})
	tt.Frame()
	if a.active.Get() != "system" || c.Theme().Font != "" {
		t.Fatal("disabled theme remained active")
	}
	a.disabled.Set(nil)
	tt.Frame()
	if a.active.Get() != "border-beam" || newAppearance(dir, "").selected.Get() != "border-beam" {
		t.Fatal("lost selected appearance")
	}
	a.colors.Set(map[string]map[string]string{"border-beam": {"--odk-bg": "#123456"}})
	tt.Frame()
	if c.Theme().Background != s.Hex("#123456") {
		t.Fatal("palette not applied")
	}
}
