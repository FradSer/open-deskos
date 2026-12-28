package desk

import (
	"slices"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

func TestInstalledContentLifetime(t *testing.T) {
	d, tt := newDeskTest(t, 1280, 776, "system", true)
	var opened, closed []string
	d.Package = func(id, revision string, _ ui.Reader[string], _ func()) {
		opened = append(opened, id+revision)
		ui.Text(id + revision)
		ui.OnCleanup(func() { closed = append(closed, id+revision) })
	}
	widget := func(id, col string) record {
		return record{"id": id, "kind": "widget", "revision": "1", "placement": record{"pageId": "desk", "col": col, "row": "3"}}
	}
	widgets := []record{widget("left", "1"), widget("right", "2")}
	update := func(revision string) {
		entries := slices.Clone(widgets)
		if revision != "" {
			entries = append(entries, record{"id": "notes", "name": "Notes", "kind": "app", "revision": revision})
		}
		d.packages.Set(entries)
		d.reconcile()
		tt.Advance(time.Millisecond * 80)
		checkUI(t, tt)
	}
	update("1")
	d.selectPage("desk")
	tt.Advance(time.Millisecond * 100)
	tt.Resize(1080, 720)
	tt.Advance(time.Millisecond * 100)
	if !slices.Equal(opened, []string{"left1", "right1"}) || len(closed) != 0 {
		t.Errorf("resize remounted Widgets %v / %v", opened, closed)
	}
	widgets[1] = widget("right", "3")
	update("1")
	if slices.Contains(closed, "left1") {
		t.Error("moving a neighbor destroyed the unchanged Widget")
	}
	d.selectPage("installed:notes")
	tt.Advance(time.Millisecond * 100)
	if !tt.HasText("notes1") {
		t.Fatal("App did not mount")
	}
	widgets = nil
	update("1")
	if slices.Contains(closed, "notes1") {
		t.Error("unrelated change destroyed the App")
	}
	update("2")
	if !tt.HasText("notes2") || tt.HasText("notes1") || !slices.Contains(closed, "notes1") {
		t.Error("stale revision")
	}
	update("")
	if !slices.Contains(closed, "notes2") || d.page.Peek() != "home" || tt.HasText("notes2") {
		t.Error("removed App still visible")
	}
}
