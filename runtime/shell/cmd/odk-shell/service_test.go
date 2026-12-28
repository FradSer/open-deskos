//go:build !android && !ios

package main

import (
	"context"
	"testing"
	"time"

	"github.com/FradSer/open-deskos/runtime/shell/internal/service"
	"github.com/egoist/mygo/ui"
)

func TestDesktopRequestsKeepSubmissionOrder(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 12*time.Second)
	defer cancel()
	ready := make(chan struct{})
	client, err := service.Start("../..", true, func(event string, _ []any) {
		if event == "ready" {
			close(ready)
		}
	})
	if err != nil {
		t.Fatal(err)
	}
	h := &host{client: client}
	tt := ui.NewTester(func() { h.ui = ui.Current() }, 500, 450)
	defer tt.Close()
	defer client.Close()
	select {
	case <-ready:
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	case <-client.Done():
		t.Fatal("service stopped before ready")
	}
	// Both changes are synchronous in the App manager. A later read must
	// see the final state even before the UI processes either callback.
	for range 8 {
		h.send("odk-app-manager-intent", []any{map[string]any{"type": "open-app", "appId": "weather"}}, func(any, error) {})
		h.send("odk-app-manager-intent", []any{map[string]any{"type": "action", "action": "stop", "appId": "weather"}}, func(any, error) {})
		current, err := client.Call(ctx, "odk-app-manager-state", []any{"weather"})
		app, _ := current.(map[string]any)
		if err != nil || app["state"] != "stopped" {
			t.Fatalf("open, stop, read returned %v (%v)", app["state"], err)
		}
		tt.Frame()
	}
}
