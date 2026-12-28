package agentui_test

import (
	"fmt"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/FradSer/open-deskos/runtime/shell/internal/agentui"
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

type rec = map[string]any

const (
	one   = "10000000-abcd-4000-b000-000000000001"
	two   = "20000000-abcd-4000-b000-000000000002"
	three = "30000000-abcd-4000-b000-000000000003"
)

func ready(fields rec) rec {
	frame := rec{"state": "idle", "judgment": rec{"provider": "model", "status": "ready"}, "textInput": true, "replyInput": true}
	for k, v := range fields {
		frame[k] = v
	}
	return frame
}

type call struct {
	method string
	args   []any
	done   func(any, error)
}

type desk struct {
	*ui.Tester
	t       *testing.T
	agent   *agentui.Screen
	calls   []call
	mounted *ui.Signal[bool]
}

func makeDesk(t *testing.T, w, h float32, frame rec) *desk {
	d := &desk{t: t}
	d.agent = agentui.New(func(m string, args []any, done func(any, error)) {
		d.calls = append(d.calls, call{strings.TrimPrefix(m, "odk-personal-agent-"), args, done})
	})
	d.agent.Status(frame)
	d.agent.Avatar = func(phase string) { ui.Box().Style(s.Size(48)).Label("Avatar " + phase) }
	d.mounted = ui.NewSignal(true)
	d.Tester = ui.NewTester(func() { ui.Show(d.mounted, d.agent.View) }, w, h)
	t.Cleanup(func() {
		d.Close()
		if u := slices.Concat(d.Untracked(), d.OwnedWrites(), d.StoreWrites(), d.StaticEffects()); len(u) > 0 {
			t.Errorf("reactive errors %v", u[:min(8, len(u))])
		}
	})
	return d
}

func (d *desk) status(frame rec) { d.agent.Status(ready(frame)); d.Frame() }
func (d *desk) click(label string) {
	d.t.Helper()
	if err := d.Click(label); err != nil {
		d.t.Fatalf("%s %q", err, d.Texts())
	}
}
func (d *desk) focus(label string) {
	d.t.Helper()
	if err := d.Focus(label); err != nil {
		d.t.Fatal(err)
	}
}
func (d *desk) input(label, text string) {
	d.t.Helper()
	d.focus(label)
	d.Type(text)
}
func (d *desk) submit(text string) {
	d.t.Helper()
	if d.HasText("Switch to keyboard input") {
		d.click("Switch to keyboard input")
	}
	d.input("Message Personal Agent", text)
	d.Key(0, ui.KeyEnter)
}
func (d *desk) sent(method string) []call {
	var out []call
	for _, c := range d.calls {
		if c.method == method {
			out = append(out, c)
		}
	}
	return out
}
func (d *desk) request(method string, index int, expected ...any) call {
	d.t.Helper()
	calls := d.sent(method)
	if len(calls) <= index {
		d.t.Fatalf("missing %s request %d, screen %q", method, index, d.Texts())
	}
	c := calls[index]
	if len(c.args) != len(expected) || len(expected) > 0 && !reflect.DeepEqual(c.args, expected) {
		d.t.Fatalf("%s[%d] args %#v, want %#v", method, index, c.args, expected)
	}
	return c
}
func (d *desk) expect(messages ...string) {
	d.t.Helper()
	for _, message := range messages {
		if !d.HasText(message) {
			d.t.Fatalf("missing %q in %q", message, d.Texts())
		}
	}
}
func (d *desk) absent(messages ...string) {
	d.t.Helper()
	for _, message := range messages {
		if d.HasText(message) {
			d.t.Fatalf("unexpected %q in %q", message, d.Texts())
		}
	}
}
func (d *desk) box(label string) ui.Rect {
	d.t.Helper()
	b, ok := d.Find(label)
	if !ok || b.Empty() {
		d.t.Fatalf("missing box %q %+v in %q", label, b, d.Texts())
	}
	return b
}
func (d *desk) access(label string) ui.AccessInfo {
	d.t.Helper()
	for _, e := range d.AccessAll() {
		if e.Name == label {
			return e
		}
	}
	d.t.Fatalf("missing accessible %q in %q", label, d.Texts())
	return ui.AccessInfo{}
}

func TestNativeComposerKeepsInputOwnership(t *testing.T) {
	d := makeDesk(t, 960, 640, ready(nil))
	d.click("Switch to keyboard input")
	d.focus("Message Personal Agent")
	d.Type("First")
	d.Key(ui.Shift, ui.KeyEnter)
	d.Type("line")
	d.Key(0, ui.KeyEnter)
	req := d.request("text", 0, "First\nline")
	d.Type(" more")
	d.Key(0, ui.KeyEnter)
	if n := len(d.sent("text")); n != 1 {
		t.Fatalf("%d sends", n)
	}
	d.status(rec{"state": "thinking", "ownerTurnId": one, "transcript": "First\nline", "message": "Partial"})
	d.expect("Partial", "Replying…")
	req.done(rec{"accepted": true}, nil)
	d.status(rec{"ownerTurnId": one, "transcript": "First\nline", "message": "**Final** response"})
	d.expect("Final", "more")
	d.absent("Partial")
	if got := d.access("Message Personal Agent").Value; got != "First\nline more" {
		t.Fatalf("draft changed %q", got)
	}
	d.click("Send message")
	d.request("text", 1, "First\nline more").done(rec{"accepted": false, "delivery": "refused"}, nil)
	d.Frame()
	d.expect("Message was not sent")
	d.click("Send message")
	d.request("text", 2, "First\nline more").done(nil, fmt.Errorf("disconnected"))
	d.Frame()
	d.expect("Delivery is unconfirmed")
	d.Key(0, ui.KeyEnter)
	if len(d.sent("text")) != 3 {
		t.Fatal("uncertain send repeated")
	}
	d.click("Check status")
	d.status(rec{"state": "unavailable"})
	d.request("status", 0).done(ready(nil), nil)
	d.Frame()
	d.expect("Connection unavailable")
}

func TestNativeLimitAndVoiceCapability(t *testing.T) {
	d := makeDesk(t, 480, 400, ready(nil))
	d.agent.UseDisplayLink()
	d.Frame()
	d.absent("Tap to talk", "Start voice request")
	d.submit(strings.Repeat("界", 1001))
	d.expect("Message is too long")
	d.agent.Mic()
	if len(d.sent("text")) != 0 || len(d.sent("toggle")) != 0 {
		t.Fatal("unsupported input was sent")
	}
}

func TestNativeVoiceTransitions(t *testing.T) {
	d := makeDesk(t, 480, 480, ready(nil))
	d.click("Switch to keyboard input")
	d.input("Message Personal Agent", "Saved")
	d.click("Start voice request")
	d.agent.Mic()
	d.request("toggle", 0).done(rec{"accepted": true}, nil)
	d.agent.Mic()
	if len(d.sent("toggle")) != 1 {
		t.Fatal("a second microphone request escaped")
	}
	d.status(rec{"state": "recording", "level": 0.35, "cancelInput": true})
	d.expect("Listening…", "Avatar listening")
	if got := d.access("Microphone input level").Now; got != .35 {
		t.Fatalf("level %v", got)
	}
	d.Key(0, ui.KeyEscape)
	d.request("cancel", 0).done(rec{"accepted": true}, nil)
	d.agent.Mic()
	d.Key(0, ui.KeyEscape)
	if len(d.sent("cancel")) != 1 || len(d.sent("toggle")) != 1 {
		t.Fatal("cancellation repeated")
	}
	d.status(nil)
	d.expect("Saved")
	d.agent.Mic()
	d.status(rec{"state": "recording", "level": 0.8})
	if !d.access("Cancel recording").Disabled {
		t.Fatal("cancel was not granted")
	}
	d.click("Send voice request")
	d.request("toggle", 2)
	d.status(rec{"state": "transcribing"})
	d.agent.Mic()
	if len(d.sent("toggle")) != 3 {
		t.Fatal("busy voice request")
	}
	d.status(rec{"state": "thinking", "ownerTurnId": one, "transcript": "Hello", "stopInput": true})
	d.click("Stop response")
	d.request("stop-turn", 0, one).done(rec{"sent": true}, nil)
	d.Frame()
	if !d.access("Stop response").Disabled {
		t.Fatal("stop control still active")
	}
	d.status(rec{"state": "thinking", "ownerTurnId": two, "ownerOnly": true, "stopInput": true})
	d.absent("Stop response")
	d.status(rec{"state": "thinking", "ownerTurnId": two, "stopInput": true})
	d.click("Stop response")
	d.request("stop-turn", 1, two)
}

func sample() rec {
	return ready(rec{"conversation": rec{"revision": 2, "turns": []rec{
		{"id": one, "at": 1, "state": "idle", "transcript": "What changed in the latest build?", "message": "The latest build finished. **All 42 checks passed.**"},
		{"id": two, "at": 2, "state": "idle", "transcript": "Can I compare the timings?", "message": "Fallback response", "replyPresentation": rec{
			"text": "The test suite took 14 seconds less.",
			"ui": rec{"type": "Suggestion", "children": []rec{
				{"type": "Heading", "props": rec{"value": "Build timings"}},
				{"type": "Readings", "children": []rec{
					{"type": "Reading", "props": rec{"label": "Before", "value": "52 seconds"}},
					{"type": "Metric", "props": rec{"label": "Now", "value": "38 seconds", "tone": "good"}},
				}},
				{"type": "Text", "props": rec{"value": "Run `go test ./...` to confirm locally."}},
			}},
		}},
	}}})
}

func TestNativeGeometryAndAccessibility(t *testing.T) {
	for _, sz := range [][2]float32{{320, 340}, {480, 480}, {960, 640}, {1280, 776}, {1920, 1280}} {
		t.Run(fmt.Sprintf("%.0fx%.0f", sz[0], sz[1]), func(t *testing.T) {
			w, h := sz[0], sz[1]
			d := makeDesk(t, w, h, sample())
			d.SetReduceMotion(true)
			d.SetDark(true)
			d.expect("Build timings", "38 seconds", "52 seconds", "go test")
			d.absent("Fallback response")
			for _, label := range []string{"Switch to keyboard input", "Start voice request", "Conversation", "Personal Agent"} {
				b := d.box(label)
				if b.X < 0 || b.Y < 0 || b.X+b.W > w+1 || b.Y+b.H > h+1 {
					t.Errorf("%s clipping %+v", label, b)
				}
				if label != "Personal Agent" && b.H < 44 {
					t.Errorf("%s height only %.0f", label, b.H)
				}
			}
			if got := d.access("Conversation"); got.Role != ui.RoleLog {
				t.Errorf("role %v", got.Role)
			}
			field := d.box("Switch to keyboard input").Center()
			d.FingerDown(field)
			d.FingerUp(field)
			d.expect("Message Personal Agent", "Send message")
			d.Type("Review")
			d.SetDark(false)
			d.status(rec{"state": "unavailable"})
			d.expect("Review", "Check status")
			for _, label := range []string{"Send message", "Message Personal Agent", "Check status"} {
				b := d.box(label)
				if b.X < 0 || b.Y < 0 || b.X+b.W > w+1 || b.Y+b.H > h+1 || b.H < 44 {
					t.Errorf("%s clipping %+v", label, b)
				}
			}
		})
	}
}

func TestNativeHistoryAndCurrentActions(t *testing.T) {
	d := makeDesk(t, 960, 720, sample())
	token := strings.Repeat("a", 64)
	frame := rec{"ownerTurnId": two, "message": "Fallback response", "transcript": "Can I compare the timings?",
		"replyActions": []rec{{"id": token, "targetTurnId": two, "label": "Use this result", "expiresAt": time.Now().Add(time.Minute).UnixMilli()}}}
	d.status(frame)
	d.expect("Build timings", "Use this result")
	if count := slices.Index(d.Texts(), "Can I compare the timings?"); count < 0 {
		t.Fatalf("missing original prompt %q", d.Texts())
	}
	d.click("Use this result")
	d.request("reply-action", 0, token).done(rec{"accepted": true}, nil)
	d.status(frame)
	if !d.access("Use this result").Disabled {
		t.Fatal("redelivery enabled")
	}
	d.status(rec{"replyActions": []rec{{"id": token, "targetTurnId": three, "label": "Hidden"}}})
	d.absent("Hidden")
	d.status(rec{"replyActions": []rec{{"id": token, "targetTurnId": two, "label": "Expired", "expiresAt": int64(10)}}})
	if !d.access("Expired").Disabled {
		t.Fatal("expired action remains active")
	}
}
func TestNativeConfigurationRequestOwnership(t *testing.T) {
	d := makeDesk(t, 640, 580, ready(nil))
	d.submit("/model")
	old := d.request("config", 0, rec{"action": "list"})
	d.click("Close")
	d.submit("/thinking")
	req := d.request("config", 1, rec{"action": "list"})
	old.done(rec{"models": []rec{{"provider": "test", "name": "Outdated model", "id": "old"}}}, nil)
	values := rec{"thinkingLevels": []string{"off", "low", "high"}, "thinkingLevel": "low"}
	req.done(values, nil)
	d.Frame()
	d.expect("Thinking level", "low", "high")
	d.absent("Outdated model")
	d.click("high")
	d.click("Apply")
	d.request("config", 2, rec{"action": "thinking", "level": "high"}).done(values, nil)
	d.click("Close")
	d.submit("/model")
	d.request("config", 3, rec{"action": "list"}).done(rec{"models": []rec{{"provider": "demo", "id": "test", "name": "Native"}}}, nil)
	d.Frame()
	d.click("Apply")
	d.request("config", 4, rec{"action": "model", "provider": "demo", "model": "test"})
	if len(d.sent("text")) != 0 {
		t.Fatal("configuration sent as a prompt")
	}
}

func TestNativeLoginSecretAndLink(t *testing.T) {
	d := makeDesk(t, 640, 640, ready(nil))
	d.submit("/login")
	d.request("config", 0, rec{"action": "list"}).done(rec{"providers": []rec{{"id": "demo", "name": "Demo", "methods": []string{"api_key", "oauth"}}}}, nil)
	d.Frame()
	d.click("Apply")
	const authURL = "https://login.example.test/device"
	login := d.request("config", 1, rec{"action": "login", "provider": "demo", "method": "api_key"})
	login.done(rec{"busy": true, "login": rec{"state": "prompt", "event": rec{"url": authURL},
		"prompt": rec{"message": "Private value", "type": "secret"}}}, nil)
	d.Frame()
	d.click("Open Pi sign-in")
	opener := d.request("auth-open", 0, authURL)
	d.input("Pi sign-in · Private value", "example-test-value")
	d.absent("example-test-value")
	if e := d.access("Pi sign-in · Private value"); !e.Password || e.Value == "example-test-value" {
		t.Fatal("secret is plain text")
	}
	d.click("Apply")
	reply := d.request("config", 2, rec{"action": "answer", "value": "example-test-value"})
	d.click("Close")
	d.request("config", 3, rec{"action": "cancel"})
	reply.done(rec{"login": rec{"state": "done"}}, nil)
	opener.done(false, nil)
	d.Frame()
	d.absent("example-test-value", "Open Pi sign-in", "Signed in with Pi.", "Pi sign-in could not open")
	if len(d.sent("text")) != 0 {
		t.Fatal("sign-in entered owner history")
	}
}

func taskUpdate(thread string) rec {
	return rec{"id": strings.Repeat("a", 64), "at": 3, "text": "Ready to review.", "sources": []rec{{
		"key": "host/tool", "revision": strings.Repeat("c", 64), "threadId": thread, "sessionName": "Build release", "sessionId": three,
	}}}
}

func TestNativeReplyTracksSource(t *testing.T) {
	task := taskUpdate("original")
	d := makeDesk(t, 690, 620, ready(rec{"remote": rec{"state": "live", "messages": []rec{task}}}))
	d.click("Reply to Build release")
	d.input("Message Personal Agent", "Review the new version")
	canonical := taskUpdate("canonical")
	canonical["sources"].([]rec)[0]["sessionName"] = "Release checks"
	d.status(rec{"remote": rec{"state": "live", "messages": []rec{canonical}}})
	d.expect("Ready to review.", "Release checks", "Reply to Release checks", "Review the new version")
	d.click("Send message")
	ref := rec{"messageId": task["id"], "sourceKey": "host/tool", "sourceRevision": strings.Repeat("c", 64)}
	d.request("text", 0, "Review the new version", ref).done(rec{"accepted": true}, nil)
	reply := rec{"id": one, "at": 4, "threadId": "old", "replyTo": ref, "status": "answered",
		"text": "Review the new version", "answer": "The change is ready.", "sessionId": three}
	d.status(rec{"remote": rec{"state": "live", "messages": []rec{canonical}, "replies": []rec{reply}},
		"conversation": rec{"turns": []rec{{"id": one, "at": 4, "state": "idle", "transcript": "Review the new version", "message": "Duplicate reply"}}}})
	d.expect("The change is ready.", "Back to conversation", "Original message · Review the new version")
	d.click("Original message · Review the new version")
	d.absent("Duplicate reply")
	if !d.agent.Back() {
		t.Fatal("thread did not consume Back")
	}
	d.Frame()
	d.absent("Back to conversation")
}

func TestNativeReplySuperseded(t *testing.T) {
	task := taskUpdate("original")
	d := makeDesk(t, 690, 620, ready(rec{"remote": rec{"state": "live", "messages": []rec{task}}}))
	d.click("Reply to Build release")
	d.input("Message Personal Agent", "Never silently retarget")
	d.status(rec{"remote": rec{"state": "live", "messages": []rec{}, "supersededMessages": []rec{{
		"messageId": task["id"], "sourceKey": "host/tool", "sourceRevision": strings.Repeat("c", 64),
	}}}})
	d.Key(0, ui.KeyEnter)
	d.expect("Reply reference unavailable", "Never silently retarget")
	if len(d.sent("text")) > 0 {
		t.Fatal("an expired task became a direct message")
	}
	d.click("Cancel reply")
	d.Key(0, ui.KeyEnter)
	d.request("text", 0, "Never silently retarget")
}

func TestNativeOnlyHostActionsAndSafeMarkdown(t *testing.T) {
	d := makeDesk(t, 560, 460, ready(rec{"ownerTurnId": one, "message": "**Done** [Open link](https://example.test) ![A photo](https://example.test/private-image)"}))
	d.expect("Done", "Open link", "A photo")
	if b, ok := d.Find("Open link"); ok {
		d.ClickAt(b.Center())
	}
	if len(d.OpenedURLs()) > 0 {
		t.Fatalf("opened %v", d.OpenedURLs())
	}
	d.status(rec{"ownerTurnId": one, "message": "Plain answer", "replyPresentation": rec{"ui": rec{"type": "Suggestion", "children": []rec{
		{"type": "ApprovedAction", "props": rec{"label": "Injected command"}},
		{"type": "OwnerStep", "props": rec{"text": "Run automatically"}},
	}}}})
	d.expect("Plain answer")
	d.absent("Injected command", "Run automatically")
	if len(d.sent("text"))+len(d.sent("reply-action")) != 0 {
		t.Fatal("generated content acquired authority")
	}
}

func suggestion(id string) rec {
	return rec{"id": id, "status": "pending", "offered": true, "advice": "Review the build report.", "nextStep": "Record the outcome",
		"action": rec{"tool": "example", "params": rec{"value": "private receipt"}}, "confirmation": "Confirm recording",
		"createdAt": "2026-12-26T12:00:00Z"}
}

func TestNativeProposalAuthorityAndReceipt(t *testing.T) {
	p := suggestion(one)
	queued := suggestion(two)
	queued["offered"] = false
	queued["advice"] = "Not yet offered"
	data := rec{"proposals": []rec{p, queued}}
	d := makeDesk(t, 640, 540, ready(data))
	d.Frame()
	d.expect("Record the outcome", "Review the build report.")
	d.absent("Confirm recording", "private receipt", "Not yet offered")
	d.request("proposal", 0, rec{"type": "proposal_presented", "ids": []string{one}})
	d.click("Record the outcome")
	d.expect("Confirm recording")
	if !d.Focused("Confirm recording") {
		t.Error("confirmation did not receive keyboard focus")
	}
	d.click("Cancel")
	d.absent("Confirm recording")
	if !d.Focused("Record the outcome") {
		t.Error("cancel did not restore keyboard focus")
	}
	d.click("Record the outcome")
	p["confirmation"] = "Confirm new request"
	d.status(data)
	d.absent("Confirm recording", "Confirm new request")
	d.click("Record the outcome")
	d.click("Confirm new request")
	request := d.request("proposal", 1, rec{"type": "proposal_respond", "id": one, "decision": "accept", "confirmation": "Confirm new request"})
	request.done(nil, fmt.Errorf("disconnected"))
	d.status(data)
	d.expect("Delivery is unconfirmed")
	if !d.access("Record the outcome").Disabled {
		t.Fatal("an unconfirmed proposal could run twice")
	}
	d.status(rec{"state": "unavailable"})
	d.absent("Review the build report.")
	d.status(data)
	if !d.access("Record the outcome").Disabled {
		t.Fatal("disconnect forgot a reservation")
	}
	d.status(rec{"proposalCapabilities": rec{"read": false}})
	d.absent("Review the build report.")
	if len(d.sent("proposal")) != 2 {
		t.Fatal("duplicate command")
	}
}

func TestNativeProposalVisibilityAndReadOnly(t *testing.T) {
	p := suggestion(one)
	p["advice"] = strings.Repeat("Long source-bound message. ", 80)
	q := suggestion(two)
	q["advice"] = strings.Repeat("Recent update. ", 60)
	q["createdAt"] = "2026-12-26T12:30:00Z"
	d := makeDesk(t, 480, 360, ready(rec{"proposals": []rec{p, q}}))
	d.Frame()
	d.request("proposal", 0, rec{"type": "proposal_presented", "ids": []string{two}})
	if n := len(d.sent("proposal")); n != 1 {
		t.Fatalf("acknowledged %d proposals", n)
	}
	d.focus("Conversation")
	d.Key(0, ui.KeyHome)
	d.Frame()
	d.request("proposal", 1, rec{"type": "proposal_presented", "ids": []string{one}})
	d.status(rec{"proposals": []rec{p}, "proposalCapabilities": rec{"read": true, "respond": false, "acknowledge": false}})
	d.absent("Later", "Confirm recording")
	d.expect("Read-only preview")
	if n := len(d.sent("proposal")); n != 2 {
		t.Fatal("read-only preview sent a command")
	}
}

func TestNativeFailedReplyReleasesOnlyItsSource(t *testing.T) {
	task := taskUpdate("original")
	d := makeDesk(t, 690, 620, ready(rec{"ownerTurnId": one, "remote": rec{"state": "live", "messages": []rec{task}}}))
	d.click("Reply to Build release")
	const text = "Review the new version"
	d.input("Message Personal Agent", text)
	d.click("Send message")
	ref := rec{"messageId": task["id"], "sourceKey": "host/tool", "sourceRevision": strings.Repeat("c", 64)}
	d.request("text", 0, text, ref).done(rec{"accepted": true}, nil)
	d.input("Message Personal Agent", "Check the delivery")
	failed := rec{"state": "error", "transcript": text, "ownerTurnId": one, "replyTo": ref,
		"remote": rec{"state": "unavailable", "messages": []rec{}}, "message": "Reply status could not be saved."}
	d.status(failed)
	if !d.access("Send message").Disabled {
		t.Fatal("previous owner turn released a new reply")
	}
	failed["ownerTurnId"] = two
	ref["sourceRevision"] = strings.Repeat("d", 64)
	d.status(failed)
	if !d.access("Send message").Disabled {
		t.Fatal("other source revision released a reply")
	}
	ref["sourceRevision"] = strings.Repeat("c", 64)
	d.status(failed)
	d.expect("Reply status could not be saved.", "Check the delivery")
	if d.access("Send message").Disabled || len(d.sent("text")) != 1 {
		t.Fatal("matching live failure must release the next draft without retrying")
	}
	d.click("Send message")
	d.request("text", 1, "Check the delivery")
}

func TestNativePiConfigurationOwnsInput(t *testing.T) {
	d := makeDesk(t, 690, 640, ready(nil))
	d.submit("/login")
	d.input("Message Personal Agent", "Next draft")
	pending := func() {
		t.Helper()
		if !d.access("Start voice request").Disabled || !d.access("Send message").Disabled {
			t.Fatal("pending configuration accepted competing input")
		}
		d.agent.Mic()
		d.Key(0, ui.KeyEnter)
		if len(d.sent("text"))+len(d.sent("toggle")) != 0 {
			t.Fatal("sent a competing turn")
		}
	}
	pending()
	d.request("config", 0, rec{"action": "list"}).done(rec{"login": rec{"state": "prompt", "prompt": rec{"type": "secret", "message": "Private value"}}}, nil)
	d.Frame()
	d.focus("Message Personal Agent")
	pending()
	d.click("Close")
	d.request("config", 1, rec{"action": "cancel"}).done(rec{}, nil)
	d.Frame()
	d.expect("Next draft")
	d.agent.Mic()
	d.request("toggle", 0)
}

func TestNativeIndependentNotifications(t *testing.T) {
	data := rec{"ownerTurnId": one, "transcript": "Check", "message": "Answer",
		"notifications": []rec{{"id": two, "message": "Independent notice"}}}
	d := makeDesk(t, 700, 600, ready(data))
	d.status(data)
	d.expect("Answer", "Independent notice")
	if strings.Count(strings.Join(d.Texts(), "\n"), "Independent notice") != 1 {
		t.Fatal("repeated status duplicated a notice")
	}
}

func TestNativeVoiceRefusedByConfiguration(t *testing.T) {
	d := makeDesk(t, 640, 520, ready(nil))
	d.click("Switch to keyboard input")
	d.input("Message Personal Agent", "Next draft")
	d.click("Start voice request")
	d.status(rec{"state": "starting"})
	d.request("toggle", 0).done(rec{"accepted": true}, nil)
	d.status(rec{"voiceFailure": "configuration"})
	d.expect("Pi configuration is active. Retry when it closes.", "Next draft")
	d.click("Send message")
	d.request("text", 0, "Next draft")
}

func TestNativeRecordingSendRefused(t *testing.T) {
	d := makeDesk(t, 640, 520, ready(rec{"state": "recording", "cancelInput": true}))
	d.click("Send voice request")
	d.request("toggle", 0).done(rec{"accepted": false}, nil)
	d.Frame()
	if d.access("Send voice request").Disabled || d.access("Cancel recording").Disabled {
		t.Fatal("a refused recording submission blocked voice controls")
	}
	d.click("Send voice request")
	d.request("toggle", 1).done(nil, fmt.Errorf("no receipt"))
	d.Frame()
	if !d.access("Send voice request").Disabled {
		t.Fatal("unconfirmed submission unlocked")
	}
}
func TestLinkedTextReceiptAcrossDisconnect(t *testing.T) {
	for _, order := range []string{"receipt-first", "disconnect-first"} {
		for _, delivery := range []string{"refused", "uncertain"} {
			t.Run(order+"/"+delivery, func(t *testing.T) {
				d := makeDesk(t, 393, 794, ready(nil))
				d.agent.UseDisplayLink()
				d.Frame()
				d.submit("Keep this draft")
				req := d.request("text", 0, "Keep this draft")
				drop := func() { d.status(rec{"state": "unavailable"}) }
				if order == "disconnect-first" {
					drop()
				}
				req.done(rec{"accepted": false, "delivery": delivery}, nil)
				if order == "receipt-first" {
					drop()
				}
				d.status(nil)
				if d.access("Message Personal Agent").Value != "Keep this draft" || len(d.sent("text")) != 1 {
					t.Fatal("lost or replayed the draft")
				}
				if d.access("Send message").Disabled != (delivery == "uncertain") {
					t.Fatalf("wrong send state after %s", delivery)
				}
				if delivery == "refused" {
					d.click("Send message")
					d.request("text", 1, "Keep this draft")
				} else {
					d.expect("Delivery is unconfirmed")
				}
			})
		}
	}
}

func TestNativeReplyActionAcrossDisconnect(t *testing.T) {
	for _, delivery := range []string{"refused", "unknown", "accepted"} {
		t.Run(delivery, func(t *testing.T) {
			d := makeDesk(t, 960, 720, sample())
			token := strings.Repeat("a", 64)
			frame := func(id string) rec {
				return rec{"ownerTurnId": two, "message": "Result",
					"replyActions": []rec{{"id": id, "targetTurnId": two, "label": "Use this result"}}}
			}
			d.status(frame(token))
			d.click("Use this result")
			request := d.request("reply-action", 0, token)
			d.status(rec{"state": "unavailable"})
			request.done(rec{"accepted": delivery == "accepted", "delivery": delivery}, nil)
			d.status(frame(token))
			if d.access("Use this result").Disabled != (delivery != "refused") || len(d.sent("reply-action")) != 1 {
				t.Fatal("wrong action reservation after reconnect")
			}
			d.status(frame(strings.Repeat("b", 64)))
			if d.access("Use this result").Disabled {
				t.Fatal("replacement action remained locked")
			}
		})
	}
}

func TestNativeReplyReceiptOwnsItsSelection(t *testing.T) {
	task := taskUpdate("original")
	remote := rec{"state": "live", "messages": []rec{task}}
	d := makeDesk(t, 690, 620, ready(rec{"remote": remote}))
	d.click("Reply to Build release")
	d.input("Message Personal Agent", "Review")
	d.click("Send message")
	ref := rec{"messageId": task["id"], "sourceKey": "host/tool", "sourceRevision": strings.Repeat("c", 64)}
	late := d.request("text", 0, "Review", ref)
	d.status(rec{"ownerTurnId": one, "replyTo": ref, "transcript": "Review", "remote": remote})
	d.click("Cancel reply")
	d.click("Reply to Build release")
	d.input("Message Personal Agent", " again")
	late.done(rec{"accepted": true}, nil)
	d.Frame()
	d.expect("Cancel reply", "Review again")
	d.click("Send message")
	current := d.request("text", 1, "Review again", ref)
	task["sources"].([]rec)[0]["sessionName"] = "Renamed build"
	d.status(rec{"remote": remote})
	d.expect("Reply to Renamed build")
	d.absent("Reply to Build release")
	current.done(rec{"accepted": true}, nil)
	d.Frame()
	d.absent("Cancel reply", "Review again")
}
