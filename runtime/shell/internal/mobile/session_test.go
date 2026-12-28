package mobile

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"testing"
	"time"
)

func settle(t *testing.T, posted <-chan func()) {
	t.Helper()
	select {
	case f := <-posted:
		f()
	case <-time.After(time.Second):
		t.Fatal("no UI reply")
	}
}

func TestStatusCannotReplaceNewerPush(t *testing.T) {
	ui := make(chan func(), 1)
	var home, dev bool
	s := newSession(func(ctx context.Context, method string, args, result any) error {
		if method != "status" || args != nil {
			t.Errorf("unexpected request %s %v", method, args)
		}
		return json.Unmarshal([]byte(`{"revision":1,"home":true,"development":true,"frame":{"state":"thinking"}}`), result)
	}, func(fn func()) { ui <- fn }, func(h, d bool) { home, dev = h, d })
	var status any
	s.Send("odk-personal-agent-status", nil, func(v any, err error) {
		if err != nil {
			t.Fatal(err)
		}
		status = v
	})
	if frame := s.Push([]byte(`{"revision":2,"home":true,"frame":{"state":"idle"}}`)); frame["state"] != "idle" {
		t.Fatal(frame)
	}
	settle(t, ui)
	if !home || dev || status.(map[string]any)["state"] != "idle" {
		t.Fatalf("stale state %v %v %v", home, dev, status)
	}
	for _, v := range []string{`{}`, `{"revision":3}`, `{"revision":2,"frame":{"state":"old"}}`, "bad"} {
		if s.Push([]byte(v)) != nil {
			t.Fatalf("accepted bad event %s", v)
		}
	}
	if frame := s.Push([]byte(`{"revision":3,"development":true,"frame":{"state":"recording"}}`)); home || !dev || frame["state"] != "recording" {
		t.Fatal("toolbar did not update")
	}
}

func TestOnlyOwnerTextAndStatusCanReachTheLink(t *testing.T) {
	ui := make(chan func(), 1)
	text := "原始文本\n  "
	ref := map[string]any{"messageId": "a", "sourceKey": "项目", "sourceRevision": "r"}
	s := newSession(func(ctx context.Context, method string, args, result any) error {
		if method != "sendText" || !reflect.DeepEqual(args, map[string]any{"text": text, "replyTo": ref}) {
			t.Errorf("unexpected call %s %#v", method, args)
		}
		return json.Unmarshal([]byte(`{"accepted":false,"delivery":"refused"}`), result)
	}, func(fn func()) { ui <- fn }, func(bool, bool) {})
	for _, cmd := range []struct {
		op   string
		args []any
	}{
		{"odk-personal-agent-toggle", nil}, {"odk-personal-agent-status", []any{true}},
		{"odk-personal-agent-text", nil}, {"odk-personal-agent-text", []any{false}}, {"odk-personal-agent-text", []any{text, "x"}},
		{"odk-personal-agent-text", []any{text, ref, "x"}}, {"homeSettings", nil}, {"odk-personal-agent-proposal", nil},
	} {
		var rejected bool
		s.Send(cmd.op, cmd.args, func(_ any, err error) { rejected = errors.Is(err, errors.ErrUnsupported) })
		if !rejected {
			t.Fatalf("did not reject %q %#v", cmd.op, cmd.args)
		}
	}
	var confirmed bool
	s.Send("odk-personal-agent-text", []any{text, ref}, func(v any, err error) {
		if err != nil || v.(map[string]any)["delivery"] != "refused" {
			t.Fatalf("%v %v", v, err)
		}
		confirmed = true
	})
	settle(t, ui)
	if !confirmed {
		t.Fatal("missing acknowledgement")
	}
}
