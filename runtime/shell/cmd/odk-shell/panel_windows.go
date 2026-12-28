package main

import (
	"sync"
	"time"

	"github.com/egoist/mygo"
)

func settleWindowsPanel(w *mygo.Window, kiosk bool) {
	if !kiosk {
		return
	}
	// NewWindow leaves the first show to the main loop when it draws Content.
	var timer *time.Timer
	w.OnShow(sync.OnceFunc(func() {
		correctPanel(w, mygo.Screen.PrimaryDisplay().Bounds, func(delay time.Duration, check func()) {
			timer = time.AfterFunc(delay, func() { mygo.RunOnMain(check) })
		})
	}))
	w.OnClosed(func() {
		if timer != nil {
			timer.Stop()
		}
	})
}
