// Package packages displays installed single-file documents in an untrusted
// system WebView. Only an owning Page can read its document or post to it.
package packages

import (
	"bytes"
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"runtime"
	"strings"
	"sync"

	"github.com/FradSer/open-deskos/runtime/shell/assets"
	"github.com/egoist/mygo"
	"github.com/egoist/mygo/protocol"
)

//go:embed frame.html
var wrapper []byte

const origin = "odk-user-app://app/"
const maxMessage = 128 << 10

// WebKitGTK does not match 'self' against an application scheme.
// WebView2 exposes the same handler at a mapped HTTP origin.
func framePolicy(platform string) string {
	local := "odk-user-app:"
	if platform == "windows" {
		local = "http://app.odk-user-app.localhost"
	}
	return "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; font-src data: " + local + "; img-src data:; connect-src " + local + "; frame-src about:; object-src 'none'; form-action 'none'; base-uri 'none'"
}

type Object = map[string]any
type Handler func(context.Context, Object) any

type frame struct {
	token   string
	content []byte
	handle  Handler
	slots   chan struct{}
}
type Server struct {
	mu     sync.RWMutex
	frames map[*mygo.Page]*frame
	rules  *mygo.ContentRules
}

func Register() (*Server, error) {
	s := &Server{frames: make(map[*mygo.Page]*frame)}
	if err := protocol.SetBodyLimits(protocol.BodyLimits{MaxRequestBodyBytes: maxMessage, MaxInFlightRequestBodyBytes: 16 * maxMessage}); err != nil {
		return nil, err
	}
	return s, protocol.Handle("odk-user-app", s)
}

// Options runs on the application thread, and only when a document needs it.
func (s *Server) Options() (mygo.PageOptions, error) {
	if s.rules == nil {
		block, err := mygo.CompileContentRules("odk.sandbox", `[
			{"trigger":{"url-filter":"^https?:"},"action":{"type":"block"}},
			{"trigger":{"url-filter":"^wss?:"},"action":{"type":"block"}},
			{"trigger":{"url-filter":"^file:"},"action":{"type":"block"}},
			{"trigger":{"url-filter":"^ftp:"},"action":{"type":"block"}}
		]`)
		if err != nil {
			return mygo.PageOptions{}, err
		}
		s.rules = block
	}
	return mygo.PageOptions{Untrusted: true, Session: mygo.NewEphemeralSession(), DevTools: mygo.DevToolsDisabled, ContentRules: []*mygo.ContentRules{s.rules}}, nil
}

func (s *Server) Attach(page *mygo.Page, doc Object, handle Handler) error {
	token, _ := doc["token"].(string)
	if page == nil || len(token) < 16 || strings.ContainsAny(token, "/\\.:?#%") {
		return errors.New("invalid document identity")
	}
	data, err := json.Marshal(doc)
	if err != nil {
		return err
	}
	f := &frame{token: token, content: bytes.Replace(wrapper, []byte("/*__CONFIG__*/"), data, 1), handle: handle, slots: make(chan struct{}, 24)}
	s.mu.Lock()
	s.frames[page] = f
	s.mu.Unlock()
	address := origin + token + "/"
	page.OnWillNavigate(func(e *mygo.NavigateEvent) {
		if e.URL != address {
			e.PreventDefault()
		}
	})
	return page.LoadURL(address)
}
func (s *Server) Detach(page *mygo.Page) {
	s.mu.Lock()
	delete(s.frames, page)
	s.mu.Unlock()
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	page := mygo.CallerPage(r.Context())
	s.mu.RLock()
	f := s.frames[page]
	s.mu.RUnlock()
	if f == nil || r.URL.Host != "app" || r.URL.User != nil || r.URL.RawQuery != "" {
		http.NotFound(w, r)
		return
	}
	f.serve(w, r)
}
func (f *frame) serve(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	path := "/" + f.token + "/"
	switch {
	case r.Method == "GET" && r.URL.Path == path:
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Content-Security-Policy", framePolicy(runtime.GOOS))
		w.Write(f.content)
	case r.Method == "GET" && strings.HasPrefix(r.URL.Path, "/font/"):
		font(w, r)
	case r.Method == "POST" && r.URL.Path == path+"message":
		select {
		case f.slots <- struct{}{}:
			defer func() { <-f.slots }()
		default:
			http.Error(w, "busy", 429)
			return
		}
		var m Object
		data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxMessage))
		if err != nil || json.Unmarshal(data, &m) != nil || m["token"] != f.token {
			http.Error(w, "invalid frame message", 400)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(f.handle(r.Context(), m))
	default:
		http.NotFound(w, r)
	}
}
func font(w http.ResponseWriter, r *http.Request) {
	filename := map[string]string{"zpix": "zpix.woff2", "montserrat-bold": "Montserrat-Bold.ttf", "noto-sans-sc": "NotoSansSC-Regular.ttf"}[strings.TrimPrefix(r.URL.Path, "/font/")]
	if filename == "" {
		http.NotFound(w, r)
		return
	}
	b, err := assets.Files.ReadFile("fonts/" + filename)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	kind := "font/ttf"
	if strings.HasSuffix(filename, "woff2") {
		kind = "font/woff2"
	}
	w.Header().Set("Content-Type", kind)
	w.Header().Set("Access-Control-Allow-Origin", "*")
	w.Header().Set("Cross-Origin-Resource-Policy", "cross-origin")
	w.Write(b)
}
