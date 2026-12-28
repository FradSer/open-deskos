package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestRepliesAndEvents(t *testing.T) {
	server, transport := net.Pipe()
	defer server.Close()
	events := make(chan string, 1)
	client := connect(transport, transport, func(name string, args []any) {
		events <- fmt.Sprint(name, args)
	})
	defer client.Close()
	go func() {
		reader := json.NewDecoder(server)
		var first, second request
		if reader.Decode(&first) != nil || reader.Decode(&second) != nil {
			return
		}
		enc := json.NewEncoder(server)
		enc.Encode(map[string]any{"id": second.ID, "result": second.Method})
		enc.Encode(map[string]any{"event": "status", "args": []string{"live"}})
		enc.Encode(map[string]any{"id": first.ID, "result": first.Method})
	}()
	ctx, stop := context.WithTimeout(t.Context(), time.Second)
	defer stop()
	var wg sync.WaitGroup
	defer wg.Wait()
	for _, method := range []string{"usage", "sessions"} {
		wg.Go(func() {
			got, err := client.Call(ctx, method, nil)
			if err != nil || got != method {
				t.Errorf("Call(%s)=%v %v", method, got, err)
			}
		})
	}
	select {
	case got := <-events:
		if got != "status[live]" {
			t.Error(got)
		}
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
}

func TestDisconnectAndInvalidFrames(t *testing.T) {
	for name, frame := range map[string]string{"closed": "", "type": "[]\n", "zero": "{}\n", "oversized": strings.Repeat("x", maxFrame+1)} {
		t.Run(name, func(t *testing.T) {
			server, conn := net.Pipe()
			defer server.Close()
			c := connect(conn, conn, nil)
			defer c.Close()
			go func() {
				defer server.Close()
				var request request
				if json.NewDecoder(server).Decode(&request) == nil {
					io.WriteString(server, frame)
				}
			}()
			ctx, stop := context.WithTimeout(t.Context(), 2*time.Second)
			defer stop()
			if _, err := c.Call(ctx, "status", nil); !errors.Is(err, ErrOffline) {
				t.Fatalf("must finish on disconnect, got %v", err)
			}
		})
	}
}

func TestCancelledRequestsCannotConsumeNewReplies(t *testing.T) {
	server, conn := net.Pipe()
	defer server.Close()
	c := connect(conn, conn, nil)
	defer c.Close()
	ctx, cancel := context.WithCancel(t.Context())
	go func() {
		reader := json.NewDecoder(server)
		var first, second request
		if reader.Decode(&first) != nil {
			return
		}
		cancel()
		if reader.Decode(&second) != nil {
			return
		}
		fmt.Fprintf(server, "{\"id\":%d,\"result\":1}\n{\"id\":%d,\"error\":\"unavailable\"}\n", first.ID, second.ID)
	}()
	if _, err := c.Call(ctx, "cancelled", nil); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	if _, err := c.Call(t.Context(), "second", nil); err == nil || err.Error() != "unavailable" {
		t.Fatal(err)
	}
}

func TestOfflineSmokeHandshake(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 12*time.Second)
	defer cancel()
	ready := make(chan struct{}, 1)
	c, err := Start("../..", true, func(event string, args []any) {
		if event == "ready" {
			ready <- struct{}{}
		}
	})
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	select {
	case <-ready:
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	case <-c.Done():
		t.Fatal("service stopped before ready")
	}
	value, err := c.Call(ctx, "odk-shell-config", nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := value.(map[string]any)["disabledPlugins"].([]any); !ok {
		t.Fatalf("unexpected config %v", value)
	}
	if _, err := c.Call(ctx, "not-a-method", nil); err == nil {
		t.Fatal("unknown method accepted")
	}
}
