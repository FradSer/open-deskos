//go:build !android && !ios

package main

import (
	"errors"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/FradSer/open-deskos/runtime/shell/internal/packages"
	"github.com/FradSer/open-deskos/runtime/shell/internal/service"
	"github.com/egoist/mygo"
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

func TestDocumentRequestsUseOnlyHostIdentity(t *testing.T) {
	doc := packages.Object{"appId": "installed", "revision": "current", "token": "private"}
	for kind, method := range map[string]string{"data": "publish", "data-read": "read-data", "api-read": "api", "device": "device"} {
		request, args := requestFor(doc, packages.Object{"type": "odk-user-app-" + kind, "appId": "other", "revision": "wrong", "frameToken": "unknown", "command": "install"})
		if request != "odk-user-apps-"+method || args["appId"] != "installed" || args["revision"] != "current" || args["frameToken"] != "private" || args["command"] != nil {
			t.Error(request, args)
		}
	}
	if method, args := requestFor(doc, packages.Object{"type": "odk-user-apps-dispatch"}); method != "" || args != nil {
		t.Fatal(method, args)
	}
}

// MyGo owns the main OS thread. Only the explicit graphical acceptance lane
// runs this entry point. Normal go test runs the headless assertions above.
func TestMain(m *testing.M) {
	if os.Args[len(os.Args)-1] != "--test-document" {
		os.Exit(m.Run())
	}
	if err := checkDocument(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func checkDocument() error {
	if err := enterGraphics(false); err != nil {
		return err
	}
	server, err := packages.Register()
	if err != nil {
		return err
	}
	h := &host{packages: server}
	sequence := []string{"system", "pixel", "system"}
	step := 0
	theme := ui.NewSignal(sequence[step])
	visible := ui.NewSignal(false)
	widget := false
	outcome := errors.New("did not receive package result")
	finish := func(err error) { outcome = err; mygo.App.Quit() }
	event := func(name string, args []any) {
		h.ui.Post(func() {
			if name == "ready" {
				visible.Set(true)
				return
			}
			if len(args) != 1 {
				finish(fmt.Errorf("unexpected %q", name))
				return
			}
			data, _ := args[0].(packages.Object)
			if name == "released" && step == len(sequence) && data["late"] == "frame-inactive" {
				if widget && data["mounts"] == float64(2) {
					finish(nil)
					return
				}
				if !widget && data["mounts"] == float64(1) {
					widget = true
					step = 0
					theme.Set(sequence[step])
					visible.Set(true)
					return
				}
			}
			phase := theme.Peek()
			if step == len(sequence) || name != "report" || data["theme"] != phase || data["draft"] != "unsent" || data["allowed"] != float64(7) || data["denied"] != "data-not-granted" || data["isolated"] != true {
				finish(fmt.Errorf("unexpected %q in %q: %v", name, phase, data))
				return
			}
			if data["inert"] != widget || widget && data["focused"] != false || data["scheme"] != map[string]string{"system": "light dark", "pixel": "dark"}[phase] {
				finish(fmt.Errorf("invalid presentation: widget=%v, %v", widget, data))
				return
			}
			if phase == "system" {
				font, _ := data["font"].(string)
				if data["radius"] != fmt.Sprintf("%gpx", h.ui.Theme().Radius) || !strings.HasPrefix(font, "system-ui") {
					finish(fmt.Errorf("system radius %v, font %q", data["radius"], font))
					return
				}
			} else if data["radius"] != "0px" || data["pixelFont"] != true {
				finish(fmt.Errorf("pixel radius %v, font loaded %v", data["radius"], data["pixelFont"]))
				return
			}
			step++
			if step == len(sequence) {
				visible.Set(false)
			} else {
				theme.Set(sequence[step])
			}
		})
	}
	mygo.App.SetActivationPolicy(mygo.ActivationPolicyAccessory)
	mygo.App.OnReady(func() {
		opts := windowOptions(false, true, mygo.Screen.PrimaryDisplay())
		opts.Width, opts.Height = 480, 500
		opts.Content = ui.View(func() {
			h.ui = ui.Current()
			ui.Show(visible.Get, func() {
				id := "read-only"
				var back func()
				if !widget {
					id = "test-card"
					back = func() { finish(errors.New("unexpected return")) }
				}
				h.mount(id, strings.Repeat("a", 32), theme, back)
			})
			h.ui.After(12*time.Second, func() { finish(fmt.Errorf("document timeout at step %d (%s)", step, theme.Peek())) })
			h.client, err = service.Start("testdata", true, event)
			if err != nil {
				finish(err)
			}
		})
		h.window = mygo.NewWindow(opts)
		h.window.ShowInactive()
	})
	runErr := mygo.App.Run()
	if h.client != nil {
		h.client.Close()
	}
	return errors.Join(outcome, runErr)
}
func TestInstalledSurfaceInput(t *testing.T) {
	for _, widget := range []bool{false, true} {
		page := &ui.TestWebView{}
		tt := ui.NewTester(func() {
			ui.Column().Style(s.Width(s.Fill), s.Height(s.Fill)).Children(func() {
				ui.Button("Before")
				documentSurface(page, widget)
				ui.Button("After")
			})
		}, 400, 340)
		tt.SetWindowActive(true)
		if captured := tt.WebViewAt(ui.Point{X: 200, Y: 160}) == page; captured == widget {
			t.Errorf("widget=%t: WebView received pointer=%t", widget, captured)
		}
		if err := tt.Focus("Before"); err != nil {
			t.Fatal(err)
		}
		tt.Key(0, ui.KeyTab)
		if tt.Focused("After") != widget {
			t.Errorf("widget=%t: wrong tab order", widget)
		}
		tt.Close()
	}
}
