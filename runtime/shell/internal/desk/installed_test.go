package desk

import (
	"errors"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

func notesApp() record {
	return record{"id": "notes", "kind": "app", "name": "Notes", "revision": "1"}
}

func TestInstalledAppPageIndicator(t *testing.T) {
	d, tt := newDeskTest(t, 1024, 600, "pixel", true)
	d.packages.Set([]record{notesApp()})
	d.reconcile()
	const page = "installed:notes"
	const label = "Notes, page 4 of 4"
	show := func() ui.Point {
		d.selectPage(page)
		tt.Advance(100 * time.Millisecond)
		return touchArea(t, tt, label).Center()
	}
	start := show()
	for _, drag := range []struct {
		dx, dy float32
		cancel bool
	}{{0, -23, false}, {76, -81, false}, {0, -120, true}} {
		fingerSwipe(tt, start, drag.dx, drag.dy, drag.cancel)
		if d.page.Peek() != page {
			t.Fatal("a small, diagonal or canceled drag left the App")
		}
	}
	fingerSwipe(tt, start, 120, 0, false)
	if d.index() != 2 {
		t.Fatal("horizontal swipe did not return to the previous page")
	}
	fingerSwipe(tt, show(), 0, -120, false)
	if d.page.Peek() != "home" {
		t.Error("upward swipe failed to return Home")
	}
	show()
	activate(t, tt, label)
	if d.page.Peek() != "home" {
		t.Error("tapping the last page indicator failed to return Home")
	}
	for _, key := range []ui.Key{ui.KeyUp, ui.KeyEnter, ui.KeySpace} {
		show()
		if err := tt.Focus(label); err != nil {
			t.Fatal(err)
		}
		tt.Key(0, key)
		tt.Frame()
		if d.page.Peek() != "home" {
			t.Errorf("key %v failed to return Home", key)
		}
	}
	checkUI(t, tt)
}

func TestInstalledCatalogRetry(t *testing.T) {
	d, tt := newDeskTest(t, 320, 568, "system", true)
	var requests []func(any, error)
	d.Send = func(method string, _ []any, done func(any, error)) {
		if method == "odk-user-apps-list" {
			requests = append(requests, done)
			return
		}
		done(fixture(method), nil)
	}
	mounts := 0
	d.Package = func(id, revision string, _ ui.Reader[string], _ func()) { mounts++; ui.Text("Notebook") }
	d.Event("odk-user-apps-changed", nil)
	valid := record{"ok": true, "apps": []any{notesApp()}}
	requests[0](valid, nil)
	d.selectPage("installed:notes")
	tt.Frame()
	d.Event("odk-user-apps-changed", nil)
	requests[1](nil, errors.New("missing"))
	tt.Frame()
	if !tt.HasText("stale") || !tt.HasText("Notebook") {
		t.Fatalf("missing stale catalog warning %q", tt.Texts())
	}
	screenshot(t, tt, "installed-retry-system-320")
	activate(t, tt, "Refresh installed apps")
	if len(requests) != 3 {
		t.Fatal("retry did not issue exactly one request")
	}
	requests[2](record{"ok": true}, nil)
	tt.Frame()
	if !tt.HasText("stale") || !tt.HasText("Notebook") || mounts != 1 {
		t.Fatal("invalid response removed or reloaded the installed App")
	}
	for _, bad := range []any{[]any{nil}, []any{record{}}, []any{notesApp(), notesApp()}} {
		activate(t, tt, "Refresh installed apps")
		requests[len(requests)-1](record{"ok": true, "apps": bad}, nil)
		tt.Frame()
		if !tt.HasText("stale") || !tt.HasText("Notebook") || mounts != 1 {
			t.Fatal("invalid entry replaced the last working list")
		}
	}
	requests = nil
	activate(t, tt, "Refresh installed apps")
	d.Event("odk-user-apps-changed", nil)
	requests[1](fixture("odk-user-apps-list"), nil)
	requests[0](valid, nil)
	tt.Frame()
	if tt.HasText("stale") || tt.HasText("Notebook") || d.page.Peek() != "home" {
		t.Fatal("late catalog overrode a more recent empty one")
	}
	d.Disconnect()
	d.Event("ready", nil)
	requests[2](record{"ok": false}, nil)
	tt.Frame()
	if !tt.HasText("Installed apps unavailable") || tt.HasText("stale") {
		t.Fatalf("incorrect initial failure warning %q", tt.Texts())
	}
	activate(t, tt, "Refresh installed apps")
	requests[3](fixture("odk-user-apps-list"), nil)
	tt.Frame()
	if tt.HasText("Installed apps unavailable") {
		t.Fatal("successful retry kept the failure warning")
	}
	checkUI(t, tt)
}

func TestInstalledPlacementDetails(t *testing.T) {
	d, tt := newDeskTest(t, 390, 728, "pixel", true)
	d.Package = func(id, revision string, _ ui.Reader[string], _ func()) { ui.Text("New Widget") }
	update := func(items ...any) {
		d.Send = func(method string, _ []any, done func(any, error)) {
			if method == "odk-user-apps-list" {
				done(record{"ok": true, "apps": items}, nil)
				return
			}
			done(fixture(method), nil)
		}
		d.Event("odk-user-apps-changed", nil)
		tt.Advance(time.Millisecond * 120)
	}
	update(
		record{"id": "clock", "name": "Clock", "revision": "1", "kind": "widget", "placementError": "occupied-placement"},
		record{"id": "sleep", "name": "Sleep", "revision": "1", "kind": "widget", "placementError": "desktop-full"},
		record{"id": "map", "name": "Map", "revision": "1", "kind": "widget", "placementError": "unavailable-page"},
		record{"id": "news", "name": "News", "revision": "1", "kind": "widget", "placementError": "invalid-placement"},
	)
	inspect := func() {
		activate(t, tt, "4 unplaced widgets")
		for _, want := range []string{"Clock · A built-in tile occupies this cell.", "Sleep · The desk is full.", "Map · The page is unavailable.", "News · The placement does not fit.", "move or remove"} {
			if !tt.HasText(want) {
				t.Errorf("missing %q in %q", want, tt.Texts())
			}
		}
		if tt.HasText("New Widget") {
			t.Fatal("unplaced widget became active")
		}
	}
	inspect()
	screenshot(t, tt, "installed-placement-pixel-390")
	d.open("app-manager")
	tt.Advance(time.Millisecond * 130)
	inspect()
	d.Back()
	update(record{"id": "news", "name": "News", "kind": "widget", "revision": "1", "placement": record{"pageId": "removed", "col": "1", "row": "2"}})
	if !tt.HasText("News · The placement is unavailable.") || tt.HasText("New Widget") {
		t.Error("unexpected placement did not surface the missing destination")
	}
	d.selectPage("desk")
	update(record{"id": "news", "name": "News", "revision": "1", "kind": "widget", "placement": record{"pageId": "desk", "col": "1", "row": "3"}})
	if !tt.HasText("New Widget") || tt.HasText("unplaced widgets") || tt.HasText("move or remove") {
		t.Fatal("new placement did not clear the warning")
	}
	checkUI(t, tt)
}
