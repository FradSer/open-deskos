package desk

import (
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

func TestWeReadKeyboard(t *testing.T) {
	for _, theme := range []string{"system", "pixel"} {
		t.Run(theme, func(t *testing.T) {
			d, tt := newDeskTest(t, 390, 640, theme, true)
			text := strings.Repeat("A few words in English and 一小段中文。", 64)
			book := func(prefix string) record {
				return record{"status": "live", "highlight": record{"markText": prefix + text + " The end.", "title": "Book title"}}
			}
			requests := 0
			d.Send = func(method string, _ []any, done func(any, error)) {
				if method == "odk-weread-highlight" {
					requests++
					done(book("Another excerpt. "), nil)
					return
				}
				done(fixture(method), nil)
			}
			d.readings["weread"].data.Set(book("Start here. "))
			d.selectPage("reading")
			d.open("weread")
			tt.Advance(time.Millisecond * 120)
			tt.MoveTo(touchArea(t, tt, "Back").Center())
			if err := tt.Focus("Refresh highlight"); err != nil {
				t.Fatal(err)
			}
			tt.Frame()
			excerpt := func() float32 { return touchArea(t, tt, "Highlight excerpt").Y }
			title := touchArea(t, tt, "Book title")
			press := func(key ui.Key) float32 {
				tt.Key(0, key)
				tt.Advance(120 * time.Millisecond)
				if d.page.Peek() != "reading" || d.app.Peek() != "weread" || touchArea(t, tt, "Book title") != title {
					t.Fatal("reading key displaced the book or left the App")
				}
				return excerpt()
			}
			start := excerpt()
			next := press(ui.KeyPageDown)
			if next >= start {
				t.Error("Page Down did not scroll the excerpt")
			}
			if press(ui.KeyPageUp) != start {
				t.Error("Page Up did not return to the first page")
			}
			last := press(ui.KeyEnd)
			if last >= next || last+touchArea(t, tt, "Highlight excerpt").H > title.Y {
				t.Error("End did not reveal the last line")
			}
			screenshot(t, tt, "reading-end-"+theme)
			updated := book("Start here. ")
			updated["updatedAt"] = 1000
			d.readings["weread"].data.Set(updated)
			tt.Advance(time.Millisecond * 120)
			if excerpt() != last {
				t.Error("metadata refresh scrolled the same excerpt")
			}
			if press(ui.KeyHome) != start {
				t.Error("Home did not return to the first line")
			}
			press(ui.KeyEnd)
			if requests != 0 {
				t.Fatal("paging sent a refresh request")
			}
			if press(ui.KeyEnter) != start || requests != 1 || !tt.HasText("Another excerpt.") {
				t.Error("Enter did not open a new highlight at the top")
			}
			press(ui.KeySpace)
			if requests != 2 {
				t.Error("Space did not trigger a single refresh")
			}
			checkUI(t, tt)
		})
	}
}
