package agentui_test

import (
	"github.com/egoist/mygo/ui"
	"strings"
	"testing"
	"time"
)

func TestNativePageAndThemeRemount(t *testing.T) {
	d := makeDesk(t, 640, 600, ready(nil))
	d.click("Switch to keyboard input")
	d.input("Message Personal Agent", "Draft 先")
	first := d.sent("consumer-ready")
	if len(first) != 1 || len(first[0].args) != 1 || len(first[0].args[0].(string)) != 36 {
		t.Fatalf("consumer announcement %#v", first)
	}
	d.mounted.Set(false)
	d.Frame()
	d.request("consumer-ready", 1, nil)
	d.status(rec{"proposals": []rec{suggestion(one)}, "ownerTurnId": two, "message": "New turn"})
	if len(d.sent("proposal")) != 0 {
		t.Fatal("hidden conversation acknowledged advice")
	}
	d.SetDark(true)
	d.agent.Name("Personal Bot")
	d.mounted.Set(true)
	d.Frame()
	d.expect("Personal Bot", "Message Personal Bot", "Draft 先", "New turn")
	d.request("proposal", 0, rec{"type": "proposal_presented", "ids": []string{one}})
	current := d.sent("consumer-ready")
	if len(current) != 3 || current[2].args[0] == first[0].args[0] {
		t.Fatal("remount reused a consumer session")
	}
	d.focus("Message Personal Bot")
	d.Type("后")
	d.Key(0, ui.KeyEnter)
	d.request("text", 0, "Draft 先后")
	d.mounted.Set(false)
	d.Frame()
	d.request("text", 0, "Draft 先后").done(rec{"accepted": true}, nil)
	d.mounted.Set(true)
	d.Frame()
	d.absent("Draft 先")
}

func form(id string, expiry int64) rec {
	p := suggestion(one)
	p["action"] = nil
	p["presented"] = true
	p["questionForm"] = rec{"handle": id, "expiresAt": expiry,
		"questions": []rec{{"header": "Source", "question": "Select a build", "options": []rec{{"value": "first", "label": "First build"}, {"value": "second", "label": "Second build"}}},
			{"header": "Mode", "question": "Select a mode", "options": []rec{{"value": "brief", "label": "Summary"}}}},
		"actions": []rec{{"id": "review", "label": "Review parameters", "command": "Review", "needsAnswers": true, "sent": "Review requested."},
			{"id": "refresh", "label": "Refresh form", "command": "Refresh", "sent": "Refresh requested."}},
		"notice": rec{"caption": "Preview", "detail": "No action will run."}}
	return p
}

func TestNativeQuestionAuthority(t *testing.T) {
	expiry := time.Now().Add(time.Hour).UnixMilli()
	p := form("v1", expiry)
	d := makeDesk(t, 640, 640, ready(rec{"proposals": []rec{p}}))
	d.expect("Source", "Mode", "Review parameters", "Refresh form", "Preview", "No action will run.")
	if !d.access("Review parameters").Disabled {
		t.Fatal("question accepted an unselected value")
	}
	d.click("Select a build")
	d.click("Second build")
	d.click("Review parameters")
	req := d.request("text", 0, "Review v1 second brief")
	d.status(rec{"proposals": []rec{p}})
	if !d.access("Review parameters").Disabled {
		t.Fatal("replay unlocked a submitted choice")
	}
	d.status(rec{"proposals": []rec{form("v2", expiry)}})
	req.done(rec{"accepted": true}, nil)
	d.Frame()
	d.absent("Review requested.", "Sending request")
	d.status(rec{"proposals": []rec{form("v2", 1)}})
	d.absent("Review parameters", "Select a build")
	d.click("Refresh form")
	d.request("text", 1, "Refresh v2")
	d.status(rec{"proposals": []rec{p}, "proposalCapabilities": rec{"read": true, "respond": false}})
	d.absent("Refresh form", "Review parameters")
}

func TestNativeReadOnlyAndOutcome(t *testing.T) {
	p := suggestion(one)
	p["presented"] = true
	d := makeDesk(t, 640, 580, ready(rec{"proposals": []rec{p}}))
	d.click("Record the outcome")
	d.expect("Confirm recording")
	d.status(rec{"proposalCapabilities": rec{"read": true, "respond": false}})
	d.expect("Read-only preview", "Record the outcome")
	d.absent("Confirm recording", "Later")
	d.status(rec{"proposals": []rec{p}})
	d.absent("Confirm recording")
	p["status"] = "completed"
	p["result"] = "Review recorded"
	d.status(rec{"proposals": []rec{p}})
	d.expect("Record the outcome", "Review recorded")
	d.absent("Confirm recording", "Later")
	p["result"] = "{\"private\":true}"
	d.status(rec{"proposals": []rec{p}})
	d.expect("Result recorded")
	d.absent("private")
	p["result"] = strings.Repeat("a", 64)
	d.status(rec{"proposals": []rec{p}})
	d.expect("Result recorded")
	d.absent(strings.Repeat("a", 64))
}

func TestNativeCurrentContinuationAndPrivateAnswer(t *testing.T) {
	p := suggestion(one)
	p["status"] = "expired"
	p["action"] = nil
	p["ruleId"] = "intent-" + two
	p["continuation"] = rec{"id": "continue", "label": "Check again", "decision": "continue"}
	d := makeDesk(t, 620, 580, ready(rec{"proposals": []rec{p}}))
	d.expect("Check again")
	d.absent("Later", "Ignore")
	d.click("Check again")
	d.request("proposal", 0, rec{"type": "proposal_respond", "id": one, "decision": "continue"}).done(rec{"accepted": true}, nil)
	d.status(rec{"state": "thinking", "proposals": []rec{p}, "ownerTurnId": three, "ownerOnly": true, "proposalReply": rec{"id": one}})
	d.expect("Working…")
	if !d.access("Check again").Disabled {
		t.Fatal("concurrent continuation")
	}
	d.status(rec{"proposals": []rec{p}, "ownerTurnId": three, "ownerOnly": true, "proposalReply": rec{"id": one}, "message": "Private answer"})
	d.expect("Private answer")
	d.status(rec{"proposals": []rec{}, "conversation": rec{"turns": []rec{}}})
	d.absent("Private answer", "Check again")
}

func TestNativeReminderFeedbackAndSource(t *testing.T) {
	p := suggestion(one)
	p["action"] = nil
	p["presented"] = true
	p["ruleId"] = "intent-" + two
	p["nextStep"] = "Check the results"
	d := makeDesk(t, 640, 620, ready(rec{"proposals": []rec{p}}))
	d.expect("Check the results", "Ignore", "Later", "Pause reminder")
	d.click("Pause reminder")
	d.request("proposal", 0, rec{"type": "proposal_respond", "id": one, "decision": "mute"}).done(rec{"accepted": false}, nil)
	d.Frame()
	d.click("Ignore")
	d.request("proposal", 1, rec{"type": "proposal_respond", "id": one, "decision": "ignore"})
	p["status"] = "ignored"
	d.status(rec{"proposals": []rec{p}})
	d.absent("Check the results", "Pause reminder")
	q := suggestion(three)
	q["action"] = nil
	q["presented"] = true
	q["sources"] = []rec{{"kind": "gmail", "label": "Gmail", "messageId": "source-1"}, {"kind": "calendar", "label": "Calendar", "readingId": "source-2"}}
	d.status(rec{"proposals": []rec{q}})
	d.click("Open Gmail message")
	d.request("gmail-open", 0, three, "source-1").done(false, nil)
	d.Frame()
	d.expect("Gmail could not be opened.")
}

func TestNativeVisibilityRetryAndExecutionReplay(t *testing.T) {
	p := suggestion(one)
	frame := rec{"proposals": []rec{p}}
	d := makeDesk(t, 620, 600, ready(frame))
	d.Frame()
	d.request("proposal", 0, rec{"type": "proposal_presented", "ids": []string{one}})
	d.status(rec{"proposalError": "service unavailable", "proposals": []rec{p}})
	d.status(frame)
	d.Frame()
	d.request("proposal", 1, rec{"type": "proposal_presented", "ids": []string{one}})
	d.click("Record the outcome")
	d.click("Confirm recording")
	d.request("proposal", 2, rec{"type": "proposal_respond", "id": one, "decision": "accept", "confirmation": "Confirm recording"}).done(rec{"accepted": true}, nil)
	p["status"] = "executing"
	d.status(frame)
	d.expect("In progress")
	p["status"] = "pending"
	d.status(frame)
	if !d.access("Record the outcome").Disabled {
		t.Fatal("an incomplete execution can be accepted again")
	}
}

func TestNativeNoExecutableBinding(t *testing.T) {
	p := suggestion(one)
	p["action"] = nil
	p["presented"] = true
	d := makeDesk(t, 480, 480, ready(rec{"proposals": []rec{p}}))
	d.expect("No executable action", "Later")
	d.absent("Record the outcome", "Confirm recording")
}

func TestNativeWindowHiddenCannotAcknowledge(t *testing.T) {
	d := makeDesk(t, 640, 620, ready(nil))
	d.SetWindowHidden(true)
	d.status(rec{"proposals": []rec{suggestion(one)}})
	if len(d.sent("proposal")) != 0 {
		t.Fatal("a hidden window reported visible advice")
	}
	d.request("consumer-ready", 1, nil)
	d.SetWindowHidden(false)
	d.Frame()
	d.request("proposal", 0, rec{"type": "proposal_presented", "ids": []string{one}})
}

func TestNativePrivateDraft(t *testing.T) {
	const draft = "Unsent draft. Thank you for the invitation."
	p := suggestion(one)
	p["privateData"], p["presented"], p["status"] = true, true, "executing"
	p["action"] = rec{"tool": "private_source_prepare_reply"}
	p["nextStep"] = "Prepare a reply"
	d := makeDesk(t, 640, 760, ready(rec{"proposals": []rec{p}}))
	frame := rec{"state": "thinking", "ownerTurnId": two, "ownerOnly": true, "transcript": p["nextStep"], "proposals": []rec{p}}
	d.status(frame)

	// The resident publishes the completed receipt before the private turn.
	p["status"], p["result"] = "completed", draft
	p["execution"] = rec{"outcome": "completed", "receipt": rec{
		"tool": "private_source_prepare_reply", "unsent": true, "privateData": true, "readOnly": true, "presentation": "conversation",
	}}
	d.status(frame)
	d.absent(draft)

	frame["state"], frame["message"] = "idle", draft
	frame["replyActions"] = []rec{{"id": strings.Repeat("c", 64), "label": "Forward"}}
	d.status(frame)
	d.status(frame)
	if strings.Count(strings.Join(d.Texts(), " "), draft) != 1 {
		t.Fatalf("expected one private draft in %q", d.Texts())
	}
	d.absent("Forward")
	d.status(rec{"proposals": []rec{}, "remote": rec{"state": "live", "messages": []rec{taskUpdate("source")}}})
	d.expect(draft, "Prepare a reply")
	d.click("View task: Build release")
	d.absent(draft)
	d.click("Back to conversation")
	d.expect(draft)
	d.status(rec{"state": "unavailable"})
	d.absent(draft, "Prepare a reply")
	d.status(rec{"proposals": []rec{p}})
	d.absent(draft)
}

func TestNativePrivateTurnWithdrawal(t *testing.T) {
	frame := rec{"state": "error", "ownerOnly": true, "ownerTurnId": two, "transcript": "Check the invitation", "message": "Draft unavailable"}
	d := makeDesk(t, 480, 620, ready(frame))
	d.expect("Check the invitation", "Draft unavailable")
	d.status(rec{"proposalCapabilities": rec{"read": false}})
	d.status(rec{"proposalCapabilities": rec{"read": true}})
	d.absent("Check the invitation", "Draft unavailable")
}

func TestNativeApprovalWaitsForLocalInput(t *testing.T) {
	p := suggestion(one)
	p["presented"] = true
	frame := rec{"proposals": []rec{p}}
	d := makeDesk(t, 700, 680, ready(frame))
	d.submit("/login")
	d.request("config", 0, rec{"action": "list"}).done(rec{"login": rec{"state": "prompt", "prompt": rec{"type": "secret", "message": "Fixture"}}}, nil)
	d.Frame()
	if !d.access("Record the outcome").Disabled || !d.access("Later").Disabled {
		t.Fatal("Pi sign-in allows competing proposal responses")
	}
	d.click("Close")
	d.request("config", 1, rec{"action": "cancel"}).done(rec{}, nil)
	d.status(rec{"state": "thinking", "proposals": []rec{p}})
	if !d.access("Record the outcome").Disabled || len(d.sent("proposal")) != 0 {
		t.Fatal("an active owner turn allows competing approval")
	}
	d.status(frame)
	d.click("Record the outcome")
	d.click("Confirm recording")
	d.request("proposal", 0, rec{"type": "proposal_respond", "id": one, "decision": "accept", "confirmation": "Confirm recording"})
}

func TestNativeApprovalRefusedBeforeDispatch(t *testing.T) {
	p := suggestion(one)
	p["presented"] = true
	frame := rec{"proposals": []rec{p}}
	d := makeDesk(t, 700, 680, ready(frame))
	confirm := func(index int, delivery string) {
		d.click("Record the outcome")
		d.click("Confirm recording")
		d.request("proposal", index, rec{"type": "proposal_respond", "id": one, "decision": "accept", "confirmation": "Confirm recording"}).
			done(rec{"accepted": false, "delivery": delivery}, nil)
		d.status(frame)
	}
	confirm(0, "refused")
	d.expect("Response was not sent.")
	d.absent("Confirm recording")
	if d.access("Record the outcome").Disabled {
		t.Fatal("an explicit refusal left the review locked")
	}
	confirm(1, "unknown")
	d.expect("Delivery is unconfirmed")
	if !d.access("Record the outcome").Disabled || len(d.sent("proposal")) != 2 {
		t.Fatal("an uncertain action became repeatable")
	}
}

func TestNativeFormRefusedAcrossRemount(t *testing.T) {
	p := form("v1", time.Now().Add(time.Hour).UnixMilli())
	d := makeDesk(t, 700, 680, ready(rec{"proposals": []rec{p}}))
	d.click("Refresh form")
	remount := func() {
		d.mounted.Set(false)
		d.Frame()
		d.mounted.Set(true)
		d.Frame()
	}
	remount()
	d.request("text", 0, "Refresh v1").done(rec{"accepted": false, "delivery": "refused"}, nil)
	d.Frame()
	if d.access("Refresh form").Disabled {
		t.Fatal("refusal did not release the remounted form")
	}
	d.expect("Response was not sent.")
	d.click("Refresh form")
	d.request("text", 1, "Refresh v1").done(rec{"accepted": false, "delivery": "unknown"}, nil)
	remount()
	if !d.access("Refresh form").Disabled {
		t.Fatal("unknown request can run again")
	}
	d.expect("Delivery is unconfirmed")
}

func TestNativeFormReceiptDuringDisconnect(t *testing.T) {
	p := form("v1", time.Now().Add(time.Hour).UnixMilli())
	frame := rec{"proposals": []rec{p}}
	d := makeDesk(t, 700, 680, ready(frame))
	d.click("Refresh form")
	request := d.request("text", 0, "Refresh v1")
	d.status(rec{"state": "unavailable"})
	request.done(rec{"accepted": false, "delivery": "refused"}, nil)
	d.status(frame)
	d.expect("Response was not sent.")
	if d.access("Refresh form").Disabled {
		t.Fatal("refusal did not release the restored form")
	}
	d.click("Refresh form")
	request = d.request("text", 1, "Refresh v1")
	d.status(rec{"state": "unavailable"})
	request.done(rec{"accepted": false, "delivery": "unknown"}, nil)
	d.status(frame)
	d.expect("Delivery is unconfirmed")
	if !d.access("Refresh form").Disabled {
		t.Fatal("restored an unconfirmed action")
	}
}
