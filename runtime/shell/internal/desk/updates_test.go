package desk

import (
	"errors"
	"slices"
	"testing"
)

func TestSmokeWaitsForFirstResults(t *testing.T) {
	for _, last := range []string{"reading", "agent", "disconnect"} {
		t.Run(last, func(t *testing.T) {
			var weather, agent func(any, error)
			captures := 0
			d := New(Options{Ready: func() { captures++ }, Send: func(method string, _ []any, done func(any, error)) {
				switch method {
				case "odk-weather-status":
					weather = done
				case "odk-personal-agent-status":
					agent = done
				default:
					done(fixture(method), nil)
				}
			}})
			d.Event("ready", nil)
			if !d.online.Peek() || weather == nil || agent == nil || captures != 0 {
				t.Fatalf("capture before initial replies: %d", captures)
			}
			d.Event("odk-data-changed", []any{[]any{"odk.tile.weather"}})
			finishWeather := func() { weather(nil, errors.New("offline")) }
			finishAgent := func() { agent(record{"state": "unavailable"}, nil) }
			first, second := finishAgent, finishWeather
			if last == "agent" {
				first, second = second, first
			}
			first()
			if captures != 0 {
				t.Fatal("captured with one pending result")
			}
			if last == "disconnect" {
				d.Disconnect()
				second()
				if captures != 0 || d.readings["weather"].data.Peek() != nil {
					t.Fatal("accepted a reply after disconnect")
				}
				return
			}
			second()
			r := d.readings["weather"]
			if captures != 1 || !r.busy.Peek() || r.data.Peek().text("state") != "unavailable" {
				t.Fatal("a second refresh delayed the first complete frame")
			}
			weather(fixture("odk-weather-status"), nil)
			if captures != 1 {
				t.Fatal("later update repeated the capture")
			}
		})
	}
}

func TestSmokeResolvesFailedAgentStatus(t *testing.T) {
	for _, result := range []string{"error", "nil", "missing state", "newer push"} {
		t.Run(result, func(t *testing.T) {
			var reply func(any, error)
			d := New(Options{Send: func(method string, _ []any, done func(any, error)) {
				if method == "odk-personal-agent-status" {
					reply = done
					return
				}
				done(fixture(method), nil)
			}})
			var frames []string
			d.Ready = func() { frames = append(frames, d.briefing.Peek().text("state")) }
			d.Event("ready", nil)
			want := "unavailable"
			switch result {
			case "nil":
				reply(nil, nil)
			case "missing state":
				reply(record{}, nil)
			default:
				if result == "newer push" {
					d.Event("odk-personal-agent-status", []any{fixture("odk-personal-agent-status")})
					want = "live"
				}
				reply(nil, errors.New("offline"))
			}
			if !slices.Equal(frames, []string{want}) {
				t.Fatalf("captured briefing states %q, want [%s]", frames, want)
			}
		})
	}
}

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
