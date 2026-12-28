package desk

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/FradSer/open-deskos/runtime/shell/assets"
)

// The preview runs with no service, using the ordinary status boundary.
func TestSuggestionCorpus(t *testing.T) {
	if err := assets.Load(); err != nil {
		t.Fatal(err)
	}
	type sample struct {
		Name   string
		Status record
	}
	frames := []sample{{"example", record{
		"state": "idle", "judgment": record{"status": "ready", "provider": "model"},
		"proposalCapabilities": record{"read": true, "respond": false, "acknowledge": false},
		"proposals": []any{record{
			"id": "b4f6fa08-924c-478c-8c93-e640037edafb", "status": "pending", "offered": true, "ruleId": "example",
			"advice": "Review the weekly report.", "nextStep": "Check the final reading",
			"ui": record{"type": "Suggestion"},
		}},
	}}}
	theme := "system"
	if input := os.Getenv("ODK_PREVIEW_CORPUS"); input != "" {
		if os.Getenv("ODK_PREVIEW_DIR") == "" {
			t.Fatal("missing preview directory")
		}
		file, err := os.Open(input)
		if err != nil {
			t.Fatal(err)
		}
		defer file.Close()
		frames = nil
		if err = json.NewDecoder(file).Decode(&frames); err != nil || len(frames) != 4 {
			t.Fatal("invalid corpus")
		}
		if id := os.Getenv("ODK_THEME"); id != "" {
			if !knownTheme(id) {
				t.Fatal("unknown preview theme")
			}
			theme = id
		}
	}
	safe := regexp.MustCompile("^[a-z][a-z0-9-]{0,63}$")
	for i, f := range frames {
		proposals := f.Status.rows("proposals")
		if !safe.MatchString(f.Name) || len(proposals) != 1 || proposals[0]["action"] != nil || f.Status.obj("proposalCapabilities").flag("respond") {
			t.Fatalf("invalid read-only frame %d", i+1)
		}
		d := New(Options{Theme: theme})
		d.agentOnly.Set(true)
		d.Event("odk-personal-agent-status", []any{f.Status})
		tt := mountTestDesk(t, d, 480, 930)
		tt.Advance(200 * time.Millisecond)
		p := proposals[0]
		all := strings.Join(tt.Texts(), " ")
		for _, key := range []string{"advice", "nextStep"} {
			text := p.text(key)
			if text == "" || !strings.Contains(all, text) {
				t.Fatalf("missing %s at position %d", key, i+1)
			}
		}
		if tt.HasText("What should I review first?") {
			t.Fatalf("sample messages in preview %d", i+1)
		}
		if tt.HasText("Connection unavailable") || tt.HasText("Execute") {
			t.Fatalf("unexpected suggestion state at position %d", i+1)
		}
		checkUI(t, tt)
		screenshot(t, tt, fmt.Sprintf("case-%d-%s", i+1, f.Name))
	}
}
func TestPrivatePreviewReplacesEarlierImage(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Windows uses the owner's profile ACL")
	}
	dir := t.TempDir()
	t.Setenv("ODK_PREVIEW_DIR", dir)
	path := filepath.Join(dir, "sample.png")
	if err := os.WriteFile(path, nil, 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(path, 0644); err != nil {
		t.Fatal(err)
	}
	_, tt := newDeskTest(t, 480, 680, "pixel", false)
	screenshot(t, tt, "sample")
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm()&0077 != 0 || info.Size() == 0 {
		t.Fatalf("invalid preview file %v", info)
	}
}
