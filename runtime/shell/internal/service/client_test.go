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

func TestMountAndReleaseDoNotWaitForEachOther(t *testing.T) {
	server, conn := net.Pipe()
	defer server.Close()
	client := connect(conn, conn, nil)
	defer client.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	deadline, _ := ctx.Deadline()
	server.SetDeadline(deadline)
	const mount, release = "odk-user-apps-mount", "odk-user-apps-unmount"
	results := make(chan string, 2)
	for _, method := range []string{mount, release} {
		client.Send(ctx, method, []any{map[string]any{"frameToken": "frame"}}, func(value any, err error) {
			if err != nil || value != method {
				results <- fmt.Sprintf("unexpected reply to %s: %v (%v)", method, value, err)
				return
			}
			results <- method
		})
	}
	reader := json.NewDecoder(server)
	var first, second request
	if err := reader.Decode(&first); err != nil {
		t.Fatal(err)
	}
	if err := reader.Decode(&second); err != nil {
		t.Fatal(err)
	}
	if first.Method != mount || second.Method != release {
		t.Fatalf("got %q then %q", first.Method, second.Method)
	}
	for _, r := range []request{second, first} {
		if err := json.NewEncoder(server).Encode(frame{ID: r.ID, Result: r.Method}); err != nil {
			t.Fatal(err)
		}
		select {
		case v := <-results:
			if v != r.Method {
				t.Fatalf("got %s before %s", v, r.Method)
			}
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		}
	}
}

func TestQueuedCancellationAndBackpressure(t *testing.T) {
	server, conn := net.Pipe()
	defer server.Close()
	client := connect(conn, conn, nil)
	defer client.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	deadline, _ := ctx.Deadline()
	server.SetDeadline(deadline)
	waiting, drop := context.WithCancel(ctx)
	defer drop()
	finished := make(chan error, maxPending+1)
	collect := func(_ any, err error) { finished <- err }
	client.Send(ctx, "first", nil, collect)
	for range maxPending - 2 {
		client.Send(waiting, "cancelled", nil, collect)
	}
	client.Send(ctx, "last", nil, collect)
	client.Send(ctx, "excess", nil, collect)
	if err := <-finished; !errors.Is(err, ErrBusy) {
		t.Fatalf("backpressure: %v", err)
	}
	drop()
	for range maxPending - 2 {
		if err := <-finished; !errors.Is(err, context.Canceled) {
			t.Fatalf("queued cancellation: %v", err)
		}
	}
	reader := json.NewDecoder(server)
	for _, method := range []string{"first", "last"} {
		var msg request
		if err := reader.Decode(&msg); err != nil || msg.Method != method {
			t.Fatalf("expected %q, got %q (%v)", method, msg.Method, err)
		}
		if err := json.NewEncoder(server).Encode(frame{ID: msg.ID}); err != nil {
			t.Fatal(err)
		}
		if err := <-finished; err != nil {
			t.Fatal(err)
		}
	}
}

func TestBlockedWriteTimesOut(t *testing.T) {
	server, conn := net.Pipe()
	defer server.Close()
	client := connect(conn, conn, nil)
	defer client.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 500*time.Millisecond)
	defer cancel()
	// Consume a single byte so that the writer cannot finish a full frame.
	server.SetReadDeadline(time.Now().Add(3 * time.Second))
	finished := make(chan error, 1)
	client.Send(ctx, "blocked", nil, func(_ any, err error) { finished <- err })
	if _, err := server.Read(make([]byte, 1)); err != nil {
		t.Fatal(err)
	}
	if err := <-finished; !errors.Is(err, context.DeadlineExceeded) {
		t.Fatal(err)
	}
	select {
	case <-client.Done():
	case <-time.After(3 * time.Second):
		t.Fatal("blocked write left the service connected")
	}
}
