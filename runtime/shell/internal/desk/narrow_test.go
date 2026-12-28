package desk

import (
	"strconv"
	"testing"
	"time"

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
