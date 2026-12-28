//go:build !android && !ios

package desk

import (
	"testing"
	"time"

	"github.com/FradSer/open-deskos/runtime/shell/assets"
	"github.com/egoist/mygo/plugins/game/gamepad"
	"github.com/egoist/mygo/ui"
)

func padState(buttons ...gamepad.Button) gamepad.State {
	var state gamepad.State
	for _, b := range buttons {
		state.Buttons[b] = 1
	}
	return state
}

func TestGamepadBindings(t *testing.T) {
	at := time.Unix(0, 0)
	var input padInput
	pad := &gamepad.Pad{}
	for _, test := range []struct {
		button gamepad.Button
		intent string
		repeat bool
	}{
		{gamepad.Left, "left", true}, {gamepad.Right, "right", true}, {gamepad.Down, "down", true}, {gamepad.Up, "up", true},
		{gamepad.LeftShoulder, "page-previous", false}, {gamepad.RightShoulder, "page-next", false},
		{gamepad.South, "primary", false}, {gamepad.East, "back", false}, {gamepad.Back, "back", false}, {gamepad.North, "mic", false},
	} {
		t.Run(test.intent, func(t *testing.T) {
			step := func(ms int, want string, buttons ...gamepad.Button) {
				t.Helper()
				at = at.Add(time.Duration(ms) * time.Millisecond)
				if got := input.read(pad, padState(buttons...), at); got != want {
					t.Fatalf("after %d ms, buttons %v returned %q, want %q", ms, buttons, got, want)
				}
			}
			step(0, "")
			step(1, test.intent, test.button)
			step(449, "", test.button)
			repeat := ""
			if test.repeat {
				repeat = test.intent
			}
			step(1, repeat, test.button)
			step(129, "", test.button)
			step(1, repeat, test.button)
			step(2000, repeat, test.button)
			step(0, "", test.button)
			step(0, "")
			step(1000, "")
		})
	}
}

func TestGamepadReconnectAndPriority(t *testing.T) {
	var input padInput
	a, b := &gamepad.Pad{}, &gamepad.Pad{}
	now := time.Unix(0, 0)
	input.read(a, padState(), now)
	if got := input.read(a, padState(gamepad.South, gamepad.East), now); got != "back" {
		t.Fatalf("cancel lost priority: %q", got)
	}
	if got := input.read(a, padState(gamepad.South), now); got != "" {
		t.Fatalf("chord replayed %q", got)
	}
	if got := input.read(b, padState(gamepad.North), now); got != "" {
		t.Fatalf("replacement activated %q", got)
	}
	input.read(nil, padState(), now)
	if got := input.read(a, padState(gamepad.South), now); got != "" {
		t.Fatalf("reconnection activated %q", got)
	}
	input.read(a, padState(), now)
	if got := input.read(a, padState(gamepad.South), now); got != "primary" {
		t.Fatalf("fresh press lost %q", got)
	}
}

func TestGamepadWindowLifecycle(t *testing.T) {
	if err := assets.Load(); err != nil {
		t.Fatal(err)
	}
	pad := &gamepad.Pad{}
	buttons := padState()
	polls, toggles := 0, 0
	d := New(Options{Send: func(method string, args []any, done func(any, error)) {
		if method == "odk-personal-agent-toggle" {
			toggles++
		}
		done(fixture(method), nil)
	}})
	d.Event("ready", nil)
	tt := ui.NewTester(func() {
		d.View()
		d.watchGamepads(func() (*gamepad.Pad, gamepad.State) {
			polls++
			return pad, buttons
		})
	}, 1024, 600)
	t.Cleanup(tt.Close)
	tt.SetWindowActive(true)
	tick := func() { tt.Advance(80 * time.Millisecond) }
	tick()
	if _, ok := tt.Find("Gamepad connected"); !ok {
		t.Fatalf("missing controller status %q", tt.Texts())
	}
	for _, hide := range []bool{true, false} {
		if hide {
			tt.SetWindowHidden(true)
		} else {
			tt.SetWindowActive(false)
		}
		tt.Frame()
		before := polls
		buttons = padState(gamepad.North)
		tt.Advance(2 * time.Second)
		if polls != before {
			t.Fatalf("background polls %d", polls-before)
		}
		if hide {
			tt.SetWindowHidden(false)
		} else {
			tt.SetWindowActive(true)
		}
		tick()
		tick()
		if toggles != 0 {
			t.Fatal("resuming with a button held started recording")
		}
		buttons = padState()
		tick()
	}
	buttons = padState(gamepad.North)
	tick()
	tick()
	if toggles != 1 {
		t.Fatalf("one press sent %d microphone requests", toggles)
	}
	pad = nil
	tick()
	if _, ok := tt.Find("Gamepad connected"); ok {
		t.Fatal("disconnected pad still reported")
	}
	checkUI(t, tt)
}
