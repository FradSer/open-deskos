package agentui_test

import (
	"fmt"
	"strings"
	"testing"

	"github.com/FradSer/open-deskos/runtime/shell/assets"
	"github.com/FradSer/open-deskos/runtime/shell/internal/agentui"
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

func TestNativeLateVoiceCallback(t *testing.T) {
	d := makeDesk(t, 480, 480, ready(nil))
	d.agent.Mic()
	late := d.request("toggle", 0)
	d.status(rec{"state": "recording", "cancelInput": true})
	d.agent.Back()
	d.status(nil)
	d.agent.Mic()
	latest := d.request("toggle", 1)
	late.done(nil, fmt.Errorf("timeout"))
	d.agent.Mic()
	d.Frame()
	d.absent("Microphone unavailable")
	if len(d.sent("toggle")) != 2 {
		t.Fatal("a late voice result caused a duplicate start")
	}
	latest.done(rec{"accepted": true}, nil)
	d.status(rec{"state": "recording"})
	d.expect("Listening")
}

func TestNativeMissingReplyAuthority(t *testing.T) {
	frame := ready(rec{"remote": rec{"messages": []rec{taskUpdate("source")}, "state": "live"}})
	delete(frame, "replyInput")
	d := makeDesk(t, 480, 480, frame)
	if !d.access("Reply to Build release").Disabled {
		t.Fatal("older host did not grant reply input")
	}
	d.submit("Ordinary message")
	d.request("text", 0, "Ordinary message")
}

func TestNativeCompactReplyAndSlashCommands(t *testing.T) {
	d := makeDesk(t, 320, 340, ready(nil))
	const name = "An unusually long Agent name, including 中文 characters"
	d.agent.Name(name)
	source := taskUpdate("original")
	task := strings.Repeat("Long title ", 7)
	source["sources"].([]rec)[0]["sessionName"] = task
	d.status(rec{"remote": rec{"messages": []rec{source}, "state": "live"}})
	reply := d.box("Reply to " + task)
	if reply.X < 0 || reply.X+reply.W > 320 || reply.H < 44 || reply.W < 44 {
		t.Fatalf("reply %+v", reply)
	}
	d.click("Reply to " + task)
	d.Type("/")
	check := func(labels ...string) {
		t.Helper()
		for _, scale := range []float32{1, 2, 28 / ui.LightTheme().FontSize} {
			d.SetPreferences(ui.Preferences{TextScale: scale})
			d.Frame()
			for _, label := range labels {
				box := d.box(label)
				if box.X < 0 || box.X+box.W > 321 || box.Y < 0 || box.Y+box.H > 341 || box.H < 44 {
					t.Errorf("%s clipped at scale %.1f: %+v", label, scale, box)
				}
			}
		}
	}
	check("/login", "/model", "/thinking", "Cancel reply", "Send message", "Message "+name)
	d.status(rec{"state": "unavailable"})
	d.expect("Check status")
	check("Cancel reply", "Send message", "Check status", "Message "+name)
}

func TestNativeEarlierBatchesRetainPosition(t *testing.T) {
	d := makeDesk(t, 620, 500, ready(nil))
	sendBatch := func(start int) {
		var turns []rec
		for i := start; i < start+8; i++ {
			turns = append(turns, rec{"id": fmt.Sprintf("%08d-abcd-4000-b000-000000000001", i), "state": "idle", "at": i,
				"message": fmt.Sprintf("Answer number %02d", i), "transcript": fmt.Sprintf("Request number %02d", i)})
		}
		d.status(rec{"conversation": rec{"turns": turns}})
		d.Frame()
	}
	sendBatch(1)
	sendBatch(9)
	sendBatch(17)
	d.expect("Load earlier messages", "Request number 13", "Answer number 24")
	d.absent("Request number 12", "Request number 01")
	d.click("Switch to keyboard input")
	d.input("Message Personal Agent", "My draft")
	d.focus("Conversation")
	d.Key(0, ui.KeyHome)
	d.Frame()
	d.Frame()
	if d.HasText("Load earlier messages") {
		top := d.box("Request number 13").Y
		d.click("Load earlier messages")
		d.Frame()
		d.Frame()
		if now := d.box("Request number 13").Y; now < top-1 || now > top+1 {
			t.Fatalf("previous visible message moved %.0f to %.0f", top, now)
		}
	}
	d.expect("Request number 01", "Jump to latest")
	before := d.box("Request number 13").Y
	sendBatch(25)
	d.expect("Request number 01", "My draft", "Answer number 32")
	if now := d.box("Request number 13").Y; now < before-1 || now > before+1 {
		t.Fatalf("new items moved reader from %.0f to %.0f", before, now)
	}
	d.click("Jump to latest")
	d.Frame()
	d.absent("Jump to latest")
	if len(d.sent("text")) > 0 {
		t.Fatal("loading history triggered a prompt")
	}
}

func TestNativeReleaseClearsSecrets(t *testing.T) {
	d := makeDesk(t, 640, 620, ready(nil))
	d.submit("/login")
	d.request("config", 0, rec{"action": "list"}).done(rec{"login": rec{"state": "prompt", "prompt": rec{"type": "secret", "message": "Private"}}}, nil)
	d.Frame()
	d.input("Pi sign-in · Private", "Sample not stored")
	d.mounted.Set(false)
	d.Frame()
	d.request("config", 1, rec{"action": "cancel"})
	d.mounted.Set(true)
	d.Frame()
	d.absent("Pi sign-in", "Private", "Sample not stored")
}

func TestNativeOpenUIRowsAndPrivateOptionIDs(t *testing.T) {
	frame := ready(rec{"ownerTurnId": one, "message": "Fallback", "replyPresentation": rec{"ui": rec{"type": "Suggestion", "children": []rec{
		{"type": "Row", "children": []rec{{"type": "Badge", "props": rec{"value": "Checked", "tone": "good"}}, {"type": "Badge", "props": rec{"value": "Queued", "tone": "warn"}}}},
		{"type": "OptionSet", "children": []rec{{"type": "Option", "props": rec{"label": "One option", "value": "internal-binding"}}, {"type": "Option", "props": rec{"value": "hidden-id"}}}},
	}}}})
	d := makeDesk(t, 960, 600, frame)
	d.expect("Checked", "Queued", "One option")
	d.absent("Fallback", "internal-binding", "hidden-id")
	left, right := d.box("Checked"), d.box("Queued")
	if left.Y != right.Y || left.X+left.W >= right.X {
		t.Fatalf("row did not arrange adjacent badges %+v, %+v", left, right)
	}
}

func TestNativeReadOnlyVoiceLink(t *testing.T) {
	for _, textOnly := range []bool{true, false} {
		d := makeDesk(t, 360, 640, rec{"state": "idle", "voiceInput": false, "message": "", "transcript": ""})
		if textOnly {
			d.agent.UseDisplayLink()
			d.Frame()
		}
		d.absent("Connection unavailable", "Start voice request", "Switch to keyboard input")
		d.input("Message Personal Agent", "Private mobile draft")
		d.agent.Status(rec{"state": "recording", "voiceInput": false, "message": "", "transcript": "", "cancelInput": true})
		d.Frame()
		d.expect("Message Personal Agent", "Private mobile draft")
		d.absent("Cancel recording", "Send voice request", "Start voice request")
		if !d.Focused("Message Personal Agent") || !d.access("Send message").Disabled {
			t.Fatal("a remote recording took over local input")
		}
		d.agent.Mic()
		if d.agent.Back() {
			t.Fatal("Back cancelled remote recording")
		}
		d.Key(0, ui.KeyEnter)
		if len(d.sent("toggle"))+len(d.sent("cancel"))+len(d.sent("text")) > 0 {
			t.Fatal("read-only link issued a command")
		}
		d.agent.Status(rec{"state": "idle", "voiceInput": false})
		d.Frame()
		d.click("Send message")
		d.request("text", 0, "Private mobile draft")
	}
}

func TestCompactNetworkAction(t *testing.T) {
	for _, mode := range []string{"icon", "text"} {
		t.Run(mode, func(t *testing.T) {
			d := makeDesk(t, 720, 180, ready(nil))
			d.agent.UseDisplayLink()
			connect, check := "Connect", "Check"
			if mode == "icon" {
				d.agent.Icon = func(name string) { ui.Text("icon-" + name) }
				connect, check = "icon-wifi", "icon-refresh"
			}
			offline := rec{"state": "unavailable"}
			d.status(offline)
			d.focus("Check status")
			verify := func(label, visible, hidden string) {
				t.Helper()
				if !d.Focused(label) || !d.HasExactText(visible) || d.HasExactText(hidden) {
					t.Fatalf("expected focused %s showing %s, got %q", label, visible, d.Texts())
				}
			}
			verify("Check status", check, connect)
			d.status(rec{"state": "unavailable", "needsLocalNetwork": true})
			verify("Connect", connect, check)
			if !d.HasExactText("Allow local network access. Check Settings if blocked.") {
				t.Fatal("compact header must reserve its line for the access instructions", d.Texts())
			}
			if len(d.sent("connect")) != 0 {
				t.Fatal("a status update requested access")
			}
			d.Key(0, ui.KeyEnter)
			d.request("connect", 0)
			d.status(offline)
			verify("Check status", check, connect)
			d.Key(0, ui.KeyEnter)
			d.request("status", 0)
			if len(d.sent("connect")) != 1 || len(d.sent("status")) != 1 {
				t.Fatal("expected exactly one permission request and one status check")
			}
		})
	}
}

func TestNativeOfflineStatusFitsPane(t *testing.T) {
	if err := assets.Load(); err != nil {
		t.Fatal(err)
	}
	normal, large := ui.LightTheme(), ui.LightTheme()
	normal.FontSize, large.FontSize = 21, 28
	for _, size := range []struct{ window, height, pane float32 }{{393, 851, 369}, {320, 480, 296}, {1280, 776, 338}} {
		d := &desk{t: t, agent: agentui.New(nil)}
		if size.window < 400 {
			d.agent.UseDisplayLink()
		}
		d.agent.Status(ready(rec{"voiceInput": false}))
		d.agent.Icon = func(name string) { ui.Icon(assets.Icon(name, false)).Style(s.Size(24)) }
		d.agent.Avatar = func(string) { ui.Box().Style(s.Size(48)).Label("Avatar") }
		var c *ui.Context
		d.Tester = ui.NewTester(func() {
			c = ui.Current()
			ui.Column().Style(s.Width(size.pane), s.Height(s.Fill)).Children(d.agent.View)
		}, size.window, size.height)
		t.Cleanup(d.Close)
		const field = "Message Personal Agent"
		d.input(field, "Draft")
		d.status(rec{"state": "unavailable", "voiceInput": false})
		d.SetPreferences(ui.Preferences{TextScale: 2})
		for _, theme := range []*ui.Theme{normal, large, pixelTheme().WithPreferences(c.Preferences()), nil} {
			c.SetTheme(theme)
			d.Frame()
			d.Frame()
			const notice = "Connection unavailable. Your draft is kept."
			d.expect(notice, "Check status")
			if size.height >= 700 {
				d.expect("Avatar")
			}
			var style s.Attr
			if c.Theme().Font == "Zpix" {
				style = s.FontSize(14)
			}
			texts := []string{notice}
			if size.height >= 700 || d.HasExactText("Connection unavailable") {
				texts = append(texts, "Connection unavailable")
			}
			for _, text := range texts {
				box := d.box(text)
				want := c.ShapeText(text, style, box.W).Height
				if box.H+0.5 < want {
					t.Errorf("%q clipped in %.0f pane with %q: %v, need %.1f high", text, size.pane, c.Theme().Font, box, want)
				}
			}
			if !d.Focused(field) || d.access(field).Value != "Draft" {
				t.Error("lost the draft or input focus")
			}
		}
		d.focus("Check status")
		d.SetPreferences(ui.Preferences{TextScale: 1})
		d.Frame()
		if !d.Focused("Check status") {
			t.Error("the recovery button lost keyboard focus after resizing")
		}
	}
}
