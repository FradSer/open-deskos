package agentui_test

import (
	"slices"
	"strings"
	"testing"

	"github.com/egoist/mygo/ui"
)

func botFrame(version string) rec {
	return rec{"agents": rec{"state": "live", "tasks": []rec{}, "botRevision": version}}
}

func bot(id string) rec {
	return rec{"id": id, "name": strings.ToUpper(id[:1]) + id[1:], "avatar": "agent", "revision": strings.Repeat("a", 64), "cursor": strings.Repeat("b", 64)}
}

func roster() rec {
	return rec{"ok": true, "bots": []rec{bot("alpha"), bot("beta")}, "rooms": []rec{}}
}

func detail(id string, turns ...rec) rec {
	profile := bot(id)
	profile["role"] = "Review changes"
	return rec{"ok": true, "bot": profile, "turns": turns, "omittedCount": 0}
}

func (d *desk) bot(index int, command rec, response rec) {
	d.t.Helper()
	d.request("bot", index, command).done(response, nil)
	d.Frame()
}

func makeRoster(t *testing.T) *desk {
	d := makeDesk(t, 640, 620, ready(botFrame(one)))
	d.bot(0, rec{"action": "list"}, roster())
	d.click("Bots")
	d.bot(1, rec{"action": "list"}, roster())
	d.expect("New bot", "New room", "Alpha", "Beta")
	return d
}

func TestNativeBotDraftsAndReceipts(t *testing.T) {
	d := makeRoster(t)
	d.click("Open conversation with Alpha")
	d.bot(2, rec{"action": "read", "id": "alpha"}, detail("alpha"))
	d.input("Message bot", "Review changes")
	d.Key(0, ui.KeyEnter)
	alpha := bot("alpha")
	req := d.request("bot", 3, rec{"action": "send", "id": "alpha", "revision": alpha["revision"], "cursor": alpha["cursor"], "text": "Review changes"})
	d.Type(" later")
	d.click("Back")
	d.bot(4, rec{"action": "list"}, roster())
	d.click("Open conversation with Beta")
	d.bot(5, rec{"action": "read", "id": "beta"}, detail("beta"))
	d.input("Message bot", "Other draft")
	req.done(rec{"ok": true, "taskId": one, "turn": 1}, nil)
	d.Frame()
	d.expect("Other draft")
	d.absent("Review changes")
	d.click("Back")
	d.bot(6, rec{"action": "list"}, roster())
	d.click("Open conversation with Alpha")
	run := rec{"taskId": one, "turn": 1, "identity": alpha, "source": "direct", "state": "running", "request": "Review changes", "preview": "Checking"}
	d.bot(7, rec{"action": "read", "id": "alpha"}, detail("alpha", run))
	d.expect("Review changes later", "Checking", "Draft", "Running", "Stop bot")
	d.click("Stop bot")
	d.bot(8, rec{"action": "cancel", "id": "alpha", "taskId": one, "turn": 1}, rec{"ok": true, "taskId": one, "turn": 1})
	run["state"] = "cancelled"
	delete(run, "preview")
	d.bot(9, rec{"action": "read", "id": "alpha"}, detail("alpha", run))
	d.expect("Cancelled", "Review changes later")
	d.absent("Stop bot", "Checking", "Draft")
	d.status(rec{"state": "unavailable"})
	d.expect("Connection unavailable", "Review changes later")
	if !d.access("Send message").Disabled {
		t.Fatal("bot accepted input while disconnected")
	}
}

func TestNativeNewBotAndEditRevision(t *testing.T) {
	d := makeRoster(t)
	d.click("New bot")
	d.input("Bot name", "Gamma")
	d.input("Bot role", "Review changes")
	d.click("Save")
	d.expect("Check the bot ID")
	d.input("Bot ID", "gamma")
	d.click("book")
	d.click("Save")
	d.bot(2, rec{"action": "save", "id": "gamma", "name": "Gamma", "avatar": "book", "role": "Review changes"}, rec{"ok": true, "id": "gamma"})
	d.bot(3, rec{"action": "read", "id": "gamma"}, detail("gamma"))
	d.click("Edit")
	d.expect("Gamma", "Review changes")
	d.click("spark")
	d.click("Save")
	d.bot(4, rec{"action": "save", "id": "gamma", "name": "Gamma", "avatar": "spark", "role": "Review changes", "expectedRevision": bot("gamma")["revision"]}, rec{"ok": false, "reason": "stale"})
	d.expect("conversation changed", "Gamma", "Review changes")
	d.Key(0, ui.KeyEscape)
	d.bot(5, rec{"action": "read", "id": "gamma"}, detail("gamma"))
	d.expect("Message bot")
}

func TestNativeRoomMentionsAndCancellation(t *testing.T) {
	d := makeRoster(t)
	d.click("New room")
	d.input("Room name", "Build review")
	d.click("Beta @beta")
	if !d.access("Create room").Disabled {
		t.Fatal("one-member room accepted")
	}
	d.click("Alpha @alpha")
	d.click("Create room")
	members := []string{"alpha", "beta"}
	d.bot(2, rec{"action": "room_create", "name": "Build review", "members": members}, rec{"ok": true, "id": three})
	room := rec{"id": three, "name": "Build review", "members": members, "cursor": strings.Repeat("c", 64)}
	read := rec{"action": "room_read", "id": three}
	d.bot(3, read, rec{"ok": true, "room": room, "turns": []rec{}})
	d.absent("Edit")
	d.expect("Discussion only")
	d.click("@all")
	d.Type("Review changes")
	d.Key(0, ui.KeyEnter)
	d.bot(4, rec{"action": "room_send", "id": three, "text": "@all Review changes", "cursor": room["cursor"]}, rec{"ok": true, "taskId": three, "turn": 1})
	turn := rec{"taskId": three, "turn": 1, "identity": bot("alpha"), "source": "room", "request": "@all Review changes", "state": "finished", "response": "First result", "verification": "passed"}
	next := rec{"taskId": three, "turn": 1, "identity": bot("beta"), "source": "room", "request": "@all Review changes", "state": "running", "response": "", "preview": "Second result in progress"}
	d.bot(5, read, rec{"ok": true, "room": room, "turns": []rec{turn, next}})
	d.expect("Alpha @alpha", "First result", "Verified", "Beta @beta", "Second result in progress", "Stop bot")
	texts := d.Texts()
	idx := slices.Index(texts, "@all Review changes")
	if idx < 0 || slices.Contains(texts[idx+1:], "@all Review changes") {
		t.Fatalf("room request repeated %q", texts)
	}
	d.click("Stop bot")
	d.request("bot", 6, rec{"action": "room_cancel", "id": three, "taskId": three, "turn": 1})
	d.status(rec{"state": "unavailable"})
	d.status(botFrame(two))
	d.bot(7, rec{"action": "list"}, roster())
	d.bot(8, read, rec{"ok": true, "room": room, "turns": []rec{turn, next}})
	d.expect("Delivery is unconfirmed")
	if d.access("Stop bot").Disabled || len(d.sent("bot")) != 9 {
		t.Fatal("room cancellation remained locked or repeated after reconnect")
	}
}

func TestNativeBotRefreshIsolation(t *testing.T) {
	d := makeRoster(t)
	d.click("Open conversation with Alpha")
	delayed := d.request("bot", 2, rec{"action": "read", "id": "alpha"})
	d.click("Back")
	d.bot(3, rec{"action": "list"}, roster())
	d.click("Open conversation with Beta")
	d.bot(4, rec{"action": "read", "id": "beta"}, detail("beta"))
	delayed.done(detail("alpha"), nil)
	d.Frame()
	d.expect("Beta")
	d.absent("Alpha")
	d.click("Back")
	d.bot(5, rec{"action": "list"}, roster())
	d.click("Close")
	d.status(botFrame(two))
	d.status(botFrame(three))
	d.status(botFrame(one))
	if n := len(d.sent("bot")); n != 7 {
		t.Fatalf("%d roster calls during burst", n)
	}
	next := roster()
	alpha := next["bots"].([]rec)[0]
	alpha["cursor"] = strings.Repeat("d", 64)
	alpha["latest"] = rec{"taskId": two, "turn": 1, "verification": "passed", "state": "finished"}
	d.bot(6, rec{"action": "list"}, next)
	d.bot(7, rec{"action": "list"}, next)
	d.expect("Bots · New result")
	d.click("Bots · New result")
	d.bot(8, rec{"action": "list"}, next)
	d.expect("New result · Verified")
	d.click("Open conversation with Alpha")
	d.bot(9, rec{"action": "read", "id": "alpha"}, detail("alpha"))
	d.click("Back")
	d.bot(10, rec{"action": "list"}, next)
	d.click("Close")
	d.absent("Bots · New result")
}

func TestNativeBotSaveAfterDisconnect(t *testing.T) {
	d := makeRoster(t)
	d.click("New bot")
	d.input("Bot name", "Gamma")
	d.input("Bot ID", "gamma")
	d.input("Bot role", "Review changes")
	d.click("book")
	d.click("Save")
	save := rec{"action": "save", "id": "gamma", "name": "Gamma", "avatar": "book", "role": "Review changes"}
	late := d.request("bot", 2, save)
	d.status(rec{"state": "unavailable"})
	d.status(botFrame(one))
	d.bot(3, rec{"action": "list"}, roster())
	d.expect("Gamma", "Review changes", "Delivery is unconfirmed")
	if d.access("Save").Disabled || len(d.sent("bot")) != 4 {
		t.Fatal("save remained locked or repeated after reconnect")
	}
	d.click("Save")
	late.done(rec{"ok": true, "id": "gamma"}, nil)
	d.Frame()
	if !d.access("Save").Disabled {
		t.Fatal("late receipt unlocked a new save")
	}
	d.bot(4, save, rec{"ok": true, "id": "gamma"})
	d.bot(5, rec{"action": "read", "id": "gamma"}, detail("gamma"))
	d.expect("Message bot")
}

func TestNativeBotSendAfterDisconnect(t *testing.T) {
	d := makeRoster(t)
	d.click("Open conversation with Alpha")
	read := rec{"action": "read", "id": "alpha"}
	d.bot(2, read, detail("alpha"))
	d.input("Message bot", "Review changes")
	d.Key(0, ui.KeyEnter)
	alpha := bot("alpha")
	send := rec{"action": "send", "id": "alpha", "revision": alpha["revision"], "cursor": alpha["cursor"], "text": "Review changes"}
	late := d.request("bot", 3, send)
	d.status(rec{"state": "unavailable"})
	d.status(botFrame(two))
	d.bot(4, rec{"action": "list"}, roster())
	if !d.access("Send message").Disabled {
		t.Fatal("the old conversation cursor enabled sending")
	}
	current := detail("alpha")
	send["cursor"] = strings.Repeat("c", 64)
	current["bot"].(rec)["cursor"] = send["cursor"]
	d.bot(5, read, current)
	d.expect("Review changes", "Delivery is unconfirmed")
	if d.access("Send message").Disabled || len(d.sent("bot")) != 6 {
		t.Fatal("message remained locked or repeated after reconnect")
	}
	d.click("Send message")
	late.done(rec{"ok": true, "taskId": one, "turn": 1}, nil)
	d.Frame()
	d.expect("Review changes")
	if !d.access("Send message").Disabled {
		t.Fatal("late receipt unlocked a new send")
	}
	d.bot(6, send, rec{"ok": true, "taskId": two, "turn": 2})
	d.bot(7, read, current)
	d.absent("Review changes", "Delivery is unconfirmed")
}
