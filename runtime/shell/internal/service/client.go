// Package service connects one native Shell to its child process.
// No RPC endpoint is available on the network or to a package document.
package service

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"sync"
)

const (
	maxFrame   = 8 << 20
	maxPending = 128
)

var (
	ErrOffline = errors.New("service disconnected")
	ErrBusy    = errors.New("service busy")
)

type request struct {
	ID     uint64 `json:"id"`
	Method string `json:"method"`
	Args   []any  `json:"args"`
}

type frame struct {
	ID     uint64 `json:"id"`
	Result any    `json:"result"`
	Error  string `json:"error"`
	Event  string `json:"event"`
	Args   []any  `json:"args"`
}

type EventHandler func(string, []any)

type Client struct {
	in    io.WriteCloser
	done  chan struct{}
	stop  sync.Once
	write chan struct{}
	mu    sync.Mutex
	next  uint64
	calls map[uint64]chan frame
	wait  func()
}

func connect(out io.Reader, in io.WriteCloser, onEvent EventHandler) *Client {
	c := &Client{in: in, done: make(chan struct{}), write: make(chan struct{}, 1), calls: make(map[uint64]chan frame)}
	go c.read(out, onEvent)
	return c
}

func (c *Client) Done() <-chan struct{} { return c.done }

func (c *Client) disconnect() {
	c.stop.Do(func() {
		close(c.done)
		c.in.Close()
	})
}

func (c *Client) Close() {
	c.disconnect()
	if c.wait != nil {
		c.wait()
	}
}

func (c *Client) read(out io.Reader, onEvent EventHandler) {
	defer c.disconnect()
	scanner := bufio.NewScanner(out)
	scanner.Buffer(make([]byte, 64<<10), maxFrame+1)
	for scanner.Scan() {
		var f frame
		if json.Unmarshal(scanner.Bytes(), &f) != nil || (f.ID == 0) == (f.Event == "") {
			return
		}
		if f.Event != "" {
			if onEvent != nil {
				onEvent(f.Event, f.Args)
			}
			continue
		}
		c.mu.Lock()
		reply := c.calls[f.ID]
		delete(c.calls, f.ID)
		c.mu.Unlock()
		// A caller can go away while the service finishes its request.
		if reply != nil {
			reply <- f
		}
	}
}

// Call never retries. A cancelled request can already have changed service state.
func (c *Client) Call(ctx context.Context, method string, args []any) (any, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	c.mu.Lock()
	if len(c.calls) >= maxPending {
		c.mu.Unlock()
		return nil, ErrBusy
	}
	c.next++
	id := c.next
	reply := make(chan frame, 1)
	c.calls[id] = reply
	c.mu.Unlock()
	defer func() { c.mu.Lock(); delete(c.calls, id); c.mu.Unlock() }()
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-c.done:
		return nil, ErrOffline
	case c.write <- struct{}{}:
	}
	if args == nil {
		args = []any{}
	}
	body, err := json.Marshal(request{ID: id, Method: method, Args: args})
	if err != nil || len(body) >= maxFrame {
		<-c.write
		return nil, errors.New("invalid request")
	}
	// A stalled pipe must not hold a caller past its deadline. Only one
	// writer can exist, and a partial frame invalidates the transport.
	written := make(chan error, 1)
	go func() {
		_, err := c.in.Write(append(body, 10))
		if err != nil {
			c.disconnect()
		}
		<-c.write
		written <- err
	}()
	select {
	case err := <-written:
		if err != nil {
			return nil, ErrOffline
		}
	case <-ctx.Done():
		c.disconnect()
		return nil, ctx.Err()
	case <-c.done:
	}
	select {
	case f := <-reply:
		return result(f)
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-c.done:
		select {
		case f := <-reply:
			return result(f)
		default:
			return nil, ErrOffline
		}
	}
}

func result(f frame) (any, error) {
	if f.Error != "" {
		return nil, errors.New(f.Error)
	}
	return f.Result, nil
}
