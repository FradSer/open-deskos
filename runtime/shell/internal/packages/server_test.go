package packages

import (
	"context"
	"net/http"
	"net/http/httptest"
	"runtime"
	"strings"
	"testing"
)

func request(h http.HandlerFunc, method, path, body string) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	h(w, httptest.NewRequest(method, origin+path, strings.NewReader(body)))
	return w
}

func TestLocalResourcePolicy(t *testing.T) {
	for platform, source := range map[string]string{
		"windows": "http://app.odk-user-app.localhost",
		"darwin":  "odk-user-app:",
		"linux":   "odk-user-app:",
	} {
		policy := framePolicy(platform)
		if !strings.Contains(policy, "font-src data: "+source+";") || !strings.Contains(policy, "connect-src "+source+";") {
			t.Errorf("%s must use the local package host for fonts and messages: %q", platform, policy)
		}
	}
}

func TestDocumentResponse(t *testing.T) {
	const id = "sampleDocumentKey/"
	f := frame{token: strings.TrimSuffix(id, "/"), content: []byte("document")}
	w := request(f.serve, "GET", id, "")
	if w.Code != 200 || w.Body.String() != "document" || w.Header().Get("Content-Security-Policy") != framePolicy(runtime.GOOS) || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("document response: %v", w)
	}
	for _, path := range []string{"", "another/", id + "message", "font/unknown"} {
		if w := request(f.serve, "GET", path, ""); w.Code != 404 {
			t.Errorf("GET %q: got %d", path, w.Code)
		}
	}
	for face, contentType := range map[string]string{"noto-sans-sc": "font/ttf", "montserrat-bold": "font/ttf", "zpix": "font/woff2"} {
		w := request(f.serve, "GET", "font/"+face, "")
		if w.Code != 200 || w.Header().Get("Content-Type") != contentType || w.Body.Len() == 0 {
			t.Errorf("missing face %s", face)
		}
	}
	// Requests without an owning MyGo page cannot resolve a document.
	if w := request((&Server{}).ServeHTTP, "GET", id, ""); w.Code != 404 {
		t.Errorf("unattached document: %d", w.Code)
	}
}

func TestDocumentMessages(t *testing.T) {
	const path = "sampleDocumentKey/message"
	const body = `{"token":"sampleDocumentKey","type":"odk-user-app-ready"}`
	calls := 0
	f := frame{token: "sampleDocumentKey", slots: make(chan struct{}, 1), handle: func(_ context.Context, m Object) any {
		calls++
		return m["type"]
	}}
	for _, tt := range []struct{ name, data string }{
		{"wrong key", `{"token":"other"}`},
		{"unfinished", body[:len(body)-1]},
		{"combined", body + body},
		{"trailing", body + "!"},
		{"over limit", body + strings.Repeat(" ", maxMessage+1-len(body))},
	} {
		if w := request(f.serve, "POST", path, tt.data); w.Code != 400 {
			t.Errorf("%s: got %d", tt.name, w.Code)
		}
	}
	f.slots <- struct{}{}
	if w := request(f.serve, "POST", path, body); w.Code != 429 {
		t.Errorf("busy: %d", w.Code)
	}
	<-f.slots
	if calls != 0 {
		t.Errorf("forwarded %d invalid messages", calls)
	}
	w := request(f.serve, "POST", path, body+strings.Repeat(" ", maxMessage-len(body)))
	if w.Code != 200 || calls != 1 || w.Body.String() != "\"odk-user-app-ready\"\n" || len(f.slots) != 0 {
		t.Errorf("after release: %d calls, result %v", calls, w)
	}
}
