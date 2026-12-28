package desk

import (
	"fmt"
	"slices"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

func TestRecordedToolResults(t *testing.T) {
	d, _ := newDeskTest(t, 1280, 776, "pixel", true)
	events := []record{
		{"kind": "result", "isError": true, "toolName": "prior", "text": "before the visible calls"},
		{"kind": "tool", "toolName": "first", "text": "call A"},
		{"kind": "thinking", "text": "private"},
		{"kind": "tool", "toolName": "second", "text": "call B"},
		{"kind": "tool", "toolName": "third", "toolCallId": "3", "text": "call C"},
		{"kind": "result", "toolName": "first", "text": "success A"},
		{"kind": "result", "isError": true, "toolName": "second", "text": "failure B"},
		{"kind": "result", "toolCallId": "3", "text": "success C"},
		{"kind": "tool", "toolName": "fourth", "toolCallId": "4", "text": "call D"},
		{"kind": "thinking", "text": "still private"},
		{"kind": "result", "toolCallId": "4", "text": "success D"},
		{"kind": "tool", "toolName": "last", "toolCallId": "5", "text": "no result"},
	}
	tt := ui.NewTester(func() { ui.Column().Children(func() { d.eventRows(events) }) }, 720, 1200)
	defer tt.Close()
	texts := tt.Texts()
	for _, s := range []string{"prior · Failed", "first · Done", "second · Failed", "third · Done", "fourth · Done", "last · Pending", "Thinking…", "success D"} {
		if !slices.Contains(texts, s) {
			t.Errorf("missing %q: %q", s, texts)
		}
	}
	if slices.Contains(texts, "private") || slices.Contains(texts, "still private") {
		t.Error("exposed folded events")
	}
	count := 0
	for _, v := range texts {
		if v == "fourth · Done" {
			count++
		}
	}
	if count != 1 {
		t.Error("a contiguous result must use the call title once")
	}
}

func TestLiveSessionReadingPosition(t *testing.T) {
	d, tt := newDeskTest(t, 1024, 600, "system", true)
	history := []any{}
	d.Send = func(method string, args []any, done func(any, error)) {
		if method == "odk-pi-session-events" {
			for range 16 {
				history = append(history, record{"kind": "user", "text": fmt.Sprintf("Request %d", len(history)+1)})
			}
			done(record{"ok": true, "events": slices.Clone(history)}, nil)
			return
		}
		done(fixture(method), nil)
	}
	d.open("pi-sessions")
	tt.Frame()
	activate(t, tt, "Review the weekly report")
	sc := d.sessions.detail
	tt.Advance(100 * time.Millisecond)
	if sc.MaxY() <= 0 || sc.Y() != sc.MaxY() {
		t.Fatalf("initial y=%v max=%v", sc.Y(), sc.MaxY())
	}
	sc.ScrollTo(0, 10)
	tt.Frame()
	tt.Advance(2200 * time.Millisecond)
	if sc.Y() != 10 {
		t.Errorf("lost reading position: y=%v max=%v", sc.Y(), sc.MaxY())
	}
	old := sc.MaxY()
	sc.ScrollTo(0, old)
	tt.Frame()
	tt.Advance(2200 * time.Millisecond)
	if sc.Y() != sc.MaxY() || sc.Y() <= old {
		t.Errorf("did not follow y=%v max=%v previous=%v", sc.Y(), sc.MaxY(), old)
	}
}
