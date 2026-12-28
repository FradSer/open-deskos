package desk

import (
	"strconv"
	"strings"
	"testing"
	"time"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

func TestSingleColumnOverview(t *testing.T) {
	for _, theme := range []string{"system", "pixel"} {
		t.Run(theme, func(t *testing.T) {
			d, tt := newDeskTest(t, 320, 420, theme, true)
			d.now.Set(time.Date(2026, time.September, 30, 12, 0, 0, 0, time.Local))
			tt.Frame()
			const full = "Wednesday, September 30"
			title, ok := tt.AccessByRole(ui.RoleHeading, full)
			if !tt.HasText("Wed, Sep 30") || !ok || title.Bounds.W < title.UnclippedBounds.W-1 {
				t.Errorf("date hidden in compact view: %v", tt.Texts())
			}
			card, ok := tt.AccessNamed("Open Agent Sessions")
			if !ok || card.Bounds.H < 120 {
				t.Errorf("first Widget hidden below the briefing: %+v", card.Bounds)
			}
			tt.Resize(1280, 776)
			tt.Frame()
			if !tt.HasText(full) || tt.HasText("Wed, Sep 30") {
				t.Errorf("date did not expand with the desk: %v", tt.Texts())
			}
			checkUI(t, tt)
		})
	}
}

func TestSystemReflowsLargeText(t *testing.T) {
	_, tt := newDeskTest(t, 914, 586, "system", true)
	const quota = "Open AI usage & quotas"
	initial := touchArea(t, tt, quota)
	tt.SetPreferences(ui.Preferences{TextScale: 2})
	tt.Frame()
	card := touchArea(t, tt, quota)
	if card.W <= initial.W {
		t.Errorf("quota width did not grow with system text: %v to %v", initial, card)
	}
	first, ok := tt.AccessNamed("Open Agent Sessions")
	if !ok || first.Bounds.H < first.UnclippedBounds.H-1 {
		t.Errorf("first Widget below the fold: %v of %v", first.Bounds, first.UnclippedBounds)
	}
	for _, name := range []string{"72%", "Weekly", "Weekly remaining", "5h · 88% left", "5h remaining"} {
		r := touchArea(t, tt, name)
		if r.X < card.X || r.Y < card.Y || r.X+r.W > card.X+card.W || r.Y+r.H > card.Y+card.H {
			t.Errorf("%q outside quota Widget: %v in %v", name, r, card)
		}
	}
	tt.Scroll(first.Bounds.Center(), 0, card.Y+card.H)
	tt.Advance(300 * time.Millisecond)
	if last, ok := tt.AccessNamed(quota); !ok || last.Bounds.H < card.H-1 {
		t.Errorf("cannot scroll to the last Widget: %v", last.Bounds)
	}
	tt.SetPreferences(ui.Preferences{})
	tt.Advance(300 * time.Millisecond)
	if restored := touchArea(t, tt, quota); restored != initial {
		t.Errorf("grid did not reset: got %v, want %v", restored, initial)
	}
	checkUI(t, tt)
}

func TestSystemFocusDurations(t *testing.T) {
	d, tt := newDeskTest(t, 320, 540, "system", true)
	tt.SetPreferences(ui.Preferences{TextScale: 1.5})
	d.open("pomodoro")
	check := func(minutes int) {
		t.Helper()
		tt.Frame()
		label := strconv.Itoa(minutes) + " min"
		item, ok := tt.AccessByRole(ui.RoleRadio, label)
		if !ok || !item.Checked || item.Bounds.H < 44 || item.Bounds.W < item.UnclippedBounds.W-1 || d.timer.Peek().focus != minutes*60 {
			t.Fatalf("duration %q, bounds %v, checked %t, timer %d", label, item.Bounds, item.Checked, d.timer.Peek().focus)
		}
	}
	check(25)
	activate(t, tt, "15 min")
	check(15)
	if err := tt.Focus("15 min"); err != nil {
		t.Fatal(err)
	}
	tt.Key(0, ui.KeyRight)
	check(25)
	d.input("right", "")
	d.input("primary", "")
	check(45)
	d.selected.Set("pixel")
	tt.Frame()
	d.selected.Set("system")
	check(45)
	checkUI(t, tt)
}

func TestSystemFocusLabelsFit(t *testing.T) {
	d, tt := newDeskTest(t, 320, 420, "system", true)
	prefs := ui.Preferences{TextScale: 2}
	tt.SetPreferences(prefs)
	d.open("pomodoro")
	tt.Frame()
	font := s.FontSize(ui.LightTheme().WithPreferences(prefs).FontSize)
	for _, label := range []string{"15 min", "25 min", "45 min"} {
		item, ok := tt.AccessByRole(ui.RoleRadio, label)
		text := ui.ShapeText(label, font, 0)
		if !ok || item.UnclippedBounds.W+1 < text.Width+8 || item.UnclippedBounds.H < 44 {
			t.Errorf("%s needs width %v plus padding, got %v", label, text.Width, item.UnclippedBounds)
		}
	}
	checkUI(t, tt)
}

func TestNarrowFocusDurations(t *testing.T) {
	d, tt := newDeskTest(t, 320, 420, "pixel", true)
	tt.SetPreferences(ui.Preferences{TextScale: 1.5})
	d.open("pomodoro")
	tt.Frame()
	for _, minutes := range []int{15, 25, 45} {
		label := strconv.Itoa(minutes) + " min"
		b, ok := tt.AccessByRole(ui.RoleButton, label)
		if !ok || b.Bounds.W < b.UnclippedBounds.W-1 || b.Bounds.H < 44 {
			t.Errorf("%s clipped to %+v from %+v", label, b.Bounds, b.UnclippedBounds)
		}
		activate(t, tt, label)
		if d.timer.Peek().focus != minutes*60 {
			t.Errorf("duration %s did not apply", label)
		}
	}
	checkUI(t, tt)
}

func TestSystemAppHeadingsWrap(t *testing.T) {
	d, tt := newDeskTest(t, 320, 568, "system", true)
	prefs := ui.Preferences{TextScale: 2}
	tt.SetPreferences(prefs)
	font := s.Of(s.FontSize(ui.LightTheme().WithPreferences(prefs).Rem(1.5)), s.FontWeight(s.Semibold))
	for id, action := range map[string]string{
		"pi-sessions": "Filter sessions", "weather": "Refresh", "futu": "Refresh", "devices": "Refresh", "quota": "Refresh quotas",
	} {
		d.open(id)
		tt.Frame()
		title := info(id).name
		heading, ok := tt.AccessByRole(ui.RoleHeading, title)
		r := heading.Bounds
		if !ok || r.H+1 < ui.ShapeText(title, font, r.W+1).Height {
			t.Errorf("clipped heading %q: %v", title, r)
		}
		for _, word := range strings.Fields(title) {
			if r.W+1 < ui.ShapeText(word, font, 0).Width {
				t.Errorf("%q narrower than %q: %v", title, word, r)
			}
		}
		if b, ok := tt.AccessByRole(ui.RoleButton, action); !ok || b.Bounds.H < 44 || b.Bounds.W < b.UnclippedBounds.W-1 {
			t.Errorf("%s: missing or clipped %s, bounds %v", id, action, b.Bounds)
		}
		d.Back()
		tt.Frame()
	}
	checkUI(t, tt)
}

func TestSystemLargeTextRows(t *testing.T) {
	d, tt := newDeskTest(t, 320, 420, "system", true)
	prefs := ui.Preferences{TextScale: 2}
	tt.SetPreferences(prefs)
	d.open("pi-sessions")
	tt.Frame()
	if err := tt.Focus("Search sessions"); err != nil {
		t.Fatal(err)
	}
	tt.Key(0, ui.KeyTab)
	tt.Advance(400 * time.Millisecond)
	first, ok := tt.AccessByRole(ui.RoleButton, "Review the weekly report")
	status := touchArea(t, tt, "Pi · Working")
	if !ok || first.Bounds.H < first.UnclippedBounds.H-1 || status.Y < first.UnclippedBounds.Y+first.UnclippedBounds.H/2 {
		t.Errorf("session name and status do not fit: %v, status %v", first.Bounds, status)
	}
	d.Back()
	d.open("futu")
	tt.Frame()
	symbol, price := touchArea(t, tt, "US.SDGR"), touchArea(t, tt, "21.54")
	font := s.Of(s.FontSize(ui.LightTheme().WithPreferences(prefs).FontSize), s.FontWeight(s.Semibold))
	if symbol.W+1 < ui.ShapeText("US.SDGR", font, 0).Width || price.Y < symbol.Y+symbol.H {
		t.Errorf("holding symbol beside price without space: %v, %v", symbol, price)
	}
	checkUI(t, tt)
}

func TestNarrowQuotaHeading(t *testing.T) {
	d, tt := newDeskTest(t, 320, 420, "pixel", true)
	tt.SetPreferences(ui.Preferences{TextScale: 1.5})
	d.open("quota")
	tt.Frame()
	title, ok := tt.AccessByRole(ui.RoleHeading, "AI usage & quotas")
	if !ok || title.Bounds.H > 56 || title.Bounds.H < title.UnclippedBounds.H-1 {
		t.Errorf("quota title too narrow: %+v", title.Bounds)
	}
	b, ok := tt.AccessByRole(ui.RoleButton, "Refresh quotas")
	if !ok || b.Bounds.W < b.UnclippedBounds.W-1 || b.Bounds.H < 44 {
		t.Errorf("refresh clipped to %+v from %+v", b.Bounds, b.UnclippedBounds)
	}
	checkUI(t, tt)
}
