package mobile

import (
	"context"
	"encoding/json"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/FradSer/open-deskos/runtime/shell/assets"
	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/mobile"
)

func TestAndroidSystemTopBar(t *testing.T) {
	if err := assets.Load(); err != nil {
		t.Fatal(err)
	}
	mobile.SetLook(mobile.Material)
	defer mobile.SetLook(mobile.Automatic)
	d, push := NewDesk(t.TempDir(), nil, nil)
	tt := ui.NewTester(d.View, 320, 560)
	defer tt.Close()
	tt.SetWindowActive(true)
	check := func(title string) {
		t.Helper()
		tt.Advance(150 * time.Millisecond)
		bar, ok := tt.Find("Desk controls")
		if !ok || bar.H != 56 || !tt.HasText(title) {
			t.Fatalf("expected Material bar with %q, got %v %q", title, bar, tt.Texts())
		}
		for _, label := range []string{"Show desk", "Appearance"} {
			button, ok := tt.AccessByRole(ui.RoleButton, label)
			if !ok || button.Bounds.H < 44 || button.Bounds.W < 44 || button.Bounds != button.UnclippedBounds {
				t.Errorf("missing or clipped %q: %v", label, button.Bounds)
			}
		}
	}
	check("Open DeskOS")
	tt.Resize(396, 760)
	tt.Advance(time.Second)
	if tt.HasExactText(tt.Now().Format("15:04")) {
		t.Error("top bar duplicates the Android clock")
	}
	press := func(label string, key ui.Key) {
		t.Helper()
		if err := tt.Focus(label); err != nil {
			t.Fatal(err)
		}
		tt.Key(0, key)
		tt.Advance(200 * time.Millisecond)
	}
	if err := tt.Focus("Appearance"); err != nil {
		t.Fatal(err)
	}
	for _, theme := range []string{"Pixel", "System"} {
		tt.Key(0, ui.KeyEnter)
		tt.Advance(200 * time.Millisecond)
		press(theme, ui.KeySpace)
		press("Done", ui.KeyEnter)
		tt.Advance(time.Second) // The sheet restores focus when it leaves the window.
		if !tt.Focused("Appearance") {
			t.Fatalf("lost keyboard focus after selecting %s", theme)
		}
	}
	push([]byte(`{"revision":1,"home":true,"frame":{"state":"idle","textInput":true}}`))
	check("Open DeskOS")
	wide, _ := tt.Find("Open DeskOS")
	tt.Resize(320, 560)
	check("Open DeskOS")
	if narrow, ok := tt.Find("Open DeskOS"); !ok || narrow.W < wide.W {
		t.Errorf("truncated Material title: got %v, need %v", narrow, wide)
	}
	push([]byte(`{"revision":2,"home":true,"development":true,"frame":{"state":"idle","textInput":true}}`))
	tt.SetPreferences(ui.Preferences{TextScale: 1.5})
	check("Development")
	tt.SetPreferences(ui.Preferences{TextScale: 2})
	check("Development")
	if got, ok := tt.Find("Home settings"); !ok || got.W < 44 || got.H < 44 {
		t.Errorf("missing Home settings %v", got)
	}
}

// Exercise the same mobile bindings that the Android entry point installs.
// The in-memory surface runs without an attached device or a model.
func TestPhoneDeskLifecycle(t *testing.T) {
	if err := assets.Load(); err != nil {
		t.Fatal(err)
	}
	state := t.TempDir()
	jobs := make(chan func(), 8)
	methods := make(chan string, 8)
	call := func(ctx context.Context, method string, args, reply any) error {
		methods <- method
		switch method {
		case "status":
			return json.Unmarshal([]byte(`{"revision":1,"frame":{"state":"idle","textInput":true,"agents":{"state":"live","botRevision":"current"},"judgment":{"status":"ready","provider":"model"}}}`), reply)
		case "homeSettings":
			return nil
		default:
			t.Errorf("unexpected operation %s", method)
			return nil
		}
	}
	d, push := NewDesk(state, call, func(fn func()) { jobs <- fn })
	tt := ui.NewTester(d.View, 360, 640)
	defer tt.Close()
	tt.SetWindowActive(true)
	frame := func() { tt.Advance(200 * time.Millisecond) }
	click := func(label string) {
		t.Helper()
		if err := tt.Click(label); err != nil {
			t.Fatalf("click %q: %v %q", label, err, tt.Texts())
		}
		frame()
	}
	idle := func(method string) {
		t.Helper()
		settle(t, jobs)
		if got := <-methods; got != method {
			t.Fatalf("got %q want %q", got, method)
		}
		frame()
	}
	visible := func(label string, want bool) {
		t.Helper()
		rect, ok := tt.Find(label)
		if ok != want || ok && (rect.X < -1 || rect.Y < -1 || rect.X+rect.W > 361 || rect.Y+rect.H > 641) {
			t.Fatalf("control %q visible=%v bounds=%v %q", label, ok, rect, tt.Texts())
		}
	}
	d.Event("ready", nil)
	idle("status")
	if tt.HasText("Connection unavailable") {
		t.Fatalf("ready frame stayed disconnected %q", tt.Texts())
	}
	visible("Start voice request", false)
	visible("Home settings", false)
	visible("Appearance", true)
	visible("Show desk", true)
	visible("Message Personal Agent", true)
	if err := tt.Focus("Message Personal Agent"); err != nil {
		t.Fatal(err)
	}
	tt.Type("/")
	frame()
	for _, name := range []string{"/login", "/model", "/thinking"} {
		visible(name, false)
	}
	visible("Bots", false)
	tt.Type("login")
	tt.Key(0, ui.KeyEnter)
	frame()
	visible("Pi configuration", false)
	if input, ok := tt.AccessNamed("Message Personal Agent"); !ok || input.Value != "/login" {
		t.Fatal("a linked display must not send or consume a local command")
	}
	for range "/login" {
		tt.Key(0, ui.KeyBackspace)
	}
	tt.Type("保留草稿")
	frame()
	push([]byte(`{"revision":2,"home":true,"development":true,"frame":{"state":"idle","textInput":true,"judgment":{"status":"ready","provider":"model"}}}`))
	frame()
	visible("Home settings", true)
	visible("Development", true)
	visible("Appearance", true)
	click("Home settings")
	idle("homeSettings")
	click("Appearance")
	click("Pixel")
	click("Done")
	saved, err := os.ReadFile(filepath.Join(state, "appearance.json"))
	var settings struct{ Theme string }
	if err != nil || json.Unmarshal(saved, &settings) != nil || settings.Theme != "pixel" {
		t.Fatalf("appearance %s %v", saved, err)
	}
	visible("Message Personal Agent", true)
	visible("Home settings", true)
	visible("Appearance", true)
	push([]byte(`{"revision":3,"frame":{"state":"unavailable"}}`))
	frame()
	visible("Home settings", false)
	visible("Development", false)
	visible("Check status", true)
	if !tt.HasText("保留草稿") {
		t.Fatalf("draft lost %q", tt.Texts())
	}
	click("Show desk")
	visible("Overview", true)
	visible("Pomodoro", true)
	tt.Scroll(ui.Point{X: 180, Y: 430}, 0, 360)
	frame()
	visible("Year progress", true)
	visible("Built-in views", false)
	tt.Resize(850, 640)
	d.NetAvailable(true)
	frame()
	if _, ok := tt.AccessNamed("Network connected"); !ok {
		t.Fatalf("connected %q", tt.Texts())
	}
	d.NetAvailable(false)
	frame()
	if _, ok := tt.AccessNamed("Network unavailable"); !ok {
		t.Fatalf("disconnected %q", tt.Texts())
	}
	if issues := append(tt.OwnedWrites(), tt.Untracked()...); len(issues) > 0 {
		t.Fatalf("invalid reactive access %q", issues)
	}
}

func TestPublicFramesKeepATextOnlyComposer(t *testing.T) {
	if err := assets.Load(); err != nil {
		t.Fatal(err)
	}
	fixture, err := os.ReadFile("../../tests/fixtures/personal-agent-v1.json")
	if err != nil {
		t.Fatal(err)
	}
	var corpus struct{ States map[string]map[string]any }
	if err = json.Unmarshal(fixture, &corpus); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"idle-empty", "recording", "transcribing", "unavailable"} {
		if corpus.States[key] == nil {
			t.Fatal("missing state", key)
		}
	}
	for _, theme := range []string{"system", "pixel"} {
		t.Run(theme, func(t *testing.T) {
			state := t.TempDir()
			if err := os.WriteFile(filepath.Join(state, "appearance.json"), []byte(`{"theme":"`+theme+`"}`), 0600); err != nil {
				t.Fatal(err)
			}
			d, push := NewDesk(state, nil, nil)
			tt := ui.NewTester(d.View, 360, 640)
			defer tt.Close()
			tt.SetWindowActive(true)
			if err := tt.Focus("Message Personal Agent"); err != nil {
				t.Fatal(err)
			}
			tt.Type("Draft")
			for i, key := range slices.Sorted(maps.Keys(corpus.States)) {
				event, err := json.Marshal(map[string]any{"revision": i + 1, "development": true, "frame": corpus.States[key]})
				if err != nil {
					t.Fatal(err)
				}
				push(event)
				tt.Advance(120 * time.Millisecond)
				for _, label := range []string{"Start voice request", "Cancel recording", "Send voice request"} {
					if _, ok := tt.Find(label); ok {
						t.Errorf("%s exposed %s", key, label)
					}
				}
				for _, label := range []string{"Message Personal Agent", "Send message", "Development", "Appearance"} {
					r, ok := tt.Find(label)
					if !ok || r.X < -1 || r.Y < -1 || r.X+r.W > 361 || r.Y+r.H > 641 {
						t.Errorf("%s missing or clipped %s %v", key, label, r)
					}
				}
				if field, ok := tt.AccessNamed("Message Personal Agent"); !ok || field.ReadOnly || field.Disabled || field.Value != "Draft" {
					t.Errorf("%s lost its editable draft", key)
				}
				status := corpus.States[key]
				blocked := (status["state"] != "idle" && status["state"] != "error") || status["voiceFailure"] == "cleanup"
				if send, ok := tt.AccessNamed("Send message"); !ok || send.Disabled != blocked {
					t.Errorf("%s send disabled=%v want %v", key, send.Disabled, blocked)
				}
				if key == "idle-empty" && tt.HasText("Connection unavailable") {
					t.Error("a live empty frame is not a dropped link")
				}
			}
		})
	}
}

func TestSystemBarContrast(t *testing.T) {
	if err := assets.Load(); err != nil {
		t.Fatal(err)
	}
	d, _ := NewDesk(t.TempDir(), nil, nil)
	var icons mygo.BarStyle
	tt := ui.NewTester(func() {
		d.View()
		BindBars(func(style mygo.BarStyle) { icons = style })
	}, 412, 914)
	defer tt.Close()
	tt.SetWindowActive(true)
	check := func(style mygo.BarStyle, actions ...string) {
		t.Helper()
		for _, action := range actions {
			if err := tt.Click(action); err != nil {
				t.Fatal(err)
			}
			tt.Advance(200 * time.Millisecond)
		}
		if icons != style {
			t.Fatalf("icons %q want %q after %q", icons, style, actions)
		}
	}
	tt.SetDark(false)
	check(mygo.BarStyleDark)
	check(mygo.BarStyleLight, "Appearance", "Pixel")
	check(mygo.BarStyleDark, "System", "Done")
	tt.SetDark(true)
	check(mygo.BarStyleLight)
}
