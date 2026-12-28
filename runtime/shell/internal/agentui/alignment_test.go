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
	return assets.CustomAppearance.With(theme, "pixel")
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
	d.SetPreferences(ui.Preferences{TextScale: 2})
	d.Frame()
	if d.box("38 seconds").H <= d.box("Now").H {
		t.Error("large text made the metric smaller than its label")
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

func TestSystemStatusLabelsWrap(t *testing.T) {
	const long = "A previous task is still running on another device"
	d, c := alignmentDesk(t, ready(rec{"ownerTurnId": one, "message": "Fallback", "replyPresentation": rec{"ui": rec{"type": "Suggestion", "children": []rec{
		{"type": "Badge", "value": "Checked"}, {"type": "Badge", "value": long},
	}}}}))
	minimum := c.ShapeText("Checked", s.FontSize(12), 0)
	if short := d.box("Checked"); short.H < minimum.Height {
		t.Errorf("status label below minimum size: %v, minimum height %v", short, minimum.Height)
	}
	d.Resize(320, 720)
	d.SetPreferences(ui.Preferences{TextScale: 2})
	d.Frame()
	short, wrapped := d.box("Checked"), d.box(long)
	if wrapped.H <= short.H || wrapped.X+wrapped.W > 320 {
		t.Errorf("long status did not wrap: %v, short %v", wrapped, short)
	}
}

func TestSystemMatchesMyGoControls(t *testing.T) {
	a := agentui.New(nil)
	a.Status(ready(rec{"state": "thinking"}))
	d := &desk{t: t, agent: a}
	var c *ui.Context
	d.Tester = ui.NewTester(func() {
		c = ui.Current()
		ui.Column().Style(s.Width(s.Fill), s.Height(s.Fill)).Children(func() {
			ui.Column().Style(s.Grow(1), s.MinHeight(0), s.Width(s.Fill)).Children(a.View)
			ui.Row().Children(func() {
				ui.Text("Thinking…").Label("Native status")
				ui.Button("Type").Label("Native button").Style(s.MinHeight(44), s.MinWidth(44))
			})
		})
	}, 640, 720)
	defer d.Close()
	framed := func() bool {
		title := d.box("Personal Agent")
		image := d.Image()
		y := int(title.Center().Y)
		return image.RGBAAt(int(title.X)-4, y) != image.RGBAAt(1, y)
	}
	for _, scale := range []float32{1, 1.5} {
		d.SetDark(scale > 1)
		d.SetPreferences(ui.Preferences{TextScale: scale})
		d.Frame()
		if framed() || d.access("Thinking…").Role != ui.RoleStatus {
			t.Error("System added a frame or lost the status")
		}
		for actual, reference := range map[string]string{"Thinking…": "Native status", "Switch to keyboard input": "Native button"} {
			got, want := d.box(actual), d.box(reference)
			if got.W != want.W || got.H != want.H {
				t.Errorf("scale %.1f %s measures %v, MyGo measures %v", scale, actual, got, want)
			}
		}
		c.SetTheme(pixelTheme())
		d.Frame()
		if !framed() {
			t.Error("Pixel lost its frame")
		}
		c.SetThemes(nil, nil)
	}
}
