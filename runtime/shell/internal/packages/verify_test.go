package packages

import (
	"reflect"
	"testing"
)

func TestInspectionEvidence(t *testing.T) {
	job := inspection{Readings: Object{"desk.example": Object{"ok": true, "state": "live"}}}
	job.reply(t.Context(), Object{"type": "odk-user-app-data-read", "readingId": "desk.example"})
	for _, report := range []Object{nil, {}, {"visible": false}, {"visible": true, "error": "script error"}, {"preview": Object{"width": 320}}} {
		if v := job.verdict(report); v["ok"] != false {
			t.Fatalf("incomplete inspection accepted: %v", v)
		}
	}
	report := Object{"visible": true, "preview": Object{"width": 320}}
	if v := job.verdict(report); !reflect.DeepEqual(v, Object{"ok": true}) {
		t.Fatalf("unexpected installation verdict: %v", v)
	}
	job.Preview = true
	if v := job.verdict(Object{"visible": true}); v["ok"] != false {
		t.Fatal("missing preview accepted")
	}
	want := Object{"ok": true, "preview": report["preview"], "reads": Object{"populated": 1, "unavailable": 0}}
	if v := job.verdict(report); !reflect.DeepEqual(v, want) {
		t.Fatalf("preview: %v", v)
	}
}
