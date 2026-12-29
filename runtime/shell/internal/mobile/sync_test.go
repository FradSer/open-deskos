package mobile

import (
	"context"
	"encoding/json"
	"slices"
	"testing"
	"time"

	"github.com/FradSer/open-deskos/runtime/shell/assets"
	"github.com/egoist/mygo/ui"
)

func TestNewerStatusCompletesPushedTurn(t *testing.T) {
	if err := assets.Load(); err != nil {
		t.Fatal(err)
	}
	const (
		offline  = `{"revision":1,"frame":{"state":"unavailable"}}`
		working  = `{"revision":2,"frame":{"state":"thinking","textInput":false,"ownerTurnId":"10000000-abcd-4000-b000-000000000001","transcript":"Hi","message":"Partial response"}}`
		complete = `{"revision":3,"home":true,"frame":{"state":"idle","textInput":true,"ownerTurnId":"10000000-abcd-4000-b000-000000000001","transcript":"Hi","message":"Final response","briefing":{"state":"live","items":[{"text":"New briefing"}]}}}`
	)
	for _, mode := range []string{"startup", "check status"} {
		t.Run(mode, func(t *testing.T) {
			jobs := make(chan func(), 1)
			reply := complete
			if mode == "check status" {
				reply = offline
			}
			d, push := NewDesk(t.TempDir(), func(_ context.Context, method string, _ any, result any) error {
				if method != "status" {
					t.Errorf("unexpected request %q", method)
				}
				return json.Unmarshal([]byte(reply), result)
			}, func(run func()) { jobs <- run })
			tt := ui.NewTester(d.View, 360, 640)
			defer tt.Close()
			tt.SetWindowActive(true)
			d.Event("ready", nil)
			if mode == "check status" {
				settle(t, jobs)
				tt.Frame()
				reply = complete
				if err := tt.Click("Check status"); err != nil {
					t.Fatal(err)
				}
			}
			push([]byte(working))
			tt.Frame()
			if !tt.HasText("Partial response") {
				t.Fatal("missing running turn")
			}
			settle(t, jobs)
			tt.Frame()
			if !tt.HasText("Final response") {
				t.Fatalf("status did not finish the pending turn: %q", tt.Texts())
			}
			push([]byte(complete))
			push([]byte(working))
			tt.Advance(150 * time.Millisecond)
			if !tt.HasText("Final response") || tt.HasText("Partial response") || !tt.HasText("Home settings") {
				t.Fatalf("newer status was lost: %q", tt.Texts())
			}
			if err := tt.Focus("Message Personal Agent"); err != nil {
				t.Fatal(err)
			}
			tt.Type("下一条")
			if send, ok := tt.AccessNamed("Send message"); !ok || send.Disabled {
				t.Fatal("next draft is still blocked")
			}
			if err := tt.Click("Show desk"); err != nil {
				t.Fatal(err)
			}
			tt.Frame()
			if !tt.HasText("New briefing") {
				t.Fatalf("stale Overview: %q", tt.Texts())
			}
		})
	}
}

func TestLocalNetworkRequiresAnExplicitConnection(t *testing.T) {
	if err := assets.Load(); err != nil {
		t.Fatal(err)
	}
	const (
		denied = `{"revision":1,"home":true,"frame":{"state":"unavailable","needsLocalNetwork":true}}`
		online = `{"revision":2,"frame":{"state":"idle","textInput":true}}`
		lost   = `{"revision":3,"frame":{"state":"unavailable"}}`
	)
	jobs := make(chan func(), 1)
	var requests []string
	d, push := NewDesk(t.TempDir(), func(_ context.Context, method string, args, result any) error {
		requests = append(requests, method)
		if args != nil {
			t.Errorf("unexpected request payload for %s", method)
		}
		return json.Unmarshal([]byte(denied), result)
	}, func(run func()) { jobs <- run })
	tt := ui.NewTester(d.View, 360, 640)
	defer tt.Close()
	tt.SetWindowActive(true)
	d.Event("ready", nil)
	settle(t, jobs)
	tt.Frame()
	if !tt.HasText("Home settings") {
		t.Fatal("lost Home settings while offline")
	}
	if err := tt.Focus("Message Personal Agent"); err != nil {
		t.Fatal(err)
	}
	tt.Type("草稿")
	tt.Frame()
	if err := tt.Click("Connect"); err != nil {
		t.Fatal(err)
	}
	settle(t, jobs)
	tt.Frame()
	if send, ok := tt.AccessNamed("Send message"); !ok || !send.Disabled {
		t.Fatal("can transmit before permission is granted")
	}
	push([]byte(online))
	tt.Frame()
	if field, ok := tt.AccessNamed("Message Personal Agent"); !ok || field.Value != "草稿" {
		t.Fatal("draft changed across connection")
	}
	if send, ok := tt.AccessNamed("Send message"); !ok || send.Disabled {
		t.Fatal("draft is no longer available after connection")
	}
	push([]byte(lost))
	tt.Frame()
	if err := tt.Click("Check status"); err != nil {
		t.Fatal(err)
	}
	settle(t, jobs)
	if !slices.Equal(requests, []string{"status", "requestNetwork", "status"}) {
		t.Fatalf("unexpected host calls: %q", requests)
	}
}
