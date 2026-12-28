package agentui

import (
	"cmp"
	"fmt"
	"math"
	"reflect"
	"slices"
	"strings"
	"time"

	"github.com/egoist/mygo/ui"
)

type replyTarget struct {
	ref     reference
	title   *ui.Signal[string]
	preview string
}

type entry struct {
	key, updateID                       string
	at                                  float64
	thread, prompt, answer, state, note string
	presentation                        *presentation
	sources                             []source
	reply                               *remoteReply
	suggestion                          *proposal
	actions                             []replyAction
	live                                bool
}

type history struct {
	archive       map[string]entry
	items         *ui.Signal[[]entry]
	scroll        *ui.ScrollState
	limit         *ui.Signal[int]
	pendingAction *ui.Signal[string]
	liveKey       string
}

func newHistory() history {
	return history{archive: make(map[string]entry), items: ui.NewSignalFunc([]entry(nil), nil),
		scroll: ui.NewScrollState(), limit: ui.NewSignal(12), pendingAction: ui.NewSignal("")}
}

func (a *Screen) latest() { a.history.scroll.ScrollTo(0, math.MaxFloat32) }

func (a *Screen) openThread(id string) {
	if id == a.thread.Peek() {
		return
	}
	a.history.limit.Set(12)
	a.thread.Set(id)
	a.latest()
	switch {
	case id == "":
		a.focus.Set("conversation")
	case a.compactLink():
		a.focus.Set("compact-back")
	default:
		a.focus.Set("back")
	}
}

func (a *Screen) clearReply() {
	a.reply.Set(nil)
	a.openThread("")
	a.focus.Set("composer")
}

func (h *history) origin(ref reference) (entry, source, bool) {
	var found entry
	var src source
	for _, item := range h.archive {
		if item.updateID == "" || item.updateID != ref.MessageID {
			continue
		}
		for _, s := range item.sources {
			if s.Key == ref.SourceKey && s.Revision == ref.SourceRevision {
				if found.key != "" {
					return entry{}, source{}, false
				}
				found, src = item, s
			}
		}
	}
	return found, src, found.key != ""
}

func (h *history) canReply(ref reference) bool {
	if !ref.valid() {
		return false
	}
	_, _, ok := h.origin(ref)
	return ok
}

func (h *history) store(f *status, now float64, selected string) string {
	for _, item := range f.Conversation.Turns {
		if item.ID == "" {
			continue
		}
		key := "owner:" + item.ID
		old := h.archive[key]
		if old.reply != nil {
			continue
		}
		// A history replay may lag a live frame or lack its improved presentation.
		if old.live && (old.state == "idle" || old.state == "error" || item.State == "thinking" || item.State == "transcribing") {
			old.at = item.At
			if old.answer == item.Message && item.ReplyPresentation != nil {
				old.presentation = item.ReplyPresentation
			}
			h.archive[key] = old
			continue
		}
		h.archive[key] = entry{key: key, at: item.At, thread: item.ThreadID, prompt: item.Transcript,
			answer: item.Message, state: item.State, presentation: item.ReplyPresentation}
	}
	for _, r := range f.Remote.Replies {
		if r.ID == "" {
			continue
		}
		key := "owner:" + r.ID
		h.archive[key] = entry{key: key, at: r.At, prompt: r.Text, answer: r.Answer, thread: r.ThreadID, reply: &r}
	}
	titles := map[string]source{}
	for _, u := range slices.Backward(f.Remote.Messages) {
		if u.ID == "" || u.Text == "" {
			continue
		}
		key := "update:" + u.ID + "/"
		for _, src := range u.Sources {
			key += fmt.Sprintf("%q:%q/", src.Key, src.Revision)
			if src.ThreadID != "" && (src.SessionName != "" || src.TaskName != "") {
				titles[src.ThreadID] = src
			}
		}
		key += fmt.Sprintf("%v/%s", u.At, u.Text)
		at := u.At
		if at == 0 {
			at = h.archive[key].at
			if at == 0 {
				at = now
			}
		}
		if selected != "" {
			for i, was := range h.archive[key].sources {
				if was.ThreadID == selected {
					selected = u.Sources[i].ThreadID
					break
				}
			}
		}
		h.archive[key] = entry{key: key, updateID: u.ID, at: at, answer: first(u.SourceText, u.Text), presentation: u.ReplyPresentation, sources: u.Sources}
	}
	for key, item := range h.archive {
		if strings.HasPrefix(key, "private:") && !f.capabilities().Read {
			delete(h.archive, key)
			continue
		}
		if item.updateID == "" {
			continue
		}
		if len(item.sources) == 1 {
			src := item.sources[0]
			for _, ref := range f.Remote.SupersededMessages {
				if item.updateID == ref.MessageID && ref.SourceKey == src.Key && ref.SourceRevision == src.Revision {
					delete(h.archive, key)
				}
			}
		}
		for i, src := range item.sources {
			if title, ok := titles[src.ThreadID]; ok && (title.SessionName != src.SessionName || title.TaskName != src.TaskName) {
				item.sources = slices.Clone(item.sources)
				item.sources[i].SessionName = title.SessionName
				item.sources[i].TaskName = title.TaskName
				if _, exists := h.archive[key]; exists {
					h.archive[key] = item
				}
			}
		}
	}
	for _, n := range f.Notifications {
		key := "notice:" + n.ID
		if _, seen := h.archive[key]; !seen && n.ID != "" && n.Message != "" {
			h.archive[key] = entry{key: key, at: now, answer: n.Message}
		}
	}
	if f.State == "unavailable" || f.ProposalReply != nil || f.ReplyTo != nil || f.Transcript == "" && f.Message == "" {
		return selected
	}
	if f.State != "idle" && f.State != "error" && f.State != "thinking" {
		return selected
	}
	key := "owner:" + f.OwnerTurnID
	if f.OwnerOnly {
		// A private turn belongs to the local conversation. A public replay,
		// task thread or reply action must never bind to this row.
		if !f.capabilities().Read || !uuid.MatchString(f.OwnerTurnID) {
			return selected
		}
		key = "private:" + f.OwnerTurnID
	} else if f.OwnerTurnID == "" {
		prev := h.archive[h.liveKey]
		if prev.key != "" && (f.Transcript == prev.prompt || f.Transcript == "") && !(f.State == "thinking" && prev.state == "idle") {
			key = prev.key
		} else {
			key = fmt.Sprintf("owner:local:%.0f:%d", now, len(h.archive))
		}
	}
	if !f.OwnerOnly {
		h.liveKey = key
	}
	m := h.archive[key]
	if m.reply != nil || m.state == "idle" && f.State == "thinking" {
		return selected
	}
	if m.key == "" {
		m.key = key
		m.at = now
	}
	if f.Transcript != "" {
		m.prompt = f.Transcript
	}
	if f.ReplyPresentation != nil || f.Message != m.answer {
		m.presentation = f.ReplyPresentation
	}
	m.live = true
	m.answer = f.Message
	m.state = f.State
	h.archive[key] = m
	return selected
}

func inThread(rows []entry, thread string) []entry {
	if thread == "" {
		return rows
	}
	var filtered []entry
	for _, m := range rows {
		if m.thread == thread || slices.ContainsFunc(m.sources, func(src source) bool { return src.ThreadID == thread }) {
			filtered = append(filtered, m)
		}
	}
	return filtered
}

func (a *Screen) updateHistory(f *status) {
	h := &a.history
	now := float64(time.Now().UnixMilli())
	follow := h.scroll.MaxY()-h.scroll.Y() < 40
	a.thread.Set(h.store(f, now, a.thread.Peek()))
	if target := a.reply.Peek(); target != nil {
		if _, src, ok := h.origin(target.ref); !ok {
			a.notice.Set("Reply reference unavailable. Select a current task.")
		} else {
			target.title.Set(src.title())
		}
	}
	rows := make([]entry, 0, len(h.archive)+len(f.Proposals))
	for _, e := range h.archive {
		if e.reply != nil {
			if _, src, ok := h.origin(e.reply.ReplyTo); ok {
				e.thread = first(src.ThreadID, e.thread)
				if e.reply.SessionID != "" {
					e.sources = []source{src}
				}
			}
			e.note = map[string]string{"queued": "Queued for this session", "dispatching": "Sending to this session",
				"unknown": "Delivery unconfirmed. Check the session before retrying.", "failed": "Reply failed. Check the connection before retrying."}[e.reply.Status]
		}
		if e.state == "unconfirmed" {
			e.note = "Response not confirmed. Check before retrying."
		}
		rows = append(rows, e)
	}
	if f.connected() {
		for _, d := range f.Remote.Decisions {
			message := "Your input is needed"
			if d.Kind == "approval" {
				message = "Your approval is needed"
			}
			if d.Label != "" {
				message += " · " + d.Label
			}
			rows = append(rows, entry{key: "decision:" + d.ID, at: d.At, answer: message,
				thread: d.ThreadID, sources: []source{{ThreadID: d.ThreadID, TaskName: d.TaskName, SessionName: d.SessionName}}})
		}
	}
	rows = append(rows, a.suggestions.rows()...)
	if f.ready() && (f.ProposalReply != nil || !f.OwnerOnly) && f.ReplyTo == nil && len(f.ReplyActions) > 0 {
		id := f.ReplyActions[0].TargetTurnID
		key := "owner:" + first(id, f.OwnerTurnID)
		if id == "" && f.ProposalReply != nil {
			key = "proposal:" + f.ProposalReply.ID
		}
		index := slices.IndexFunc(rows, func(e entry) bool { return e.key == key })
		if index >= 0 {
			rows[index].actions = f.ReplyActions
		} else if id == "" && f.ProposalReply == nil {
			rows = append(rows, entry{key: "actions", at: now, actions: f.ReplyActions})
		}
	}
	if f.connected() && !slices.ContainsFunc(f.ReplyActions, func(action replyAction) bool { return action.ID == h.pendingAction.Peek() }) {
		h.pendingAction.Set("")
	}
	slices.SortFunc(rows, func(a, b entry) int {
		if n := cmp.Compare(a.at, b.at); n != 0 {
			return n
		}
		return cmp.Compare(a.key, b.key)
	})
	// Retain a bounded archive independently of the eight-turn status window.
	limits := map[string]int{"owner": 128, "private": 64, "update": 64, "notice": 64}
	for i := len(rows) - 1; i >= 0; i-- {
		kind, _, _ := strings.Cut(rows[i].key, ":")
		if _, bounded := limits[kind]; !bounded {
			continue
		}
		limits[kind]--
		if limits[kind] < 0 {
			delete(h.archive, rows[i].key)
			rows = slices.Delete(rows, i, i+1)
		}
	}
	if !reflect.DeepEqual(rows, h.items.Peek()) {
		if !follow {
			thread := a.thread.Peek()
			previous := inThread(h.items.Peek(), thread)
			if len(previous) > 0 {
				first := previous[max(0, len(previous)-h.limit.Peek())].key
				current := inThread(rows, thread)
				if i := slices.IndexFunc(current, func(m entry) bool { return m.key == first }); i >= 0 {
					h.limit.Set(max(h.limit.Peek(), len(current)-i))
				}
			}
		}
		h.items.Set(rows)
		if follow {
			a.latest()
		}
	}
}
