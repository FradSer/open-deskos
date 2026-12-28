package main

import (
	"testing"

	"github.com/egoist/mygo"
)

func TestPanelUsesFullWindowsDisplayFromFirstFrame(t *testing.T) {
	t.Setenv("ODK_SHELL_WIDTH", "640")
	t.Setenv("ODK_SHELL_HEIGHT", "480")
	screen := mygo.Display{
		Bounds:   mygo.Rectangle{X: -1280, Y: 30, Width: 1280, Height: 800},
		WorkArea: mygo.Rectangle{X: -1280, Y: 30, Width: 1280, Height: 760},
	}
	panel := windowOptions(true, false, screen)
	if panel.Width != 1280 || panel.Height != 800 || panel.Position == nil || panel.Position.X != -1280 || panel.Position.Y != 30 {
		t.Fatal("panel must ignore configured size and work area")
	}
	if panel.Panel || panel.AlwaysOnTop || !panel.DisableShadow || !panel.Frameless || !panel.DisableMove || !panel.DisableResize || !panel.DisableMinimize || !panel.DisableMaximize {
		t.Fatal("expected a locked, shadowless window without topmost behavior")
	}
}
