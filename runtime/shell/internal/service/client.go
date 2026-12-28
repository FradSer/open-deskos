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
	"time"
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

type pending struct {
	ctx   context.Context
	id    uint64
	body  []byte
	reply chan frame
}

type deadlineWriter interface {
	SetWriteDeadline(time.Time) error
}

type Client struct {
	in          io.WriteCloser
	done        chan struct{}
	stop        sync.Once
	queue       chan *pending
	queuedBytes int
	writing     uint64
	mu          sync.Mutex
	next        uint64
	calls       map[uint64]chan frame
	wait        func()
}

func connect(out io.Reader, in io.WriteCloser, onEvent EventHandler) *Client {
	c := &Client{
		in: in, done: make(chan struct{}),
		queue: make(chan *pending, maxPending),
		calls: make(map[uint64]chan frame),
	}
	go c.read(out, onEvent)
	go c.write()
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

// Send reserves the request's place in the queue before returning. Only
// replies run independently, so a slow handler cannot hold up later requests.
func (c *Client) Send(ctx context.Context, method string, args []any, done func(any, error)) {
	p, err := c.enqueue(ctx, method, args)
	if err != nil {
		done(nil, err)
		return
	}
	go func() { done(c.await(p)) }()
}

// Call never retries. A cancelled request can already have changed service state.
func (c *Client) Call(ctx context.Context, method string, args []any) (any, error) {
	p, err := c.enqueue(ctx, method, args)
	if err != nil {
		return nil, err
	}
	return c.await(p)
}

func (c *Client) enqueue(ctx context.Context, method string, args []any) (*pending, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	select {
	case <-c.done:
		return nil, ErrOffline
	default:
	}
	if len(c.calls) >= maxPending || len(c.queue) >= maxPending {
		return nil, ErrBusy
	}
	if args == nil {
		args = []any{}
	}
	c.next++
	body, err := json.Marshal(request{ID: c.next, Method: method, Args: args})
	if err != nil || len(body) >= maxFrame {
		return nil, errors.New("invalid request")
	}
	// Bound retained bytes as well as request count, like the service bridge.
	if c.queuedBytes+len(body)+1 > 2*maxFrame {
		return nil, ErrBusy
	}
	p := &pending{ctx: ctx, id: c.next, body: append(body, 10), reply: make(chan frame, 1)}
	c.queuedBytes += len(p.body)
	c.calls[p.id] = p.reply
	c.queue <- p
	return p, nil
}

func (c *Client) write() {
	for {
		var p *pending
		select {
		case <-c.done:
			return
		case p = <-c.queue:
		}
		c.mu.Lock()
		c.queuedBytes -= len(p.body)
		if p.ctx.Err() != nil {
			c.mu.Unlock()
			continue
		}
		c.writing = p.id
		c.mu.Unlock()
		_, err := c.in.Write(p.body)
		p.body = nil
		c.mu.Lock()
		c.writing = 0
		if p.ctx.Err() != nil {
			if pipe, ok := c.in.(deadlineWriter); ok {
				pipe.SetWriteDeadline(time.Time{})
			}
		}
		c.mu.Unlock()
		if err != nil {
			c.disconnect()
			return
		}
	}
}

func (c *Client) await(p *pending) (any, error) {
	select {
	case f := <-p.reply:
		return result(f)
	case <-p.ctx.Done():
		c.mu.Lock()
		abort := false
		if c.writing == p.id && c.calls[p.id] != nil {
			// Interrupt a stalled pipe. If the peer already read the whole
			// frame, Write can still succeed and the connection stays usable.
			pipe, ok := c.in.(deadlineWriter)
			abort = !ok || pipe.SetWriteDeadline(time.Now()) != nil
		}
		delete(c.calls, p.id)
		c.mu.Unlock()
		if abort {
			c.disconnect()
		}
		return nil, p.ctx.Err()
	case <-c.done:
		c.mu.Lock()
		delete(c.calls, p.id)
		c.mu.Unlock()
		select {
		case f := <-p.reply:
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
