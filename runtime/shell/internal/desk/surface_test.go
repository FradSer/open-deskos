package desk

import (
	"fmt"
	"slices"
	"testing"
	"time"
)

func TestSurfaceMatrix(t *testing.T) {
	for _, appearance := range themes {
		theme := appearance.id
		for _, size := range [][2]float32{{320, 540}, {1024, 600}, {1280, 776}, {1920, 1280}} {
			w, h := size[0], size[1]
			t.Run(fmt.Sprintf("%s-%dx%d", theme, int(w), int(h)), func(t *testing.T) {
				d, tt := newDeskTest(t, w, h, theme, true)
				for _, app := range apps {
					d.open(app.id)
					tt.Advance(100 * time.Millisecond)
					if d.app.Peek() != app.id {
						t.Fatalf("could not open %s", app.id)
					}
					for _, label := range []string{app.name, "Back"} {
						rect, ok := tt.Find(label)
						if !ok || rect.W < 44 || rect.H < 44 || rect.X < -1 || rect.Y < -1 || rect.X+rect.W > w+1 || rect.Y+rect.H > h+1 {
							t.Fatalf("%s %q outside %.0f×%.0f: %+v present=%v", app.id, label, w, h, rect, ok)
						}
					}
					checkUI(t, tt)
					activate(t, tt, "Back")
					if d.app.Peek() != "" {
						t.Fatalf("%s did not close", app.id)
					}
				}
				checkUI(t, tt)
			})
		}
	}
}

func TestSurfaceHydraConnectivity(t *testing.T) {
	d, tt := newDeskTest(t, 1024, 600, "pixel", true)
	d.open("hydra")
	for _, s := range []struct {
		connected, main, stale, soilStale, watering, old bool
	}{
		{true, true, false, false, true, false},
		{true, true, false, true, true, true},
		{false, true, false, false, false, true},
		{true, false, false, false, false, true},
		{true, true, true, false, false, true},
	} {
		d.readings["hydra"].data.Set(record{"configured": true, "connected": s.connected, "mainOnline": s.main,
			"env":   record{"stale": false},
			"nodes": []any{record{"id": float64(1), "online": true, "stale": s.stale, "soilStale": s.soilStale, "pump": true, "soilPercent": float64(63)}}})
		tt.Frame()
		if !tt.HasText("63%") || tt.HasText("Watering") != s.watering || tt.HasText("Stale") != s.old {
			t.Errorf("unexpected pump or soil state for %+v: %q", s, tt.Texts())
		}
	}
	checkUI(t, tt)
}

// A periodic poll can coincide with a manual refresh. Only the latest
// forced refresh is useful, and neither response survives a disconnect.
func TestSurfaceRefreshAfterDisconnect(t *testing.T) {
	d, tt := newDeskTest(t, 320, 540, "system", true)
	d.open("weather")
	tt.Frame()
	var forces []bool
	var respond func(any, error)
	d.Send = func(method string, args []any, done func(any, error)) {
		if method != "odk-weather-status" {
			done(fixture(method), nil)
			return
		}
		forces = append(forces, object(args[0]).flag("force"))
		respond = done
	}
	d.refresh("weather", false)
	d.refresh("weather", true)
	d.refresh("weather", true)
	if !slices.Equal(forces, []bool{false}) {
		t.Fatalf("overlapping requests %v", forces)
	}
	respond(fixture("odk-weather-status"), nil)
	if !slices.Equal(forces, []bool{false, true}) {
		t.Fatalf("forced refresh count %v", forces)
	}
	d.Disconnect()
	respond(fixture("odk-weather-status"), nil)
	tt.Frame()
	if d.readings["weather"].data.Peek() != nil || tt.HasText("Shanghai") || !tt.HasText("Offline") {
		t.Fatalf("late reply replaced offline status %q", tt.Texts())
	}
	checkUI(t, tt)
}

func TestSurfaceFilteredHoldings(t *testing.T) {
	d, tt := newDeskTest(t, 390, 844, "system", true)
	d.open("futu")
	set := func(price float64) {
		d.readings["futu"].data.Set(record{
			"state": "stale", "todayRatio": 0.2901,
			"summary": record{"hasHoldings": true, "mixedCurrencies": true},
			"positions": []any{
				record{"code": "US.AAA", "name": "Acorn", "price": price, "qty": float64(91726), "quantity": float64(91726), "dayRatio": 0.011},
				record{"code": "HK.BBB", "name": "Bay", "price": float64(22)},
			},
		})
		tt.Frame()
	}
	set(42)
	if !tt.HasText("HK.BBB") || !tt.HasText("Stale holdings") || !tt.HasText("Mixed currencies") || tt.HasText("29.01%") || tt.HasText("91726") {
		t.Fatalf("mixed holdings disclosed private or combined figures %q", tt.Texts())
	}
	if err := tt.Focus("Search holdings"); err != nil {
		t.Fatal(err)
	}
	tt.Type("cOrn")
	tt.Frame()
	set(45.5)
	if tt.HasText("HK.BBB") || !tt.HasText("US.AAA") || !tt.HasText("45.50") {
		t.Fatalf("holdings search was lost on refresh %q", tt.Texts())
	}
	checkUI(t, tt)
}

func TestSurfaceQuotaWindows(t *testing.T) {
	d, tt := newDeskTest(t, 1280, 776, "pixel", true)
	d.open("quota")
	d.readings["quota"].data.Set(record{"state": "available", "snapshot": record{
		"accounts": []any{
			record{"provider": "codex", "plan": "Pro", "account": "desk@example.com", "groups": []any{
				record{"title": "General", "quotas": []any{
					record{"label": "5 hour limit", "remainingPct": float64(99)},
					record{"label": "Weekly limit", "remainingPct": float64(0)},
				}},
			}},
			record{"provider": "antigravity", "account": "other@example.com", "groups": []any{
				record{"title": "Other", "quotas": []any{
					record{"label": "Weekly limit", "horizon": "long", "remainingPct": float64(70)},
				}},
			}},
			record{"provider": "xai", "error": "private provider exception", "fileName": "private-file.json"},
		},
	}})
	tt.Frame()
	for _, s := range []string{"Exhausted window", "0.0% left", "Antigravity", "70.0% left", "Quota unknown", "5h", "authorization"} {
		if !tt.HasText(s) {
			t.Errorf("missing %q in %q", s, tt.Texts())
		}
	}
	for _, s := range []string{"99.0%", "5 hour limit", "private provider exception", "private-file.json"} {
		if tt.HasText(s) {
			t.Errorf("unexpected %q in %q", s, tt.Texts())
		}
	}
	checkUI(t, tt)
}

func TestSurfaceWeather(t *testing.T) {
	d, tt := newDeskTest(t, 320, 540, "pixel", true)
	d.open("weather")
	set := func(status string, forecast ...any) {
		d.readings["weather"].data.Set(record{"status": status, "place": "Example", "forecast": forecast,
			"current": record{"condition": "Cloudy", "temperature": float64(0), "unit": "°C", "sky": "cloud"},
			"daily":   record{"low": float64(-3), "high": float64(2)}})
		tt.Frame()
	}
	set("stale", record{"date": "2026-11-08", "condition": "Slight rain", "sky": "cloud", "low": float64(0), "high": float64(6)})
	for _, s := range []string{"Stale", "0°C", "Nov 8", "Slight rain", "6°"} {
		if !tt.HasText(s) {
			t.Errorf("missing %q in %q", s, tt.Texts())
		}
	}
	set("live")
	if !tt.HasText("-3°") || !tt.HasText("2°") || tt.HasText("Slight rain") || tt.HasText("Stale") {
		t.Fatalf("incorrect daily range %q", tt.Texts())
	}
	checkUI(t, tt)
}

func TestSurfaceExcerptWithoutCover(t *testing.T) {
	d, tt := newDeskTest(t, 390, 844, "pixel", true)
	d.open("weread")
	for _, invalid := range []any{float64(123), "data:image/png;base64,broken", "data:image/png;base64,aGVsbG8="} {
		d.readings["weread"].data.Set(record{"status": "live", "highlight": record{"markText": "完整的摘录", "title": "Example title", "cover": invalid}})
		tt.Frame()
		if !tt.HasText("完整的摘录") || !tt.HasText("Example title") {
			t.Fatalf("malformed cover hid the book %q", tt.Texts())
		}
		checkUI(t, tt)
	}
}

func TestSurfaceFocusCycle(t *testing.T) {
	now := time.Unix(0, 0)
	timer := newTimer().action(now, "Start")
	timer = timer.action(now.Add(5*time.Second), "Pause")
	now = now.Add(time.Hour)
	if timer = timer.settle(now); timer.remaining != 25*60-5 {
		t.Fatalf("paused timer elapsed: %+v", timer)
	}
	timer = timer.action(now, "Resume")
	for round := 1; round <= 4; round++ {
		now = now.Add(25 * time.Minute)
		timer = timer.settle(now).settle(now)
		if timer.mode != "completed" || timer.count != round || timer.total != round*25*60 {
			t.Fatalf("round %d counted incorrectly: %+v", round, timer)
		}
		timer = timer.action(now, "Continue")
		expected := 5 * 60
		if round == 4 {
			expected = 15 * 60
		}
		if timer.remaining != expected || !timer.canSkip() {
			t.Fatalf("wrong break %+v", timer)
		}
		timer = timer.action(now, "Skip break")
	}
	if timer.rounds != 0 || timer.phase != "Focus" || timer.mode != "running" {
		t.Fatalf("next cycle %+v", timer)
	}
}

func TestSurfaceLeapYearBoundary(t *testing.T) {
	d, tt := newDeskTest(t, 390, 844, "pixel", true)
	d.open("year")
	at := time.Date(2028, time.December, 31, 23, 59, 59, 0, time.UTC)
	d.now.Set(at)
	tt.Frame()
	if !tt.HasText("Day 366 of 366") {
		t.Fatal(tt.Texts())
	}
	d.now.Set(at.Add(time.Second))
	tt.Frame()
	if !tt.HasText("Day 1 of 365") || !tt.HasText("0.000%") {
		t.Fatal(tt.Texts())
	}
	checkUI(t, tt)
}

func TestSurfaceSessionSwitch(t *testing.T) {
	d, tt := newDeskTest(t, 1024, 600, "system", true)
	r := object(fixture("odk-pi-sessions"))
	r["sessions"] = append(asArray(r["sessions"]), record{"status": "unknown", "historyOnly": true, "name": "Saved log", "sessionId": "c"})
	d.readings["pi-sessions"].data.Set(r)
	if len(liveSessions(r)) != 2 {
		t.Fatalf("saved log counted as live %v", liveSessions(r))
	}
	pending := map[string]func(any, error){}
	d.Send = func(method string, args []any, done func(any, error)) {
		if method == "odk-pi-session-events" {
			pending[object(args[0]).text("sessionId")] = done
			return
		}
		done(fixture(method), nil)
	}
	d.open("pi-sessions")
	tt.Frame()
	if tt.HasText("Saved log") {
		t.Fatal(tt.Texts())
	}
	activate(t, tt, "Review the weekly report")
	d.switchSession(false)
	tt.Advance(100 * time.Millisecond)
	for _, id := range []string{"b", "a"} {
		if pending[id] == nil {
			t.Fatalf("no event request for %q", id)
		}
		pending[id](record{"ok": true, "events": []any{record{"text": "Reply for " + id, "kind": "assistant"}}}, nil)
		tt.Frame()
	}
	if tt.HasText("Reply for a") || !tt.HasText("Reply for b") {
		t.Fatal(tt.Texts())
	}
	checkUI(t, tt)
}

func TestSurfaceForegroundRetry(t *testing.T) {
	d, tt := newDeskTest(t, 1024, 600, "pixel", true)
	var replies []func(any, error)
	d.Send = func(method string, args []any, done func(any, error)) {
		if method == "odk-app-manager-intent" {
			replies = append(replies, done)
			return
		}
		done(fixture(method), nil)
	}
	reply := func(ok bool) {
		t.Helper()
		if len(replies) != 1 {
			t.Fatalf("pending requests %d", len(replies))
		}
		cb := replies[0]
		replies = nil
		cb(record{"ok": ok}, nil)
		tt.Frame()
	}
	d.open("weather")
	d.open("quota")
	reply(false)
	if d.app.Peek() != "" || !tt.HasText("Could not open") {
		t.Fatal(tt.Texts())
	}
	d.open("weather")
	reply(true)
	d.Back()
	reply(false)
	if d.app.Peek() != "weather" || !tt.HasText("Could not close") {
		t.Fatal(tt.Texts())
	}
	d.Back()
	reply(true)
	if d.app.Peek() != "" || tt.HasText("Could not close") {
		t.Fatal(tt.Texts())
	}
	checkUI(t, tt)
}

func TestSurfaceQuotaRotation(t *testing.T) {
	d, tt := newDeskTest(t, 1280, 776, "system", true)
	account := func(id string, value float64) record {
		return record{"provider": "codex", "plan": "Pro", "id": id, "account": id + "@example.com", "groups": []any{record{
			"quotas": []any{record{"horizon": "long", "remainingPct": value}},
		}}}
	}
	first, second, failed := account("first", 12), account("second", 78), account("failed", 0)
	failed["error"] = "unavailable"
	set := func(rows ...any) {
		d.readings["quota"].data.Set(record{"state": "available", "snapshot": record{"accounts": rows}})
		tt.Frame()
	}
	check := func(identity, percentage string) {
		t.Helper()
		if !tt.HasText(identity+"@example.com") || !tt.HasText(percentage) || tt.HasText("failed@example.com") {
			t.Fatalf("quota mismatch %q", tt.Texts())
		}
	}
	tick := func(seconds int) {
		for range seconds {
			d.now.Set(d.now.Peek().Add(time.Second))
			tt.Frame()
		}
	}
	set(failed, first, second)
	check("first", "12%")
	tick(6)
	check("second", "78%")
	set(second, failed, first)
	check("second", "78%")
	tt.SetReduceMotion(true)
	tick(8)
	check("second", "78%")
	tt.SetReduceMotion(false)
	tt.SetWindowHidden(true)
	tick(8)
	check("second", "78%")
	tt.SetWindowHidden(false)
	tick(6)
	check("first", "12%")
	checkUI(t, tt)
}
