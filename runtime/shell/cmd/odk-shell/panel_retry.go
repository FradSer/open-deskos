//go:build !android && !ios

package main

import (
	"log"
	"time"

	"github.com/egoist/mygo"
)

type panelWindow interface {
	IsDestroyed() bool
	IsVisible() bool
	IsMinimized() bool
	IsFocused() bool
	IsMaximized() bool
	Unmaximize()
	SetFullScreen(bool)
	Bounds() mygo.Rectangle
	SetBounds(mygo.Rectangle)
}

// Windows can discard a request at logon. Measure the complete rectangle,
// including its origin. MyGo caches the fullscreen flag after one request.
func correctPanel(w panelWindow, display mygo.Rectangle, after func(time.Duration, func())) {
	attempts := 0
	var check func()
	check = func() {
		if w.IsDestroyed() || !w.IsVisible() || w.IsMinimized() || w.Bounds() == display {
			return
		}
		attempts++
		if w.IsFocused() {
			if w.IsMaximized() {
				w.Unmaximize()
			}
			w.SetFullScreen(true)
		}
		if w.Bounds() != display {
			// MyGo clears WS_MAXIMIZE and sets SWP_NOACTIVATE | SWP_NOZORDER.
			w.SetBounds(display)
		}
		if actual := w.Bounds(); actual != display {
			if attempts == 8 {
				log.Printf("panel bounds after %d attempts: got %v, want %v", attempts, actual, display)
				return
			}
			after(400*time.Millisecond, check)
		}
	}
	after(600*time.Millisecond, check)
}
