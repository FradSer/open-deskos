package agentui

import (
	"fmt"
	"math"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/FradSer/open-deskos/runtime/shell/assets"
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

type identity struct {
	ID, Name, Avatar, Revision, Cursor, Role string
	Members                                  []string
	Latest                                   *botTurn
	Unavailable                              bool
}

func (i identity) key() string {
	if len(i.Members) > 0 {
		return "room:" + i.ID
	}
	return i.ID
}

type botTurn struct {
	TaskID, State, Verification, Request, Response, Preview, Source string
	Turn                                                            int
	Identity                                                        identity
}

func (t botTurn) working() bool {
	return t.State == "starting" || t.State == "running" || t.State == "cancelling"
}

func (t botTurn) summary() string {
	if t.State == "finished" {
		switch t.Verification {
		case "passed":
			return "Verified"
		case "needs_review":
			return "Finished · Needs review"
		default:
			return "Finished · Not verified"
		}
	}
	return first(map[string]string{"starting": "Starting", "running": "Running", "cancelling": "Cancelling",
		"failed": "Failed", "cancelled": "Cancelled", "interrupted": "Interrupted"}[t.State], "Status unavailable")
}

type botResult struct {
	OK           bool
	Reason, ID   string
	Bots, Rooms  []identity
	Bot, Room    identity
	Turns        []botTurn
	OmittedCount int
}

func (r *botResult) entry() identity {
	if r.Room.ID != "" {
		return r.Room
	}
	return r.Bot
}
func (r *botResult) active() botTurn {
	if r != nil {
		for _, t := range r.Turns {
			if t.working() {
				return t
			}
		}
	}
	return botTurn{}
}

type botThread struct {
	draft   draft
	pending *ui.Signal[bool]
	failure *ui.Signal[string]
	scroll  *ui.ScrollState
}

type bots struct {
	mode                                   *ui.Signal[string]
	target                                 string
	profile                                *botProfile
	revision                               string
	roster, detail                         *ui.Signal[*botResult]
	failure                                *ui.Signal[string]
	unread                                 *ui.Signal[int]
	unseen                                 map[string]bool
	threads                                map[string]*botThread
	generation, chatVersion                uint64
	listing, listAgain, reading, readAgain bool
}

func newBots() bots {
	return bots{mode: ui.NewSignal(""), roster: ui.NewSignal[*botResult](nil), detail: ui.NewSignal[*botResult](nil),
		failure: ui.NewSignal(""), unread: ui.NewSignal(0), unseen: map[string]bool{}, threads: map[string]*botThread{}}
}

func (b *bots) thread(key string) *botThread {
	if b.threads[key] == nil {
		b.threads[key] = &botThread{draft: newDraft(), pending: ui.NewSignal(false), failure: ui.NewSignal(""), scroll: ui.NewScrollState()}
	}
	return b.threads[key]
}

func (a *Screen) botCommand(cmd object, done func(*botResult)) {
	generation := a.bots.generation
	a.send("odk-personal-agent-bot", []any{cmd}, func(value any, err error) {
		if a.bots.generation != generation {
			return
		}
		result := new(botResult)
		if err != nil || !decode(value, result) {
			result = &botResult{Reason: "unknown"}
		}
		done(result)
	})
}

func (r *botResult) failure() string {
	return first(map[string]string{
		"stale":       "The conversation changed. Check the latest state.",
		"busy":        "Another task is running. Wait for it to finish.",
		"capacity":    "The bot limit has been reached.",
		"invalid":     "Check the fields and try again.",
		"unavailable": offline,
	}[r.Reason], uncertain)
}

func (a *Screen) updateBots(f *status) {
	b := &a.bots
	if f.State == "recording" && b.mode.Peek() != "" {
		a.botsPage("", "")
	}
	if !f.botsAvailable() {
		if b.revision != "" {
			b.revision = ""
			b.generation++
			for _, thread := range b.threads {
				if thread.pending.Peek() {
					thread.pending.Set(false)
					thread.failure.Set(uncertain)
				}
			}
			b.listing = false
			b.reading = false
			b.readAgain = false
			b.listAgain = false
			b.failure.Set(offline)
		}
		return
	}
	if b.revision == f.Agents.BotRevision {
		return
	}
	if b.revision == "" {
		// Never send with a cursor from the previous connection.
		b.detail.Set(nil)
		b.failure.Set("")
		if p := b.profile; p != nil && p.saving.Peek() {
			p.saving.Set(false)
			b.failure.Set(uncertain)
		}
	}
	b.revision = f.Agents.BotRevision
	a.readBots()
}

func (a *Screen) readBots() {
	b := &a.bots
	if b.revision == "" {
		a.checkStatus()
		return
	}
	// Updates can arrive on every streamed token. Keep at most one outstanding
	// roster read and one subsequent refresh for the whole burst.
	if b.listing {
		b.listAgain = true
		return
	}
	b.listing = true
	a.botCommand(object{"action": "list"}, func(r *botResult) {
		b.listing = false
		if !r.OK {
			b.failure.Set(r.failure())
		} else {
			previous := map[string]string{}
			if old := b.roster.Peek(); old != nil {
				for _, item := range slices.Concat(old.Rooms, old.Bots) {
					previous[item.key()] = item.Cursor
				}
			}
			for _, item := range slices.Concat(r.Rooms, r.Bots) {
				key := item.key()
				if previous[key] != "" && previous[key] != item.Cursor && item.Latest != nil && !item.Latest.working() {
					b.unseen[key] = true
				}
			}
			b.unread.Set(len(b.unseen))
			b.roster.Set(r)
			if b.mode.Peek() == "chat" {
				a.readChat()
			} else if b.mode.Peek() == "list" {
				b.failure.Set("")
			}
		}
		if b.listAgain {
			b.listAgain = false
			a.readBots()
		}
	})
}

func (a *Screen) readChat() {
	b := &a.bots
	if b.mode.Peek() != "chat" {
		return
	}
	if b.revision == "" {
		a.checkStatus()
		return
	}
	if b.reading {
		b.readAgain = true
		return
	}
	b.reading = true
	version, key := b.chatVersion, b.target
	action := "read"
	if strings.HasPrefix(key, "room:") {
		action = "room_read"
	}
	a.botCommand(object{"action": action, "id": strings.TrimPrefix(key, "room:")}, func(r *botResult) {
		if b.chatVersion != version {
			return
		}
		b.reading = false
		if r.OK && r.entry().key() == key {
			thread := b.thread(key)
			follow := b.detail.Peek() == nil || thread.scroll.MaxY()-thread.scroll.Y() < 40
			b.detail.Set(r)
			delete(b.unseen, key)
			b.unread.Set(len(b.unseen))
			if r.entry().Unavailable {
				b.failure.Set("History unavailable.")
			} else {
				b.failure.Set("")
			}
			if follow {
				thread.scroll.ScrollTo(0, math.MaxFloat32)
			}
		} else {
			b.failure.Set(r.failure())
			b.detail.Set(nil)
		}
		if b.readAgain {
			b.readAgain = false
			a.readChat()
		}
	})
}

func (a *Screen) botsPage(mode, target string) {
	b := &a.bots
	b.chatVersion++
	b.target = target
	b.profile = nil
	b.reading = false
	b.readAgain = false
	b.failure.Set("")
	if mode == "edit" || mode == "room" {
		item := identity{}
		if target != "" && b.detail.Peek() != nil {
			item = b.detail.Peek().entry()
		}
		b.profile = newProfile(item)
	}
	if mode == "chat" {
		b.detail.Set(nil)
	}
	b.mode.Set(mode)
	switch mode {
	case "list":
		a.readBots()
	case "chat":
		a.readChat()
	case "":
		if a.keyboard.Peek() {
			a.focus.Set("composer")
		} else {
			a.focus.Set("bots")
		}
	}
}

func (a *Screen) backBots() {
	b := &a.bots
	if b.mode.Peek() == "edit" && b.target != "" {
		a.botsPage("chat", b.target)
	} else if b.mode.Peek() == "list" {
		a.botsPage("", "")
	} else {
		a.botsPage("list", "")
	}
}

func (a *Screen) botsView() {
	b := &a.bots
	ui.DynamicOn(b.mode.Get, func(mode string) {
		key := b.target
		ui.Row().Style(row, s.NoShrink(true)).Children(func() {
			label := "Back"
			if mode == "list" {
				label = "Close"
			}
			ui.Button(label).Style(control).OnClick(a.backBots)
			ui.Text(func() string {
				switch mode {
				case "chat":
					if r := b.detail.Get(); r != nil {
						return r.entry().Name
					}
					if strings.HasPrefix(key, "room:") {
						return "Room"
					}
					return "@" + key
				case "room":
					return "New room"
				case "edit":
					if key == "" {
						return "New bot"
					}
					return "Edit bot"
				default:
					return "Bots"
				}
			}).Style(fill, heading, s.MaxLines(2)).Role(ui.RoleHeading)
			if mode == "chat" && !strings.HasPrefix(key, "room:") {
				ui.Button("Edit").Style(control).Disabled(func() bool {
					r := b.detail.Get()
					return !a.frame.Get().botsAvailable() || r == nil || r.Bot.Unavailable || b.thread(key).pending.Get()
				}).OnClick(func() { a.botsPage("edit", key) })
			}
		})
		ui.Show(func() bool { return b.failure.Get() != "" }, func() {
			ui.Row().Style(row).Children(func() {
				ui.Text(b.failure).Role(ui.RoleStatus).Style(fill, caption)
				retry := a.readBots
				if mode == "chat" {
					retry = a.readChat
				}
				ui.Button("Check status").Style(control).OnClick(retry)
			})
		})
		switch mode {
		case "list":
			a.botList()
		case "edit", "room":
			a.profileView(b.profile, mode == "room")
		case "chat":
			a.chatView(key, b.thread(key))
		}
	})
}

func (a *Screen) botList() {
	b := &a.bots
	ui.Row().Style(row, s.Wrap(true)).Children(func() {
		ui.Button("New bot").Style(control).Disabled(func() bool { return !a.frame.Get().botsAvailable() }).OnClick(func() { a.botsPage("edit", "") })
		ui.Show(func() bool { r := b.roster.Get(); return r != nil && r.Rooms != nil }, func() {
			ui.Button("New room").Style(control).Disabled(func() bool {
				r := b.roster.Get()
				return !a.frame.Get().botsAvailable() || r == nil || len(r.Bots) < 2
			}).OnClick(func() { a.botsPage("room", "") })
		})
	})
	ui.ScrollView().Style(stack, fill, s.Padding(4)).Children(func() {
		ui.DynamicOn(b.roster.Get, func(r *botResult) {
			if r == nil {
				ui.Show(func() bool { return b.failure.Get() == "" }, func() { ui.Text("Loading…").Role(ui.RoleStatus) })
				return
			}
			if len(r.Rooms) > 0 {
				ui.Text("Rooms").Role(ui.RoleHeading)
				for _, room := range r.Rooms {
					a.contact(room)
				}
				ui.Text("Direct messages").Role(ui.RoleHeading)
			}
			if len(r.Bots) == 0 {
				ui.Text("No saved bots.").Style(caption)
			}
			for _, bot := range r.Bots {
				a.contact(bot)
			}
		})
	})
}

func (a *Screen) contact(item identity) {
	ui.Row().Style(row, s.PaddingY(4)).Children(func() {
		if a.Icon != nil {
			a.Icon(first(avatarIcons[item.Avatar], "message"))
		}
		ui.Column().Style(fill, s.Gap(4)).Children(func() {
			ui.Text(item.Name).Style(s.FontSize(readingSize))
			text := "@" + item.ID
			if len(item.Members) > 0 {
				text = fmt.Sprintf("%d bots", len(item.Members))
			}
			state := "No messages yet."
			if item.Unavailable {
				state = "History unavailable"
			} else if item.Latest != nil {
				state = item.Latest.summary()
			}
			if a.bots.unseen[item.key()] {
				state = "New result · " + state
			}
			ui.Text(text + " · " + state).Style(caption)
		})
		ui.Button("Open").Style(control, s.NoShrink(true)).Label("Open conversation with " + item.Name).
			Disabled(func() bool { return !a.frame.Get().botsAvailable() || item.Unavailable }).
			OnClick(func() { a.botsPage("chat", item.key()) })
	})
}

type botProfile struct {
	id, name, avatar, role *ui.Signal[string]
	revision               string
	members                map[string]*ui.Signal[bool]
	saving                 *ui.Signal[bool]
}

func newProfile(i identity) *botProfile {
	return &botProfile{id: ui.NewSignal(i.ID), name: ui.NewSignal(i.Name), avatar: ui.NewSignal(first(i.Avatar, "agent")),
		role: ui.NewSignal(i.Role), revision: i.Revision, members: map[string]*ui.Signal[bool]{}, saving: ui.NewSignal(false)}
}

func (p *botProfile) selected() []string {
	var selected []string
	for id, member := range p.members {
		if member.Get() {
			selected = append(selected, id)
		}
	}
	slices.Sort(selected)
	return selected
}

func (a *Screen) profileView(p *botProfile, room bool) {
	b := &a.bots
	ui.ScrollView().Style(stack, fill, s.Padding(4)).Children(func() {
		title := "Bot name"
		if room {
			title = "Room name"
		}
		ui.Text("Name").Style(caption)
		ui.TextInput(p.name).Label(title).Style(control).Disabled(p.saving)
		if room {
			ui.Text("Choose 2–4 bots").Style(caption)
			ui.Text("Rooms are for discussion only. Bots cannot take actions here.").Style(caption)
			if list := b.roster.Peek(); list != nil {
				for _, bot := range list.Bots {
					checked := p.members[bot.ID]
					if checked == nil {
						checked = ui.NewSignal(false)
						p.members[bot.ID] = checked
					}
					ui.Row().Style(row).Children(func() {
						label := bot.Name + " @" + bot.ID
						ui.Checkbox(checked, "").Label(label).Style(control).
							Disabled(func() bool { return p.saving.Get() || !checked.Get() && len(p.selected()) >= 4 })
						ui.Text(label).Style(fill, assets.CustomStyle(s.FontSize(16)))
					})
				}
			}
		} else {
			ui.Text("ID").Style(caption)
			ui.TextInput(p.id).Label("Bot ID").Style(control).Disabled(func() bool { return p.revision != "" || p.saving.Get() })
			ui.Text("Start with a letter. Use a–z, 0–9 and single hyphens.").Style(caption)
			ui.Text("Avatar").Style(caption)
			ui.RadioGroup(func() {
				for _, key := range []string{"agent", "code", "book", "compass", "spark"} {
					ui.Row().Style(row).Children(func() {
						if a.Icon != nil {
							a.Icon(avatarIcons[key])
						}
						ui.Radio(p.avatar, key, key).Style(control).Disabled(p.saving)
					})
				}
			}).Label("Avatar").Style(s.Direction(s.Horizontal), s.Wrap(true), s.Gap(8))
			ui.Text("Role").Style(caption)
			ui.TextArea(p.role).Lines(3, 6).Label("Bot role").Style(s.MinWidth(0), assets.CustomStyle(s.FontSize(16))).Disabled(p.saving)
		}
		save := "Save"
		if room {
			save = "Create room"
		}
		ui.PrimaryButton(save).Style(control).FocusBind(a.focus, "bot-save").Disabled(func() bool {
			return !a.frame.Get().botsAvailable() || p.saving.Get() || room && (len(p.selected()) < 2 || len(p.selected()) > 4)
		}).OnClick(func() { a.saveProfile(p, room) })
	})
}

var botID = regexp.MustCompile("^[a-z][a-z0-9]*(-[a-z0-9]+)*$")

func (a *Screen) saveProfile(p *botProfile, room bool) {
	b := &a.bots
	name, role, id := strings.TrimSpace(p.name.Peek()), strings.TrimSpace(p.role.Peek()), p.id.Peek()
	if p.saving.Peek() || !a.frame.Peek().botsAvailable() {
		return
	}
	if name == "" || len(name) > 120 {
		b.failure.Set("Use a name of 1 to 120 bytes.")
		return
	}
	var cmd object
	if room {
		members := p.selected()
		if len(members) < 2 || len(members) > 4 {
			return
		}
		cmd = object{"action": "room_create", "name": name, "members": members}
	} else {
		if role == "" || len(role) > 3000 {
			b.failure.Set("Use a role of 1 to 3000 bytes.")
			return
		}
		if len(id) > 64 || !botID.MatchString(id) {
			b.failure.Set("Check the bot ID.")
			return
		}
		cmd = object{"action": "save", "name": name, "id": id, "role": role, "avatar": p.avatar.Peek()}
		if p.revision != "" {
			cmd["expectedRevision"] = p.revision
		}
	}
	p.saving.Set(true)
	version := b.chatVersion
	a.botCommand(cmd, func(r *botResult) {
		p.saving.Set(false)
		if b.chatVersion != version {
			return
		}
		if !r.OK || r.ID == "" || !room && r.ID != id {
			b.failure.Set(r.failure())
			a.focus.Set("bot-save")
			return
		}
		key := r.ID
		if room {
			key = "room:" + key
		}
		a.botsPage("chat", key)
	})
}

func (a *Screen) chatView(key string, t *botThread) {
	b := &a.bots
	ui.Watch(t.draft.value.Get, t.draft.changed)
	ui.ScrollView().Style(stack, fill, s.Gap(12), s.Padding(6)).Role(ui.RoleLog).Label("Bot conversation").
		TrackScroll(t.scroll).Children(func() {
		ui.Show(func() bool { return b.detail.Get() == nil && b.failure.Get() == "" }, func() { ui.Text("Loading…").Role(ui.RoleStatus) })
		ui.DynamicOn(func() int {
			if r := b.detail.Get(); r != nil {
				return r.OmittedCount
			}
			return 0
		}, func(n int) {
			if n > 0 {
				ui.Text(fmt.Sprintf("%d earlier turns omitted", n)).Style(caption)
			}
		})
		ui.Show(func() bool {
			r := b.detail.Get()
			return r != nil && len(r.Turns) == 0 && !r.entry().Unavailable
		}, func() { ui.Text("No messages yet.").Style(caption) })
		type line struct {
			turn   botTurn
			prompt bool
		}
		ui.For(func() []line {
			r := b.detail.Get()
			if r == nil {
				return nil
			}
			var lines []line
			for i, t := range r.Turns {
				lines = append(lines, line{t, i == 0 || t.TaskID != r.Turns[i-1].TaskID || t.Turn != r.Turns[i-1].Turn})
			}
			return lines
		}, func(l line) string { return fmt.Sprintf("%s/%d/%s", l.turn.TaskID, l.turn.Turn, l.turn.Identity.ID) }, func(l line) {
			tr := l.turn
			if l.prompt {
				bubble(true).Label("You").Children(func() {
					if tr.Source == "delegated" {
						ui.Text("From Personal Agent").Style(caption)
					}
					ui.Text(tr.Request).Style(s.FontSize(readingSize)).Selectable()
				})
			}
			bubble(false).Label(tr.Identity.Name).Children(func() {
				id := tr.Identity
				if tr.Source == "room" {
					ui.Text(id.Name + " @" + id.ID).Style(caption)
				}
				if tr.Response != "" {
					Prose(tr.Response)
				} else if tr.State == "running" && tr.Preview != "" {
					ui.Text("Draft").Style(caption)
					Prose(tr.Preview)
				}
				ui.Text(tr.summary()).Style(caption).Role(ui.RoleStatus)
			})
		})
	})
	ui.Show(func() bool { return t.failure.Get() != "" }, func() { ui.Text(t.failure).Style(caption).Role(ui.RoleStatus) })
	var field *ui.TextAreaElement
	ui.DynamicOnFunc(func() []string {
		if r := b.detail.Get(); r != nil {
			return r.Room.Members
		}
		return nil
	}, func(members []string) {
		if len(members) == 0 {
			return
		}
		ui.Text("Discussion only. Bots cannot take actions here.").Style(caption)
		ui.Row().Style(row, s.Overflow(s.ScrollX), s.NoShrink(true)).Label("Mention a room member").Children(func() {
			for _, id := range append([]string{"all"}, members...) {
				ui.Button("@" + id).Style(control).OnClick(func() {
					text := strings.TrimSpace(t.draft.value.Peek())
					if text != "" {
						text += " "
					}
					text += "@" + id + " "
					if len(text) > 3000 {
						t.failure.Set("Shorten your message before adding a mention.")
						return
					}
					field.ReplaceText(0, utf8.RuneCountInString(t.draft.value.Peek()), text)
					a.focus.Set("bot-draft")
				})
			}
		})
	}, slices.Equal)
	ui.Row().Style(row, s.NoShrink(true)).Children(func() {
		send := func() { a.botMutation(key, t, false) }
		disabled := func() bool {
			r := b.detail.Get()
			return !a.frame.Get().botsAvailable() || r == nil || r.entry().Unavailable || t.pending.Get()
		}
		field = messageField(&t.draft, send)
		field.Label("Message bot").FocusBind(a.focus, "bot-draft")
		ui.DynamicOn(func() string { return b.detail.Get().active().State }, func(state string) {
			active := botTurn{State: state}
			if active.working() {
				a.iconButton("player-stop", "Stop", "Stop bot", false, func() { a.botMutation(key, t, true) }).
					Disabled(func() bool { return active.State == "cancelling" || disabled() })
			} else {
				a.iconButton("arrow-up", "Send", "Send message", true, send).
					Disabled(func() bool { return disabled() || strings.TrimSpace(t.draft.value.Get()) == "" })
			}
		})
	})
}

func (a *Screen) botMutation(key string, t *botThread, cancel bool) {
	b := &a.bots
	r := b.detail.Peek()
	if b.target != key || t.pending.Peek() || !a.frame.Peek().botsAvailable() || r == nil || r.entry().Unavailable {
		return
	}
	bot, active := r.entry(), r.active()
	if bot.key() != key || cancel != active.working() || active.State == "cancelling" {
		return
	}
	text, revision := t.draft.current()
	prefix := ""
	if len(bot.Members) > 0 {
		prefix = "room_"
	}
	cmd := object{"id": bot.ID}
	if cancel {
		cmd["action"] = prefix + "cancel"
		cmd["taskId"] = active.TaskID
		cmd["turn"] = active.Turn
	} else {
		if text == "" {
			return
		}
		if len(text) > 3000 {
			t.failure.Set("Shorten your message before sending.")
			return
		}
		cmd["action"] = prefix + "send"
		cmd["text"] = text
		cmd["cursor"] = bot.Cursor
		if prefix == "" {
			cmd["revision"] = bot.Revision
		}
	}
	t.pending.Set(true)
	a.botCommand(cmd, func(result *botResult) {
		t.pending.Set(false)
		if result.OK {
			if !cancel {
				t.draft.clear(revision)
			}
			t.failure.Set("")
		} else {
			t.failure.Set(result.failure())
		}
		if b.mode.Peek() == "chat" && b.target == key && b.revision != "" {
			a.readChat()
		}
	})
}
