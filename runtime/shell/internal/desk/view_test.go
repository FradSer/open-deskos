package desk

import (
	"encoding/json"
	"fmt"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/FradSer/open-deskos/runtime/shell/assets"
	"github.com/egoist/mygo/ui"
)

// Every preview goes through the same JSON boundary as the local providers.
// No test reads an account, file history, location, or hardware.
func fixture(method string) any {
	values := map[string]string{
		"odk-shell-config":          `{}`,
		"odk-user-apps-list":        `{"ok":true,"apps":[]}`,
		"odk-app-manager-list":      `[{"appId":"pomodoro","state":"installed"}]`,
		"odk-pi-sessions":           `{"ok":true,"source":{"label":"Local Pi"},"sessions":[{"status":"running","name":"Review the weekly report","sessionId":"a","cwd":"/demo/notes","agent":"pi"},{"status":"settled","name":"Update the reading list","sessionId":"b","cwd":"/demo/books","agent":"codex"}]}`,
		"odk-pi-session-events":     `{"ok":true,"events":[{"kind":"user","text":"What changed?"},{"kind":"thinking","text":"Hidden thought"},{"kind":"tool","toolName":"read","toolCallId":"1","text":"Read the local notes"},{"kind":"result","toolCallId":"1","text":"Read two updates."},{"kind":"assistant","text":"**Two updates** are ready to review."}]}`,
		"odk-futu-holdings":         `{"state":"live","summary":{"hasHoldings":true},"positions":[{"code":"US.TEM","price":42.5,"dayRatio":0.0234},{"code":"US.SDGR","price":21.54,"dayRatio":-0.014},{"code":"US.TSLA","price":125.54,"dayRatio":0.1802}],"todayRatio":0.0193}`,
		"odk-weather-status":        `{"status":"live","place":"Shanghai","current":{"condition":"Partly cloudy","temperature":14,"unit":"°C","sky":"cloud"},"daily":{"low":9,"high":16},"forecast":[{"date":"2026-12-28","low":9,"high":16,"condition":"Partly cloudy","sky":"cloud"},{"date":"2026-12-29","low":11,"high":19,"condition":"Clear","sky":"sun"}]}`,
		"odk-opencode-go-status":    `{"state":"available","snapshot":{"accounts":[{"provider":"codex","plan":"Plus","account":"desk@example.com","groups":[{"title":"General","quotas":[{"label":"Weekly limit","remainingPct":72,"horizon":"long"},{"label":"5 hour limit","horizon":"short","remainingPct":88}]}]}]}}`,
		"odk-hydra-status":          `{"configured":true,"connected":true,"mainOnline":true,"env":{"stale":false,"tempC":21.2,"humidity":45,"pressureHpa":1013,"lux":122},"nodes":[{"id":1,"online":true,"soilPercent":55},{"id":2,"online":false}]}`,
		"odk-weread-highlight":      `{"status":"live","highlight":{"title":"The Art of Reading","author":"Example author","markText":"读到有趣的句子时，停下来，记下它让你想起的事。","createTime":1735516800}}`,
		"odk-personal-agent-status": `{"state":"idle","judgment":{"provider":"model","status":"ready"},"conversation":{"revision":1,"turns":[{"id":"one","state":"idle","transcript":"今天有什么进展？","message":"周报有两条更新，阅读清单也整理好了。","at":1798412631000},{"id":"two","state":"idle","transcript":"What should I review first?","message":"Start with the weekly report. The reading list can wait until your next break.","at":1798412831000}]},"briefing":{"state":"live","items":[{"text":"One task is running. The weekly report is ready for review.","segments":[{"text":"One task is running. ","icon":"tasks"},{"text":"The weekly report is ready for review.","icon":"mail"}]}]}}`,
	}
	var result any
	if err := json.Unmarshal([]byte(first(values[method], `{"ok":true,"accepted":true}`)), &result); err != nil {
		panic(err)
	}
	return result
}

func newDeskTest(t *testing.T, w, h float32, theme string, online bool) (*Desk, *ui.Tester) {
	t.Helper()
	if err := assets.Load(); err != nil {
		t.Fatal(err)
	}
	d := New(Options{Theme: theme, Send: func(method string, args []any, done func(any, error)) { done(fixture(method), nil) }})
	if online {
		d.Event("ready", nil)
		d.NetAvailable(true)
	} else {
		d.Disconnect()
	}
	return d, mountTestDesk(t, d, w, h)
}

func mountTestDesk(t *testing.T, d *Desk, w, h float32) *ui.Tester {
	t.Helper()
	tt := ui.NewTester(d.View, w, h)
	t.Cleanup(tt.Close)
	tt.SetWindowActive(true)
	tt.SetDark(false)
	tt.Advance(150 * time.Millisecond)
	return tt
}

func screenshot(t *testing.T, tt *ui.Tester, name string) {
	t.Helper()
	dir := os.Getenv("ODK_PREVIEW_DIR")
	if dir == "" {
		return
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	file, err := os.CreateTemp(dir, ".preview-*.png")
	if err != nil {
		t.Fatal(err)
	}
	defer os.Remove(file.Name())
	err = png.Encode(file, tt.Image())
	if closeErr := file.Close(); closeErr != nil {
		t.Fatal(closeErr)
	}
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(file.Name(), filepath.Join(dir, name+".png")); err != nil {
		t.Fatal(err)
	}
}

func checkUI(t *testing.T, tt *ui.Tester) {
	t.Helper()
	for _, v := range [][]string{tt.Untracked(), tt.OwnedWrites(), tt.StaticEffects()} {
		if len(v) > 0 {
			t.Errorf("invalid reactive access %q", v)
		}
	}
	if tt.HasText("This view is unavailable.") || tt.HasText("Reading unavailable") {
		t.Fatal(tt.Texts())
	}
}
func activate(t *testing.T, tt *ui.Tester, name string) {
	t.Helper()
	if err := tt.Click(name); err != nil {
		t.Fatalf("click %q: %v %q", name, err, tt.Texts())
	}
	tt.Advance(180 * time.Millisecond)
}
func TestNativeHome(t *testing.T) {
	type preview struct {
		w, h    float32
		theme   string
		offline bool
	}
	cases := []preview{
		{1280, 776, "system", true}, {1024, 600, "pixel", false},
		{390, 844, "pixel", false}, {320, 600, "system", false},
	}
	for _, theme := range themes {
		cases = append(cases, preview{1280, 776, theme.id, false}, preview{1920, 1280, theme.id, false})
	}
	for _, v := range cases {
		name := fmt.Sprintf("%s-%d", v.theme, int(v.w))
		if v.offline {
			name += "-offline"
		}
		t.Run(name, func(t *testing.T) {
			_, tt := newDeskTest(t, v.w, v.h, v.theme, !v.offline)
			screenshot(t, tt, name)
			if v.w >= 914 {
				if _, ok := tt.Find("Personal Agent"); !ok {
					t.Fatalf("Agent missing %q", tt.Texts())
				}
				for _, app := range apps[:6] {
					rect, ok := tt.Find("Open " + app.name)
					if !ok || rect.W < 140 || rect.X < 0 || rect.X+rect.W > v.w+1 || v.h >= 776 && rect.Y+rect.H > v.h+1 || rect.W != rect.H {
						t.Errorf("%s: %+v %v. %q", app.name, rect, ok, tt.Texts())
					}
				}
				if !v.offline {
					for _, text := range []string{"25:00", "+1.93%", "14°C", "72%"} {
						if !tt.HasText(text) {
							t.Errorf("missing %q %q", text, tt.Texts())
						}
					}
				}
			}
			checkUI(t, tt)
		})
	}
}
func TestNativeNavigation(t *testing.T) {
	d, tt := newDeskTest(t, 1280, 776, "system", true)
	for _, app := range apps[:8] {
		if app.id == "hydra" || app.id == "weread" {
			tt.Key(0, ui.KeyRight)
			tt.Advance(100 * time.Millisecond)
		}
		activate(t, tt, "Open "+app.name)
		if d.app.Peek() != app.id {
			t.Fatalf("wrong app %q", d.app.Peek())
		}
		screenshot(t, tt, "app-"+app.id)
		switch app.id {
		case "pi-sessions":
			activate(t, tt, "Review the weekly report")
			if tt.HasText("Hidden thought") || !tt.HasText("Thinking…") {
				t.Errorf("folded events %q", tt.Texts())
			}
			tt.Key(0, ui.KeyRight)
			tt.Frame()
			if !tt.HasText("/demo/books") {
				t.Errorf("session switch %q", tt.Texts())
			}
			activate(t, tt, "Back")
		case "pomodoro":
			activate(t, tt, "15 min")
			activate(t, tt, "Start")
			tt.Advance(2 * time.Second)
			if d.timer.Peek().remaining >= 900 {
				t.Fatal(d.timer.Peek())
			}
		}
		activate(t, tt, "Back")
		if d.app.Peek() != "" {
			t.Fatal("back")
		}
		checkUI(t, tt)
	}
	if d.page.Peek() != "reading" || d.timer.Peek().mode != "running" {
		t.Fatal("page or timer lost")
	}
	activate(t, tt, "Switch to keyboard input")
	if err := tt.Focus("Message Personal Agent"); err != nil {
		t.Fatal(err)
	}
	tt.Type("待办")
	activate(t, tt, "Appearance")
	activate(t, tt, "Pixel")
	activate(t, tt, "Done")
	if d.page.Peek() != "reading" || !tt.HasText("待办") || d.active.Peek() != "pixel" {
		t.Fatalf("page, draft or theme lost: %q", tt.Texts())
	}
	screenshot(t, tt, "reading-pixel")
	checkUI(t, tt)
}
func TestNativeCatalog(t *testing.T) {
	_, tt := newDeskTest(t, 1280, 776, "system", true)
	activate(t, tt, "Built-in views")
	if err := tt.Focus("Find a view"); err != nil {
		t.Fatal(err)
	}
	tt.Type("pomo")
	tt.Frame()
	if !tt.HasText("Pomodoro") || tt.HasText("WeRead") {
		t.Fatal(strings.Join(tt.Texts(), " "))
	}
	activate(t, tt, "Open Pomodoro")
	checkUI(t, tt)
}
