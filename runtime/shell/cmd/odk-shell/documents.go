//go:build !android && !ios

package main

import (
	"context"
	"crypto/rand"
	"fmt"
	"time"

	"github.com/FradSer/open-deskos/runtime/shell/internal/packages"
	"github.com/egoist/mygo"
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

var changeTheme = mygo.NewEvent[packages.Object]("desk-appearance")

// Never take the package, revision, destination or frame identity from a
// document. The service validates grants again immediately before use.
func requestFor(doc packages.Object, message packages.Object) (string, packages.Object) {
	r := packages.Object{"appId": doc["appId"], "revision": doc["revision"], "frameToken": doc["token"]}
	switch message["type"] {
	case "odk-user-app-data":
		r["data"] = message["data"]
		return "odk-user-apps-publish", r
	case "odk-user-app-data-read":
		r["readingId"] = message["readingId"]
		return "odk-user-apps-read-data", r
	case "odk-user-app-api-read":
		r["sourceId"] = message["sourceId"]
		if v, ok := message["invocation"]; ok {
			r["invocation"] = v
		}
		return "odk-user-apps-api", r
	case "odk-user-app-device":
		r["request"] = message["request"]
		return "odk-user-apps-device", r
	}
	return "", nil
}

func (h *host) mount(id, revision string, theme ui.Reader[string], back func()) {
	c, client := ui.Current(), h.client
	token := rand.Text()
	view := ui.NewSignal[*mygo.WebView](nil)
	state := ui.NewSignal("Loading…")
	ctx, cancel := context.WithCancel(context.Background())
	doc := packages.Object{"appId": id, "revision": revision, "token": token, "returnHome": back != nil, "displayOnly": back == nil}
	radius := func() string {
		v := c.Theme().Radius * 2
		switch theme.Get() {
		case "pixel":
			v = 0
		case "border-beam", "instrument", "liquid-glass":
			v = 26
		}
		return fmt.Sprintf("%.2fpx", v)
	}
	var timeout func()
	release := func() {
		if ctx.Err() != nil {
			return
		}
		cancel()
		if timeout != nil {
			timeout()
		}
		if web := view.Peek(); web != nil {
			h.packages.Detach(web.Page())
			web.Destroy()
		}
		if client != nil {
			go func() {
				timeout, stop := context.WithTimeout(context.Background(), 5*time.Second)
				defer stop()
				client.Call(timeout, "odk-user-apps-unmount", []any{packages.Object{"frameToken": token}})
			}()
		}
	}
	ui.OnCleanup(release)
	fail := func() {
		if ctx.Err() == nil {
			release()
			view.Set(nil)
			state.Set("Package unavailable")
		}
	}
	ready := func() {
		if ctx.Err() != nil {
			return
		}
		if timeout != nil {
			timeout()
			timeout = nil
		}
		state.Set("")
	}
	handle := func(request context.Context, m packages.Object) any {
		if ctx.Err() != nil {
			return nil
		}
		switch m["type"] {
		case "odk-user-app-error":
			c.Post(fail)
		case "odk-user-app-ready":
			c.Post(ready)
		case "odk-user-app-return-home":
			if back != nil {
				c.Post(func() {
					if ctx.Err() == nil {
						back()
					}
				})
			}
		default:
			method, args := requestFor(doc, m)
			if method == "" {
				return nil
			}
			limit, stop := context.WithTimeout(ctx, 15*time.Second)
			defer stop()
			off := context.AfterFunc(request, stop)
			defer off()
			result, err := client.Call(limit, method, []any{args})
			if err != nil || ctx.Err() != nil {
				return packages.Object{"ok": false, "error": "unavailable"}
			}
			return result
		}
		return packages.Object{"ok": true}
	}
	ui.DynamicOn(view.Get, func(web *mygo.WebView) {
		if web == nil {
			ui.Text(state).Role(ui.RoleStatus).Style(s.AlignSelf(s.Center), s.TextColor(s.Palette.TextMuted))
			return
		}
		documentSurface(web, back == nil)
		ui.Effect(func() {
			if state.Get() == "" {
				changeTheme.EmitPage(web.Page(), packages.Object{"theme": theme.Get(), "radius": radius()})
			}
		})
	})
	c.Post(func() {
		if ctx.Err() != nil {
			return
		}
		if client == nil || client != h.client {
			fail()
			return
		}
		timeout = c.After(8*time.Second, fail)
		request := packages.Object{"appId": id, "revision": revision, "frameToken": token, "theme": theme.Get(), "radius": radius()}
		h.send("odk-user-apps-mount", []any{request}, func(raw any, err error) {
			response, _ := raw.(packages.Object)
			html, _ := response["html"].(string)
			if ctx.Err() != nil {
				return
			}
			if err != nil || response["ok"] != true || html == "" {
				fail()
				return
			}
			opts, err := h.packages.Options()
			if err != nil {
				fail()
				return
			}
			web, err := h.window.NewWebView(mygo.WebViewOptions{URL: "about:blank", Page: opts, Transparent: true, ScrollToContainer: true})
			if err != nil {
				fail()
				return
			}
			view.Set(web)
			doc["html"], doc["theme"], doc["radius"] = html, theme.Get(), radius()
			if err = h.packages.Attach(web.Page(), doc, handle); err != nil {
				fail()
			}
		})
	})
}

func documentSurface(web ui.NativeWebView, widget bool) {
	surface := ui.WebView(web).Style(s.Grow(1), s.Width(s.Fill), s.MinHeight(0))
	if widget {
		// Cover the native hit region so page swipes and scrolling stay
		// in the desk, including while the document is still loading.
		surface.TabStop(false).Children(func() {
			ui.Box().Style(s.Width(s.Fill), s.Height(s.Fill)).OnPress(func(bool) {})
		})
	}
}
