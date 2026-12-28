package agentui_test

import (
	"math"
	"testing"

	"github.com/FradSer/open-deskos/runtime/shell/assets"
	"github.com/FradSer/open-deskos/runtime/shell/internal/agentui"
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

func alignmentDesk(t *testing.T, frame rec) (*desk, *ui.Context) {
	t.Helper()
	if err := assets.Load(); err != nil {
		t.Fatal(err)
	}
	d := &desk{t: t, agent: agentui.New(nil)}
	d.agent.UseDisplayLink()
	d.agent.Status(frame)
	var c *ui.Context
	d.agent.Icon = func(name string) {
		ui.Icon(func() *ui.SVG { return assets.Icon(name, c.Theme().Font == "Zpix") }).Style(s.Size(24)).Label(name)
	}
	d.Tester = ui.NewTester(func() { c = ui.Current(); d.agent.View() }, 960, 720)
	t.Cleanup(d.Close)
	d.SetWindowActive(true)
	return d, c
}

func pixelTheme() *ui.Theme {
	theme := ui.DarkTheme()
	theme.Font, theme.FontSize, theme.Radius = "Zpix", 16, 0
	return theme
}

func TestGeneratedMetricBaseline(t *testing.T) {
	d, c := alignmentDesk(t, sample())
	baseline := func(label string, size float32) float32 {
		return d.box(label).Y + c.ShapeText(label, s.FontSize(size), 0).Lines[0].Baseline
	}
	for _, theme := range []*ui.Theme{nil, pixelTheme(), nil} {
		c.SetTheme(theme)
		d.Frame()
		label, value := baseline("Now", 14), baseline("38 seconds", 24)
		if math.Abs(float64(label-value)) > 0.5 {
			t.Errorf("%q metric baselines %.2f and %.2f", c.Theme().Font, label, value)
		}
	}
	d.Resize(360, 680)
	d.Frame()
	label, value := d.box("Now"), d.box("38 seconds")
	if label.Y+label.H > value.Y || label.X != value.X {
		t.Errorf("narrow metric did not stack: %v, %v", label, value)
	}
}

func TestComposerLineAlignment(t *testing.T) {
	d, c := alignmentDesk(t, ready(nil))
	const field = "Message Personal Agent"
	d.Resize(360, 640)
	pixel := pixelTheme()
	d.focus(field)
	check := func(single bool) float32 {
		t.Helper()
		d.Frame()
		box, button, icon := d.box(field), d.box("Send message"), d.box("arrow-up")
		caret, ok := d.TextCaret()
		if !ok || caret.Y < box.Y || caret.Y+caret.H > box.Y+box.H {
			t.Fatalf("caret %v outside field %v", caret, box)
		}
		if single && math.Abs(float64(caret.Center().Y-icon.Center().Y)) > 1 {
			t.Errorf("%q line %v not centered beside send icon %v", c.Theme().Font, caret, icon)
		}
		if box.H < 44 || button.H < 44 || button.W < 44 || math.Abs(float64(box.Center().Y-icon.Center().Y)) > 0.5 {
			t.Errorf("field %v, button %v, icon %v", box, button, icon)
		}
		return box.H
	}
	c.SetTheme(pixel)
	d.SetScale(2.75)
	check(true)
	d.Type("Hello 世界")
	check(true)
	c.SetThemes(nil, nil)
	d.SetDark(true)
	check(true)
	d.SetDark(false)
	regular := check(true)
	d.SetPreferences(ui.Preferences{TextScale: 1.5})
	larger := check(true)
	if larger <= regular {
		t.Errorf("larger text kept the same line height: %v and %v", regular, larger)
	}
	d.Key(ui.Shift, ui.KeyEnter)
	d.Type("Line two")
	if check(false) <= larger {
		t.Error("composer did not expand for the second line")
	}
	c.SetTheme(pixel.WithPreferences(c.Preferences()))
	d.SetScale(1)
	check(false)
	d.Type("\nThird\n第四行\nLast")
	check(false)
	if draft := d.access(field).Value; draft != "Hello 世界\nLine two\nThird\n第四行\nLast" {
		t.Errorf("lost draft: %q", draft)
	}
}
