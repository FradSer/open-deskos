package desk

import (
	"errors"
	"testing"
	"time"
)

func TestCatalogRestoresQueryAndHonorsService(t *testing.T) {
	d, tt := newDeskTest(t, 1280, 776, "system", true)
	d.selectPage("reading")
	tt.Frame()
	activate(t, tt, "Built-in views")
	if tt.HasText("WeRead") || !tt.HasText("Pomodoro") {
		t.Errorf("ignored catalog %q", tt.Texts())
	}
	if err := tt.Focus("Find a view"); err != nil {
		t.Fatal(err)
	}
	tt.Type("pomo")
	tt.Frame()
	activate(t, tt, "Open Pomodoro")
	d.Back()
	tt.Advance(150 * time.Millisecond)
	if d.app.Peek() != "app-manager" || !tt.HasText("pomo") {
		t.Fatalf("lost catalog context %q %q", d.app.Peek(), tt.Texts())
	}
	d.Back()
	tt.Advance(150 * time.Millisecond)
	if d.page.Peek() != "reading" || d.app.Peek() != "" {
		t.Error("source page not restored")
	}
	checkUI(t, tt)
}

func TestCatalogReload(t *testing.T) {
	d, tt := newDeskTest(t, 1280, 776, "pixel", true)
	var pending []func(any, error)
	d.Send = func(method string, _ []any, done func(any, error)) {
		if method == "odk-app-manager-list" {
			pending = append(pending, done)
			return
		}
		done(fixture(method), nil)
	}
	d.open("app-manager")
	tt.Frame()
	d.loadCatalog()
	pending[1](nil, errors.New("unavailable"))
	pending[0](fixture("odk-app-manager-list"), nil)
	tt.Frame()
	if tt.HasText("Pomodoro") || !tt.HasText("Reload") {
		t.Fatal("catalog failure was hidden")
	}
	activate(t, tt, "Reload")
	pending[2]([]any{}, nil)
	tt.Frame()
	if !tt.HasText("No built-in views") || tt.HasText("Pomodoro") {
		t.Fatalf("empty catalog %q", tt.Texts())
	}
	checkUI(t, tt)
}
