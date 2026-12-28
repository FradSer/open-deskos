//go:build !android && !ios

package main

import (
	"github.com/egoist/mygo"
	"testing"
)

func TestHostWindowModes(t *testing.T) {
	screen := mygo.Display{
		Bounds:   mygo.Rectangle{X: -1920, Y: 32, Width: 1920, Height: 1280},
		WorkArea: mygo.Rectangle{X: -1920, Y: 32, Width: 1920, Height: 1240},
	}
	t.Setenv("ODK_SHELL_WIDTH", "320abc")
	t.Setenv("ODK_SHELL_HEIGHT", "-1")
	normal := windowOptions(false, false, screen)
	if normal.Frameless || normal.DisableResize || normal.DisableMove || normal.Width > screen.WorkArea.Width || normal.Height >= screen.WorkArea.Height || normal.Hidden {
		t.Errorf("expected a resizable window inside work area, got %dx%d", normal.Width, normal.Height)
	}
	kiosk := windowOptions(true, false, screen)
	if !kiosk.Frameless || !kiosk.DisableResize || !kiosk.DisableMove || kiosk.Width != 1920 || kiosk.Height != 1280 || kiosk.Position == nil || kiosk.Position.X != -1920 || kiosk.Position.Y != 32 {
		t.Error("kiosk did not match full panel geometry")
	}
	t.Setenv("ODK_SHELL_WIDTH", "1320")
	t.Setenv("ODK_SHELL_HEIGHT", "876")
	if resize := windowOptions(false, false, screen); resize.Width != 1320 || resize.Height != 876 {
		t.Fatal("valid window size ignored")
	}
	smoke := windowOptions(false, true, screen)
	if !smoke.Hidden || !smoke.DisableFocus || !smoke.SkipTaskbar || smoke.Width != 1280 || smoke.Height != 776 || smoke.Frameless {
		t.Error("smoke mode should be non-activating with deterministic dimensions")
	}
}
