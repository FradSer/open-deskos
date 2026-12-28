package desk

import (
	"slices"
	"testing"
)

func TestReadUpdate(t *testing.T) {
	var methods []string
	var complete func(any, error)
	d := New(Options{Send: func(method string, args []any, done func(any, error)) {
		if method == "odk-weather-status" && object(args[0]).flag("force") {
			t.Error("a notification must never trigger another provider request")
		}
		methods = append(methods, method)
		complete = done
	}})
	d.online.Set(true)
	push := func(keys ...any) { d.Event("odk-data-changed", []any{keys}) }
	push("odk.tile.weather")
	first := complete
	push("odk.tile.weather", "odk.tile.weather")
	first(map[string]any{}, nil)
	push("futu-poller", "odk.tile.weread.latest", "odk.app.pi-sessions.completed", "odk.page.quota", "unknown")
	want := []string{"odk-weather-status", "odk-weather-status", "odk-futu-holdings", "odk-weread-highlight", "odk-pi-sessions", "odk-opencode-go-status"}
	if !slices.Equal(methods, want) {
		t.Fatalf("updated %v want %v", methods, want)
	}
}
