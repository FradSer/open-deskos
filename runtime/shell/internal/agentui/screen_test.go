package agentui_test

import (
	"testing"

	"github.com/FradSer/open-deskos/runtime/shell/internal/agentui"
	"github.com/egoist/mygo/ui"
)

func TestOfflineKeepsDraft(t *testing.T) {
	var sent []string
	idle := map[string]any{"state": "idle", "judgment": map[string]any{"provider": "model", "status": "ready"}}
	screen := agentui.New(func(method string, args []any, done func(any, error)) {
		switch method {
		case "odk-personal-agent-consumer-ready":
			done(map[string]any{"accepted": true}, nil)
		case "odk-personal-agent-status":
			done(idle, nil)
		case "odk-personal-agent-text":
			sent = append(sent, args[0].(string))
			done(map[string]any{"accepted": true}, nil)
		default:
			t.Fatalf("unexpected request %q", method)
		}
	})
	screen.Status(idle)
	tt := ui.NewTester(screen.View, 480, 480)
	defer tt.Close()
	if err := tt.Click("Switch to keyboard input"); err != nil {
		t.Fatal(err)
	}
	if err := tt.Focus("Message Personal Agent"); err != nil {
		t.Fatal(err)
	}
	tt.Type("保存草稿")
	screen.Status(map[string]any{"state": "unavailable"})
	tt.Key(0, ui.KeyEnter)
	if !tt.HasText("Connection unavailable") || !tt.HasText("保存草稿") || len(sent) != 0 {
		t.Fatalf("offline state %q, sent %q", tt.Texts(), sent)
	}
	screen.Status(idle)
	if err := tt.Click("Send message"); err != nil {
		t.Fatal(err)
	}
	if len(sent) != 1 || sent[0] != "保存草稿" {
		t.Fatalf("recovered state %q, sent %q", tt.Texts(), sent)
	}
}
