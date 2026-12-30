// Package mobile connects the shared desk to the Android host's ODK Link plugin.
package mobile

import (
	"context"
	"encoding/json"
	"errors"
	"time"
)

type Call func(ctx context.Context, method string, args, reply any) error

type snapshot struct {
	Revision          uint64
	Home, Development bool
	Frame             map[string]any
}

// A session lives on the MyGo UI thread. A status request and a pushed update
// can arrive in either order, including across an Activity restart.
type session struct {
	call    Call
	post    func(func())
	publish func(snapshot)
	latest  snapshot
}

func newSession(call Call, post func(func()), publish func(snapshot)) *session {
	return &session{call: call, post: post, publish: publish}
}

// Both a status reply and a push publish the entire snapshot here.
// Otherwise an intervening push can make the desk discard the newer
// status reply after this session has already advanced its revision.
func (s *session) apply(next snapshot) {
	if next.Revision <= s.latest.Revision || next.Frame == nil {
		return
	}
	s.latest = next
	s.publish(next)
}

func (s *session) push(data []byte) {
	var next snapshot
	if json.Unmarshal(data, &next) == nil {
		s.apply(next)
	}
}

// A native call can wait for the control challenge and receipt. Keep all
// waits off the UI thread and report the result through the owning view.
func (s *session) request(method string, args, reply any, done func(error)) {
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
		defer cancel()
		err := s.call(ctx, method, args, reply)
		s.post(func() { done(err) })
	}()
}

func (s *session) HomeSettings(failed func()) {
	if !s.latest.Home {
		return
	}
	s.request("homeSettings", nil, nil, func(err error) {
		if err != nil {
			failed()
		}
	})
}

func (s *session) Send(method string, args []any, done func(any, error)) {
	switch method {
	case "odk-personal-agent-status", "odk-personal-agent-connect":
		if len(args) != 0 {
			break
		}
		operation := "status"
		if method == "odk-personal-agent-connect" {
			if s.latest.Frame["needsLocalNetwork"] != true || s.latest.Frame["state"] != "unavailable" {
				break
			}
			operation = "requestNetwork"
		}
		var next snapshot
		s.request(operation, nil, &next, func(err error) {
			if err == nil {
				s.apply(next)
			}
			if s.latest.Frame == nil && err == nil {
				err = errors.New("missing mobile status")
			}
			done(s.latest.Frame, err)
		})
		return
	case "odk-personal-agent-text":
		if len(args) < 1 || len(args) > 2 {
			break
		}
		text, ok := args[0].(string)
		if !ok {
			break
		}
		payload := map[string]any{"text": text}
		if len(args) == 2 {
			ref, ok := args[1].(map[string]any)
			if !ok || ref == nil {
				break
			}
			payload["replyTo"] = ref
		}
		var result map[string]any
		s.request("sendText", payload, &result, func(err error) { done(result, err) })
		return
	}
	done(nil, errors.ErrUnsupported)
}
