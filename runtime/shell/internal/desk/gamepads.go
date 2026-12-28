//go:build !android && !ios

package desk

import (
	"time"

	"github.com/egoist/mygo/plugins/game/gamepad"
	"github.com/egoist/mygo/ui"
)

type padBinding struct {
	button gamepad.Button
	key    string
	repeat bool
}

// Read one action per sample. Back takes precedence over confirmation.
var padBindings = [...]padBinding{
	{gamepad.East, "back", false}, {gamepad.Back, "back", false},
	{gamepad.South, "primary", false}, {gamepad.North, "mic", false},
	{gamepad.LeftShoulder, "page-previous", false}, {gamepad.RightShoulder, "page-next", false},
	{gamepad.Up, "up", true}, {gamepad.Down, "down", true},
	{gamepad.Left, "left", true}, {gamepad.Right, "right", true},
}

type padInput struct {
	pad  *gamepad.Pad
	last gamepad.State
	held padBinding
	next time.Time
}

func (p *padInput) read(pad *gamepad.Pad, state gamepad.State, now time.Time) string {
	// A new controller or a resumed window can already have a button down.
	if pad == nil || pad != p.pad {
		*p = padInput{pad: pad, last: state}
		return ""
	}
	last := p.last
	p.last = state
	for _, binding := range padBindings {
		if state.JustPressed(last, binding.button) {
			p.held = binding
			p.next = now.Add(450 * time.Millisecond)
			return binding.key
		}
	}
	if !p.held.repeat || !state.Pressed(p.held.button) || now.Before(p.next) {
		return ""
	}
	p.next = now.Add(130 * time.Millisecond)
	return p.held.key
}

// MyGo exposes readable controllers in connection order. An unplug during
// State() can remove the first pad, so continue to the next connected one.
func (d *Desk) Gamepads() {
	d.watchGamepads(func() (*gamepad.Pad, gamepad.State) {
		for _, pad := range gamepad.Pads() {
			state := pad.State()
			if pad.Connected() {
				return pad, state
			}
		}
		return nil, gamepad.State{}
	})
}

func (d *Desk) watchGamepads(read func() (*gamepad.Pad, gamepad.State)) {
	c := ui.Current()
	ui.Watch(func() bool { return c.WindowActive().Get() && !c.WindowHidden().Get() }, func(active, _ bool) {
		if !active {
			return
		}
		var input padInput
		var cancel func()
		var poll func()
		poll = func() {
			pad, state := read()
			d.gamepad.Set(pad != nil)
			delay := time.Second
			if pad != nil {
				delay = time.Second / 30
			}
			cancel = c.After(delay, poll)
			if key := input.read(pad, state, c.Now()); key != "" {
				d.input(key, "")
			}
		}
		cancel = c.After(0, poll)
		ui.OnCleanup(func() { cancel() })
	})
}
