package desk

import (
	"github.com/egoist/mygo/ui"
	"testing"
)

func TestNativeOverviewFacts(t *testing.T) {
	const first = "Today change is -0.82% and "
	const second = "Temperature is 25.00°C."
	const summary = first + second
	for _, size := range []float32{320, 1280} {
		d, tt := newDeskTest(t, size, 776, "system", true)
		d.briefing.Set(record{"state": "live", "items": []any{record{
			"text":     summary,
			"segments": []any{record{"text": first, "icon": "portfolio"}, record{"text": second, "icon": "weather"}},
		}}})
		for _, theme := range []string{"system", "pixel"} {
			d.selected.Set(theme)
			tt.Frame()
			if _, ok := tt.AccessByRole(ui.RoleStatus, summary); !ok {
				t.Errorf("missing briefing in %s: %v", theme, tt.Texts())
			}
			for _, word := range []string{"Today", "Temperature"} {
				if r, ok := tt.Find(word); !ok || r.W == 0 || r.X < 0 || r.X+r.W > size+1 {
					t.Errorf("%s width %.0f: %s token cut: %v", theme, size, word, r)
				}
			}
		}
		d.Disconnect()
		tt.Frame()
		if !tt.HasText("Previous briefing") {
			t.Error("stale briefing lost")
		}
		checkUI(t, tt)
	}
}
