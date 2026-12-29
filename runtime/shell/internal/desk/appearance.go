package desk

import (
	"cmp"
	"encoding/json"
	"maps"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/FradSer/open-deskos/runtime/shell/assets"
	"github.com/egoist/mygo/plugins/glass"
	"github.com/egoist/mygo/plugins/sfsymbols"
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/mobile"
)

const customFont = "Noto Sans SC"

var themes = []struct{ id, name string }{
	{"system", "System"}, {"pixel", "Pixel"}, {"instrument", "Instrument"}, {"border-beam", "Border Beam"}, {"liquid-glass", "Liquid Glass"},
}

type appearance struct {
	selected *ui.Signal[string]
	active   *ui.Signal[string]
	picker   *ui.Signal[bool]
	failed   ui.Signal[bool]
	dir      string
	disabled ui.Signal[map[string]bool]
	colors   ui.Signal[map[string]map[string]string]
	angle    *ui.Signal[float32]
}

func knownTheme(id string) bool {
	for _, theme := range themes {
		if theme.id == id {
			return true
		}
	}
	return false
}

func newAppearance(dir, override string) *appearance {
	id := "system"
	if dir != "" {
		data, _ := os.ReadFile(filepath.Join(dir, "appearance.json"))
		var p struct{ Theme string }
		if json.Unmarshal(data, &p) == nil && knownTheme(p.Theme) {
			id = p.Theme
		}
	}
	if knownTheme(override) {
		id = override
	}
	return &appearance{dir: dir, selected: ui.NewSignal(id), active: ui.NewSignal(id), picker: ui.NewSignal(false), angle: ui.NewSignal(float32(45))}
}

func (a *appearance) save(id string) error {
	if a.dir == "" {
		return nil
	}
	if err := os.MkdirAll(a.dir, 0700); err != nil {
		return err
	}
	file, err := os.CreateTemp(a.dir, ".appearance-*")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	err = json.NewEncoder(file).Encode(map[string]string{"theme": id})
	if closeErr := file.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	return os.Rename(file.Name(), filepath.Join(a.dir, "appearance.json"))
}

func customTheme(id string, override map[string]string) *ui.Theme {
	t := ui.DarkTheme()
	tokens := maps.Clone(assets.Colors["instrument"])
	maps.Copy(tokens, assets.Colors[id])
	maps.Copy(tokens, override)
	color := func(key string) s.Color { return s.Hex(tokens["--odk-"+key]) }
	t.Background, t.Surface = color("bg"), color("surface")
	t.SurfaceHover, t.SurfacePressed = color("elevated"), color("button")
	t.Border, t.BorderStrong = color("stroke"), color("stroke-focus")
	t.Text, t.TextMuted = color("primary"), color("secondary-strong")
	t.Danger, t.Success = color("accent-red"), color("accent-green")
	t.Font, t.FontSize, t.Radius = customFont, 16, 12
	t = t.WithAccent(color("accent-blue"))
	if id == "pixel" {
		t.Font, t.Radius, t.FontSize = "Zpix", 0, 16
		t.Focus = t.Success
	}
	return assets.CustomAppearance.With(t, id)
}

func (a *appearance) system() bool { return a.active.Get() == "system" }

func themeDisabled(id string, disabled map[string]bool) bool {
	return id != "system" && disabled["odk.theme."+id]
}

func (a *appearance) persist(id string) {
	failed := a.save(id) != nil
	a.failed.Set(failed)
	if failed {
		a.picker.Set(true)
	}
}

func (a *appearance) dataSize(custom float32) float32 {
	if a.system() {
		return max(14, ui.Current().Theme().FontSize)
	}
	return custom
}

func (a *appearance) titleSize(custom float32) s.Attr {
	return s.FontSize(func() float32 {
		if a.system() {
			return ui.Current().Theme().Rem(1.5)
		}
		return custom
	})
}

func (a *appearance) bind() {
	c := ui.Current()
	ui.Watch(a.selected.Get, func(id, previous string) {
		if previous != "" {
			a.persist(id)
		}
	})
	ui.Watch(func() string {
		id := a.selected.Get()
		if themeDisabled(id, a.disabled.Get()) {
			return "system"
		}
		return id
	}, func(id, _ string) { a.active.Set(id) })
	ui.Effect(func() {
		id := a.active.Get()
		if id == "system" {
			// Reset both overrides. MyGo tracks light/dark, accent, text
			// scale and high contrast directly from the current host.
			c.SetThemes(nil, nil)
			return
		}
		p := c.Preferences()
		p.Accent = s.Color{}
		c.SetTheme(customTheme(id, a.colors.Get()[id]).WithPreferences(p))
	})
	ui.Watch(func() bool {
		return a.active.Get() == "border-beam" && !c.Preferences().ReduceMotion && !c.WindowHidden().Get()
	}, func(play, _ bool) {
		if !play {
			a.angle.Set(45)
			return
		}
		ui.OnFrame(func(f ui.Frame) bool {
			a.angle.Set(float32(f.Now.UnixMilli()%6000) * .06)
			return true
		})
	})
}

func (a *appearance) appearanceMenu(m *ui.Menu) {
	selected, disabled := a.selected.Get(), a.disabled.Get()
	for _, theme := range themes {
		m.Item(theme.name).Radio(theme.id == selected).Disabled(themeDisabled(theme.id, disabled)).OnClick(func() {
			// The platform menu is a snapshot. The service can disable
			// the theme while the menu is open.
			if themeDisabled(theme.id, a.disabled.Peek()) {
				return
			}
			if theme.id == a.selected.Peek() && a.failed.Peek() {
				a.persist(theme.id)
			} else {
				a.selected.Set(theme.id)
			}
		})
	}
}

func (d *Desk) appearancePicker() {
	if !d.Mobile {
		d.dialog()
		return
	}
	// Only the act of opening the picker selects its presentation. Keep the
	// sheet mounted as it slides away and while the owner previews a theme.
	ui.Show(func() bool { return d.picker.Get() && d.active.Peek() != "system" }, d.mobileDialog, func() {
		c := ui.Current()
		size, safe := c.Size(), c.SafeArea()
		mobile.Sheet(d.picker, mobile.SheetOptions{
			Label: "Appearance settings",
			DetentsFunc: func() []float32 {
				h, in := max(1, size.Get().Height), safe.Get()
				return []float32{min(400+in.Bottom, max(1, h-in.Top)) / h}
			},
		}, func() {
			ui.Column().Style(s.Grow(1), s.Gap(12), s.Dynamic(func() s.Attr {
				in := safe.Get()
				return s.Padding(12, in.Right+24, 16, in.Left+24)
			})).Children(func() { d.appearanceOptions(true) })
		})
	})
}

func (a *appearance) dialog() {
	ui.Dialog(a.picker, a.dialogContent)
}

// Android cancels the first touch when an edge gesture becomes Back.
// Dismiss on a completed tap, as the System sheet does. Dialog dismisses on press.
func (a *appearance) mobileDialog() {
	closePicker := func() { a.picker.Set(false) }
	ui.Overlay(func() {
		safe := ui.Current().SafeArea()
		ui.Column().Style(s.Position(s.Absolute), s.Insets(0), s.Align(s.Center), s.Justify(s.Center),
			s.Background(s.RGBA(0, 0, 0, 0.4)), s.Dynamic(func() s.Attr {
				in := safe.Get()
				return s.Padding(max(24, in.Top), max(24, in.Right), max(24, in.Bottom), max(24, in.Left))
			})).Modal().OverlayShortcut(0, ui.KeyEscape, closePicker).OnClick(closePicker).Children(func() {
			panel := ui.Column().Style(s.Padding(20), s.Gap(12), s.Radius(12),
				s.Background(s.Palette.Background), s.BorderWidth(1), s.BorderColor(s.Palette.Border),
				s.Shadow(s.BoxShadow{Y: 12, Blur: 40, Color: s.RGBA(0, 0, 0, 0.25)})).
				Role(ui.RoleDialog).OnClick(func() {})
			panel.Children(func() { a.dialogContent(panel) })
		})
	})
}

func (a *appearance) dialogContent(panel ui.Element) {
	panel.Label("Appearance settings").Style(s.Width(342), s.MaxWidth(s.Fill), s.MaxHeight(s.Fill),
		s.When(func() bool { return a.active.Get() == "pixel" }, s.Radius(0)))
	a.appearanceOptions(false)
}

func (a *appearance) appearanceOptions(material bool) {
	ui.Text("Appearance").Role(ui.RoleHeading).Style(a.heading(), assets.CustomStyle(s.FontSize(20)))
	ui.ScrollView().Style(s.MinHeight(0), s.Align(s.Stretch)).Children(func() {
		ui.RadioGroup(func() {
			for _, theme := range themes {
				option := ui.Radio(a.selected, theme.id, theme.name).Style(s.MinHeight(44)).
					Disabled(func() bool { return themeDisabled(theme.id, a.disabled.Get()) })
				if material {
					mobile.Ink(option)
				}
			}
		}).Label("Theme").Style(s.NoShrink(true))
	})
	ui.Show(a.failed.Get, func() { ui.Text("Could not save this appearance.").Style(s.TextColor(s.Palette.Danger)) })
	done := ui.PrimaryButton("Done").Style(s.MinHeight(44), s.AlignSelf(s.End)).OnClick(func() { a.picker.Set(false) })
	if material {
		mobile.Ink(done)
	}
}

func (a *appearance) heading() s.Attr {
	return s.FontWeight(func() s.Weight {
		if a.active.Get() == "pixel" {
			return s.Regular
		}
		return s.Semibold
	})
}

func (a *appearance) numeral() s.Attr {
	return s.Dynamic(func() s.Attr {
		switch a.active.Get() {
		case "instrument", "border-beam", "liquid-glass":
			return s.Of(s.Font("Montserrat"), s.FontWeight(s.Bold))
		case "pixel":
			return s.FontWeight(s.Regular)
		default:
			return s.FontWeight(s.Semibold)
		}
	})
}

func iconLabel(size float32) s.Attr {
	return iconText("", size)
}

func iconText(text string, size float32) s.Attr {
	cjk := strings.ContainsFunc(text, ideographic)
	return s.Of(s.FontSize(size), s.TextBoxTrim(s.TrimBoth), s.Dynamic(func() s.Attr {
		theme := ui.Current().Theme()
		em := cmp.Or(size, theme.FontSize)
		if theme.Font == "Zpix" {
			edge := s.TextBoxEdge(s.EdgeText)
			if cjk {
				edge = ideographicEdge()
			}
			// Reserve the row below the baseline in the twelve-unit grid.
			return s.Of(edge, s.PaddingBottom(em/12))
		}
		// Noto Sans SC and Pango's system fonts center both scripts in
		// the cap box. Other CJK fallbacks use the ideographic box.
		if !cjk || theme.Font == customFont || runtime.GOOS == "linux" {
			return s.TextBoxEdge(s.EdgeCap, s.EdgeAlphabetic)
		}
		if runtime.GOOS == "windows" {
			// DirectWrite's fallback ink sits about 1/28 em above center.
			// A centered row moves the text by half the added padding.
			return s.Of(ideographicEdge(), s.PaddingTop(em/14))
		}
		return ideographicEdge()
	}))
}

func ideographicEdge() s.Attr {
	// Core Text gives the fallback em box less descent than the text line.
	if runtime.GOOS == "darwin" {
		return s.TextBoxEdge(s.EdgeIdeographic, s.EdgeText)
	}
	return s.TextBoxEdge(s.EdgeIdeographic)
}

// Use only symbols that have the same meaning as their bundled fallback.
// Primary buttons retain the SVG that inherits the accent's foreground.
var systemSymbols = map[string]string{
	"apps": "square.grid.2x2", "settings": "gearshape", "refresh": "arrow.clockwise",
	"wifi": "wifi", "wifi-off": "wifi.slash", "device-gamepad-2": "gamecontroller",
	"server": "server.rack", "camera": "camera", "camera-viewfinder": "camera.viewfinder",
	"terminal-2": "terminal", "clock": "timer", "chart-line": "chart.line.uptrend.xyaxis",
	"calendar": "calendar", "gauge": "gauge.with.dots.needle.67percent", "leaf": "leaf",
	"weather-cloud": "cloud", "weather-sun": "sun.max", "weather-rain": "cloud.rain",
	"weather-snow": "cloud.snow", "weather-thunder": "cloud.bolt",
	"keyboard": "keyboard", "microphone": "mic", "message": "bubble.left",
	"book-open": "book", "mail": "envelope", "checkbox": "checkmark.square",
	"info-circle": "info.circle", "sparkles": "sparkles", "x": "xmark",
	"arrow-down": "arrow.down", "chevron-left": "chevron.left", "player-stop": "stop",
}

func (a *appearance) icon(id string, size float32) {
	a.drawIcon(id, "", size, s.Color{})
}

func (a *appearance) mutedIcon(id string, size float32) {
	a.drawIcon(id, "", size, s.Palette.TextMuted)
}

func (a *appearance) drawIcon(id, label string, size float32, tint s.Color) {
	outline := func() {
		icon := ui.Icon(func() *ui.SVG { return assets.Icon(id, a.active.Get() == "pixel") }).
			Style(s.Width(size), s.Height(size)).Label(label)
		if tint != (s.Color{}) {
			icon.Style(s.TextColor(tint))
		}
	}
	name := systemSymbols[id]
	if name == "" || !sfsymbols.Available() {
		outline()
		return
	}
	ui.Show(a.system, func() {
		icon := sfsymbols.Symbol(name).Size(size).Fallback(assets.Icon(id, false))
		icon.Label(label)
		if tint != (s.Color{}) {
			// Unlike an SVG, a system symbol does not inherit text color.
			icon.Color(tint)
		}
	}, outline)
}

func (a *appearance) avatar(phase string) {
	key := map[string]string{"connecting": "curious", "idle": "idle", "attentive": "curious", "preparing": "waking", "sending": "working", "listening": "listening", "transcribing": "thinking", "thinking": "thinking", "working": "working", "replying": "working", "complete": "response-complete", "notification": "new-report", "error": "confused", "unavailable": "sleeping"}[phase]
	seq := assets.Onee.Animations[key]
	if len(seq.Steps) == 0 {
		seq = assets.Onee.Animations["idle"]
	}
	c := ui.Current()
	elapsed := ui.NewSignal(time.Duration(0))
	ui.Watch(func() bool { return !c.Preferences().ReduceMotion && !c.WindowHidden().Get() }, func(run, _ bool) {
		elapsed.Set(0)
		if !run {
			return
		}
		var cancel func()
		var advance func(int)
		advance = func(i int) {
			step := seq.Steps[i]
			d := time.Duration(step.HoldMs+step.TransitionMs) * time.Millisecond
			cancel = c.After(d, func() {
				next := (i + 1) % len(seq.Steps)
				if next == 0 && seq.PlaybackMode != "loop" {
					return
				}
				elapsed.Set(elapsed.Peek() + d)
				advance(next)
			})
		}
		advance(0)
		ui.OnCleanup(func() { cancel() })
	})
	ui.Image(func() ui.ImageSource { return seq.At(elapsed.Get(), a.active.Get() == "pixel") }).Style(s.Width(48), s.Height(48))
}

var beamStops = []ui.GradientStop{
	{At: 0, Color: s.Palette.Border}, {At: .68, Color: s.Palette.Border},
	{At: .95, Color: s.Palette.BorderStrong}, {At: .98, Color: s.Palette.Text}, {At: 1, Color: s.Palette.Border},
}

// TileRadius keeps a mounted document in step with its native container.
func TileRadius(id string, theme *ui.Theme) float32 {
	switch id {
	case "pixel":
		return 0
	case "instrument", "border-beam", "liquid-glass":
		return 26
	default:
		return theme.Radius
	}
}

// A document needs a backing surface even in System. It has no button behavior.
func (a *appearance) documentFrame() ui.Element {
	return a.surface(ui.Column().Style(s.Background(s.Palette.Surface), s.BorderColor(s.Palette.Border),
		s.BorderWidth(1), s.Radius(func() float32 { return ui.Current().Theme().Radius })))
}

func (a *appearance) surface(el ui.Element) ui.Element {
	c := ui.Current()
	return el.Style(s.Overflow(s.Clip),
		assets.CustomStyle(s.Background(s.Palette.Surface), s.BorderColor(s.Palette.Border), s.BorderWidth(1)),
		s.Dynamic(func() s.Attr {
			id := a.active.Get()
			if id == "system" {
				return s.Attr{}
			}
			radius := s.Radius(TileRadius(id, c.Theme()))
			switch id {
			case "pixel":
				return s.Of(radius, s.BorderWidth(2))
			case "border-beam":
				return s.Of(radius, ui.BorderGradient(ui.ConicGradient{Stops: beamStops, Angle: a.angle.Get()}))
			default:
				return radius
			}
		})).MaterialFunc(func() ui.Material {
		if a.active.Get() == "liquid-glass" && !c.Preferences().ReduceTransparency {
			return glass.Glass{}
		}
		return nil
	})
}

func (a *appearance) backdrop() s.Attr {
	c := ui.Current()
	material := c.Vibrancy()
	return s.Dynamic(func() s.Attr {
		if a.system() && material.Get() && !c.Preferences().ReduceTransparency && !c.Preferences().HighContrast {
			return s.Background(s.Transparent)
		}
		if a.active.Get() == "liquid-glass" && !c.Preferences().ReduceTransparency {
			return ui.GradientFill(ui.LinearGradient{Angle: 130, Stops: []ui.GradientStop{
				{Color: s.Hex("#15314c")}, {At: .5, Color: s.Hex("#121e33")}, {At: 1, Color: s.Hex("#392751")},
			}})
		}
		return s.Background(s.Palette.Background)
	})
}

// Keep the native progress semantics and value. Only Pixel replaces the
// toolkit's round fill with a square, pixel-aligned edge.
func (a *appearance) progress(label string, height float32, color s.Color, value func() float64) {
	ui.DynamicOn(func() bool { return a.active.Get() == "pixel" }, func(pixel bool) {
		bar := ui.ProgressBar(value).Label(label).Style(s.Width(s.Fill), assets.CustomStyle(s.Height(height)))
		if color != s.Palette.Accent {
			bar.Style(s.TextColor(color))
		}
		if pixel {
			bar.Style(s.Radius(0)).Draw(func(p *ui.Painter, r ui.Rect) {
				r.W *= float32(max(0, min(1, value())))
				if r.W > 0 {
					p.Fill(r, color, 0)
				}
			})
		}
	})
}
