//go:build !android && !ios

package main

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"github.com/egoist/mygo"
)

func TestGraphicsLauncher(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("CM5 uses Unix bind mounts")
	}
	parent := t.TempDir()
	current := filepath.Join(parent, "current")
	check := func(want string, wantError bool) {
		t.Helper()
		launcher, err := graphicsLauncher(current)
		if launcher != want || (err != nil) != wantError {
			t.Fatalf("launcher %q, error %v, want %q, error=%v", launcher, err, want, wantError)
		}
	}
	check("", false)
	if err := os.Symlink("missing", current); err != nil {
		t.Fatal(err)
	}
	check("", true)
	if err := os.MkdirAll(filepath.Join(parent, "missing", "usr"), 0755); err != nil {
		t.Fatal(err)
	}
	check(filepath.Join(current, "run"), false)
	if err := os.Remove(filepath.Join(current, "usr")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("/usr", filepath.Join(current, "usr")); err != nil {
		t.Fatal(err)
	}
	check("", false)
}

func TestHostBrowser(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("CM5 uses a Unix host launcher")
	}
	const link = "https://example.invalid/desk?note=a%20b&view=1#today"
	t.Setenv("EXPECT_URL", link)
	launcher := filepath.Join(t.TempDir(), "host")
	const mock = `#!/bin/sh
test "$#" = 3 && test "$1" = /usr/bin/gio && test "$2" = open && test "$3" = "$EXPECT_URL"
`
	if err := os.WriteFile(launcher, []byte(mock), 0700); err != nil {
		t.Fatal(err)
	}
	if err := openHostURL(launcher, link); err != nil {
		t.Fatal(err)
	}
}

func TestHostWindowModes(t *testing.T) {
	screen := mygo.Display{
		Bounds:   mygo.Rectangle{X: -1920, Y: 32, Width: 1920, Height: 1280},
		WorkArea: mygo.Rectangle{X: -1920, Y: 32, Width: 1920, Height: 1240},
	}
	t.Setenv("ODK_SHELL_WIDTH", "320abc")
	t.Setenv("ODK_SHELL_HEIGHT", "-1")
	normal := windowOptions(false, false, screen)
	if normal.HideWindowButtons || normal.Transparent {
		t.Error("a desktop window needs system controls and an opaque fallback")
	}
	switch runtime.GOOS {
	case "darwin":
		if normal.TitleBarStyle != mygo.TitleBarHiddenInset || normal.TitleBarHeight != 52 || normal.Vibrancy != mygo.VibrancyTitlebar {
			t.Error("expected the macOS window controls in the desk toolbar")
		}
	case "windows":
		if normal.TitleBarStyle != mygo.TitleBarDefault || normal.Vibrancy != mygo.VibrancyMica {
			t.Error("expected a Windows title bar and Mica where available")
		}
	default:
		if normal.TitleBarStyle != mygo.TitleBarDefault || normal.Vibrancy != mygo.VibrancyNone {
			t.Error("expected the host window decorations")
		}
	}
	if normal.Frameless || normal.DisableResize || normal.DisableMove || normal.Width > screen.WorkArea.Width || normal.Height >= screen.WorkArea.Height || normal.Hidden {
		t.Errorf("expected a resizable window inside work area, got %dx%d", normal.Width, normal.Height)
	}
	kiosk := windowOptions(true, false, screen)
	if kiosk.TitleBarStyle != "" || kiosk.Vibrancy != mygo.VibrancyNone {
		t.Error("a Panel must not request desktop window decorations")
	}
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
