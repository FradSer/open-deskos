package agentui

import (
	"crypto/rand"
	"encoding/json"
	"fmt"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"time"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

type capabilities struct{ Read, Respond, Acknowledge bool }
type proposal struct {
	ID, RuleID, ActionID, Advice, NextStep, Confirmation, Status, CreatedAt, ScheduleExpiresAt, Result string
	Action, UI, Execution                                                                              object
	Offered, Presented                                                                                 bool
	SnoozedUntil                                                                                       int64
	Sources                                                                                            []struct{ Kind, Label, MessageID, ReadingID string }
	QuestionForm                                                                                       *questionForm
	Continuation                                                                                       *struct {
		ID, Label, Decision string
		Completed           bool
	}
}

type questionForm struct {
	Handle    string
	ExpiresAt int64
	Questions []struct {
		Header, Question string
		Options          []struct{ Label, Description, Value string }
	}
	Actions []struct {
		ID, Label, Command, Sent string
		NeedsAnswers             bool
	}
	Notice struct{ Caption, Detail string }
}

type proposalReply struct {
	state, message, validity string
	presentation             *presentation
	expires                  int64
}

type proposalState struct {
	at           float64
	confirmation *ui.Signal[bool]
	pending      *ui.Signal[string]
	notice       *ui.Signal[string]
	reply        *ui.Signal[*proposalReply]
	presented    time.Time
	attempts     int
	answers      map[string]*ui.Signal[string]
	submitted    map[string]*ui.Signal[bool]
	handle       string
}

type suggestions struct {
	visible           []proposal
	states            map[string]*proposalState
	status            *ui.Signal[string]
	visibilityBlocked bool
}

func newSuggestions() suggestions {
	return suggestions{states: map[string]*proposalState{}, status: ui.NewSignal("")}
}

func (p proposal) pending() bool {
	return p.Status == "pending" && p.Offered && p.SnoozedUntil <= time.Now().UnixMilli() &&
		(p.Continuation == nil || !p.Continuation.Completed)
}

func (p proposal) intent() bool {
	return p.Action == nil && p.QuestionForm == nil && strings.HasPrefix(p.RuleID, "intent-") &&
		uuid.MatchString(strings.TrimPrefix(p.RuleID, "intent-"))
}

func (p proposal) followup() string {
	if p.intent() && (p.Status == "expired" || p.pending()) && p.Continuation != nil && !p.Continuation.Completed && p.Continuation.Label != "" {
		return p.Continuation.Decision
	}
	return ""
}

func (p proposal) resultText() string {
	if receipt, _ := p.Execution["receipt"].(object); receipt["presentation"] == "conversation" {
		return ""
	}
	result := strings.TrimSpace(p.Result)
	if result != "" {
		if len(result) > 8192 || technical.MatchString(result) || (result[0] == '{' || result[0] == '[') && json.Valid([]byte(result)) {
			return "Result recorded"
		}
		return result
	}
	return map[string]string{"expired": "Expired", "ignored": "Ignored", "completed": "Completed", "executing": "In progress", "unknown": "Outcome not confirmed"}[p.Status]
}

func (g *suggestions) current(id string) *proposal {
	for i := range g.visible {
		if g.visible[i].ID == id {
			return &g.visible[i]
		}
	}
	return nil
}

func (g *suggestions) update(f *status) {
	caps := f.capabilities()
	if !caps.Read {
		g.visible = nil
		g.status.Set("")
		for id, state := range g.states {
			state.confirmation.Set(false)
			state.reply.Set(nil)
			state.answers = nil
			if state.pending.Peek() == "" && len(state.submitted) == 0 {
				delete(g.states, id)
			}
		}
		return
	}
	blocked := f.ProposalError != "" && !f.ProposalPartialFailure
	if g.visibilityBlocked && !blocked {
		for _, state := range g.states {
			state.presented = time.Time{}
			state.attempts = 0
		}
	}
	g.visibilityBlocked = blocked
	if f.Proposals != nil {
		var visible []proposal
		seen := make(map[string]bool)
		for _, p := range f.Proposals {
			if !uuid.MatchString(p.ID) || seen[p.ID] || p.Advice == "" {
				continue
			}
			seen[p.ID] = true
			old := g.current(p.ID)
			state := g.states[p.ID]
			if state == nil {
				at, err := time.Parse(time.RFC3339Nano, p.CreatedAt)
				if err != nil {
					at = time.Now()
				}
				state = &proposalState{at: float64(at.UnixMilli()), confirmation: ui.NewSignal(false),
					pending: ui.NewSignal(""), notice: ui.NewSignal(""), reply: ui.NewSignal[*proposalReply](nil),
					submitted: map[string]*ui.Signal[bool]{}}
				g.states[p.ID] = state
			}
			if !p.pending() || !caps.Respond || old == nil || old.ActionID != p.ActionID ||
				old.Confirmation != p.Confirmation || old.NextStep != p.NextStep || !reflect.DeepEqual(old.Action, p.Action) {
				state.confirmation.Set(false)
			}
			if p.QuestionForm != nil && (old == nil || !reflect.DeepEqual(p.QuestionForm, old.QuestionForm)) {
				if state.handle != p.QuestionForm.Handle {
					state.handle = p.QuestionForm.Handle
					state.submitted = map[string]*ui.Signal[bool]{}
					state.notice.Set("")
				}
				state.answers = map[string]*ui.Signal[string]{}
				for _, q := range p.QuestionForm.Questions {
					initial := ""
					if len(q.Options) == 1 {
						initial = q.Options[0].Value
					}
					state.answers[q.Header] = ui.NewSignal(initial)
				}
			}
			if p.Status != "pending" && p.Status != "executing" && p.followup() == "" || !p.Offered && p.SnoozedUntil > 0 {
				state.pending.Set("")
				state.notice.Set("")
			}
			if p.Status == "pending" && (!p.Offered || p.SnoozedUntil > time.Now().UnixMilli()) {
				continue
			}
			if p.intent() && (p.Status == "ignored" || p.Status == "expired" && p.Continuation == nil) {
				continue
			}
			visible = append(visible, p)
		}
		g.visible = visible
		for id, state := range g.states {
			if !seen[id] && state.pending.Peek() == "" && len(state.submitted) == 0 {
				delete(g.states, id)
			}
		}
	}
	note := ""
	for _, p := range g.visible {
		switch {
		case p.Status == "unknown":
			note = "Outcome not confirmed"
		case p.Status == "executing" && note == "":
			note = "In progress"
		case !caps.Respond && p.pending() && note == "":
			note = "Read-only preview"
		case p.pending() && p.Action == nil && p.QuestionForm == nil && len(p.Sources) == 0 && !p.intent() && !ownerStep(p.UI, p.NextStep, 1) && note == "":
			note = "No executable action"
		}
		if !caps.Respond {
			g.states[p.ID].confirmation.Set(false)
		}
	}
	g.status.Set(note)
	if f.OwnerOnly && f.ProposalReply != nil && g.current(f.ProposalReply.ID) != nil {
		r := f.ProposalReply
		state := g.states[r.ID]
		state.reply.Set(&proposalReply{state: f.State, message: f.Message, validity: r.ValidUntil, presentation: f.ReplyPresentation, expires: r.ExpiresAt})
		if f.ready() {
			state.pending.Set("")
			state.notice.Set("")
		}
	}
}

func (g *suggestions) caption() string { return g.status.Get() }

func (g *suggestions) rows() []entry {
	var rows []entry
	for _, p := range g.visible {
		rows = append(rows, entry{key: "proposal:" + p.ID, at: g.states[p.ID].at, suggestion: &p})
	}
	return rows
}

// Presence is different from delivery. A mounted, active conversation can
// announce a consumer. Only a measured frame may acknowledge visible advice.
func (a *Screen) consumer(feed ui.Element) {
	active, hidden := ui.Current().WindowActive(), ui.Current().WindowHidden()
	ui.Watch(func() bool {
		return !a.link.Get() && active.Get() && !hidden.Get() && a.frame.Get().capabilities().Read
	}, func(ready, _ bool) {
		if !ready {
			return
		}
		feed.Repaint()
		var id [16]byte
		rand.Read(id[:])
		id[6] = id[6]&15 | 64
		id[8] = id[8]&63 | 128
		session := fmt.Sprintf("%x-%x-%x-%x-%x", id[:4], id[4:6], id[6:8], id[8:10], id[10:])
		a.send("odk-personal-agent-consumer-ready", []any{session}, noop)
		ui.OnCleanup(func() { a.send("odk-personal-agent-consumer-ready", []any{nil}, noop) })
	})
}

func (a *Screen) observeAdvice(p proposal, st *proposalState, feed, advice ui.Element) {
	active, hidden := ui.Current().WindowActive(), ui.Current().WindowHidden()
	ui.AfterFrame(func() {
		f := a.frame.Peek()
		if !active.Peek() || hidden.Peek() || !p.pending() || p.Presented || !f.capabilities().Acknowledge ||
			f.ProposalError != "" && !f.ProposalPartialFailure || st.attempts >= 3 || time.Since(st.presented) < 5*time.Second {
			return
		}
		viewport, text := feed.Bounds(), advice.Bounds()
		overlap := text.Intersect(viewport)
		if overlap.Empty() || overlap.W < min(viewport.W, text.W)/2 || overlap.H < min(viewport.H, text.H)/2 {
			return
		}
		st.presented = time.Now()
		st.attempts++
		a.send("odk-personal-agent-proposal", []any{object{"type": "proposal_presented", "ids": []string{p.ID}}}, noop)
	})
}

func (a *Screen) canRespond(p proposal) bool {
	f := a.frame.Get()
	current := a.suggestions.current(p.ID)
	if a.blocked() || !f.capabilities().Respond || current == nil || !reflect.DeepEqual(*current, p) {
		return false
	}
	if p.ScheduleExpiresAt != "" {
		at, err := time.Parse(time.RFC3339Nano, p.ScheduleExpiresAt)
		if err != nil || !at.After(time.Now()) {
			return false
		}
	}
	return true
}

func (a *Screen) respond(p proposal, st *proposalState, decision string) {
	follow := decision != "" && decision == p.followup()
	if (!p.pending() && !follow) || !a.canRespond(p) || st.pending.Peek() != "" {
		return
	}
	request := object{"type": "proposal_respond", "id": p.ID, "decision": decision}
	if decision == "accept" {
		if !st.confirmation.Peek() || p.Action == nil || strings.TrimSpace(p.Confirmation) == "" {
			return
		}
		request["confirmation"] = p.Confirmation
	}
	st.confirmation.Set(false)
	st.pending.Set(decision)
	st.notice.Set("Waiting for result…")
	a.send("odk-personal-agent-proposal", []any{request}, func(value any, err error) {
		if a.suggestions.states[p.ID] != st || st.pending.Peek() != decision {
			return
		}
		if err == nil && receipt(value, "accepted") {
			return
		}
		data, _ := value.(object)
		if err == nil && data["accepted"] == false && (data["delivery"] == "refused" || data["delivery"] == nil && decision != "accept") {
			st.pending.Set("")
			st.notice.Set("Response was not sent.")
		} else {
			st.notice.Set(uncertain)
		}
	})
}

func ownerStep(node object, next string, depth int) bool {
	if depth > 8 {
		return false
	}
	if field(node, "type") == "OwnerStep" && field(node, "text") == next {
		return true
	}
	for _, child := range children(node) {
		if ownerStep(child, next, depth+1) {
			return true
		}
	}
	return false
}

func (a *Screen) suggestionView(p proposal, feed ui.Element) {
	st := a.suggestions.states[p.ID]
	if st == nil {
		return
	}
	if technical.MatchString(p.Advice) {
		ui.Text("This message is no longer available. Ask again.")
		return
	}
	advice := ui.Column().Style(stack).Children(func() { Prose(p.Advice) })
	a.observeAdvice(p, st, feed, advice)
	if p.QuestionForm != nil {
		a.questionView(p, st)
	} else {
		drawContent(p.UI, 1)
	}
	ui.DynamicOn(st.reply.Get, func(reply *proposalReply) {
		if reply == nil {
			return
		}
		expired := expiredAt(reply.expires)
		ui.Show(func() bool { return !expired.Get() }, func() {
			if reply.state == "thinking" {
				ui.Text("Working…").Role(ui.RoleStatus)
				return
			}
			body(reply.message, reply.presentation)
			if reply.validity != "" {
				ui.Text(reply.validity).Style(caption)
			}
		})
	})
	next := strings.TrimSpace(p.NextStep)
	if technical.MatchString(next) || len([]rune(next)) > 240 || strings.ContainsAny(next, "\r\n\t") {
		next = ""
	}
	if next != "" && p.Continuation == nil {
		ui.Show(func() bool {
			return !a.frame.Get().capabilities().Respond || p.Action != nil && !p.pending() ||
				p.Action == nil && (p.intent() || p.pending() && p.QuestionForm == nil && field(p.UI, "type") == "Suggestion" && ownerStep(p.UI, next, 1))
		}, func() { ui.Text(next).Style(s.FontSize(readingSize)) })
	}
	if result := p.resultText(); result != "" && p.followup() == "" && (p.Continuation == nil || !p.Continuation.Completed) {
		ui.Text(result).Style(caption).Role(ui.RoleStatus)
	}
	if follow := p.followup(); follow != "" {
		ui.Show(func() bool { return a.frame.Get().capabilities().Respond }, func() {
			ui.PrimaryButton(p.Continuation.Label).Style(control, s.MaxWidth(s.Fill)).
				Disabled(func() bool { return st.pending.Get() != "" || a.blocked() }).
				OnClick(func() { a.respond(p, st, follow) })
		})
	}
	ui.Show(func() bool { return st.notice.Get() != "" }, func() { ui.Text(st.notice).Style(caption).Role(ui.RoleStatus) })
	if !p.pending() {
		return
	}
	enabled := func() bool { return a.frame.Get().capabilities().Respond }
	ui.Show(enabled, func() {
		pending := func() bool { return st.pending.Get() != "" || a.blocked() }
		response := func(label, decision string) ui.Element {
			return ui.Button(label).Style(control).Disabled(pending).OnClick(func() { a.respond(p, st, decision) })
		}
		ui.Row().Style(row, s.Wrap(true)).Children(func() {
			if p.Action != nil && strings.TrimSpace(p.Confirmation) != "" {
				ui.Show(st.confirmation, func() {
					ui.PrimaryButton(p.Confirmation).Style(control, s.MaxWidth(s.Fill)).Disabled(pending).FocusBind(a.focus, "confirm-"+p.ID).
						OnClick(func() { a.respond(p, st, "accept") })
					ui.Button("Cancel").Style(control).OnClick(func() { st.confirmation.Set(false); a.focus.Set("review-" + p.ID) })
				}, func() {
					ui.PrimaryButton(first(next, "Run action")).Style(control, s.MaxWidth(s.Fill)).Disabled(pending).FocusBind(a.focus, "review-"+p.ID).
						OnClick(func() {
							if a.canRespond(p) && p.pending() {
								st.confirmation.Set(true)
								a.focus.Set("confirm-" + p.ID)
							}
						})
					response("Later", "snooze")
				})
				return
			}
			if p.Action == nil {
				for _, src := range p.Sources {
					if src.Kind != "gmail" || src.MessageID == "" {
						continue
					}
					ui.Button("Open Gmail message").Style(control).Disabled(pending).OnClick(func() {
						if !a.canRespond(p) || !p.pending() {
							return
						}
						a.send("odk-personal-agent-gmail-open", []any{p.ID, src.MessageID}, func(value any, err error) {
							if a.suggestions.states[p.ID] == st && (err != nil || value != true) {
								st.notice.Set("Gmail could not be opened.")
							}
						})
					})
					break
				}
			}
			response("Later", "snooze")
			if p.intent() || len(p.Sources) > 0 {
				response("Ignore", "ignore")
			}
			if p.intent() {
				response("Pause reminder", "mute")
			}
		})
	})
}

var handlePattern = regexp.MustCompile("^[A-Za-z0-9-]{1,80}$")

// Choice labels are presentation only. The current host-projected command
// and the handles of its own listed choices form the entire answer.
func (a *Screen) questionView(p proposal, st *proposalState) {
	form := p.QuestionForm
	if !handlePattern.MatchString(form.Handle) {
		return
	}
	expired := expiredAt(form.ExpiresAt)
	ui.Show(func() bool { return !expired.Get() && p.pending() }, func() {
		drawContent(p.UI, 1)
		if form.Notice.Detail != "" {
			ui.Text(form.Notice.Detail).Style(caption)
		}
		if form.Notice.Caption != "" {
			ui.Text(form.Notice.Caption).Style(caption).Role(ui.RoleStatus)
		}
		ui.Show(func() bool { return a.frame.Get().capabilities().Respond }, func() {
			for _, q := range form.Questions {
				values := []string{""}
				names := map[string]string{"": q.Question}
				for _, o := range q.Options {
					if !handlePattern.MatchString(o.Value) {
						continue
					}
					values = append(values, o.Value)
					names[o.Value] = o.Label
					if o.Description != "" {
						names[o.Value] += " — " + o.Description
					}
				}
				chosen := st.answers[q.Header]
				if chosen == nil {
					continue
				}
				ui.Text(q.Header).Style(caption)
				ui.SelectNamed(chosen, values, func(v string) string { return names[v] }).
					Label(q.Header).Style(control, s.MaxWidth(s.Fill)).Disabled(func() bool { return !a.frame.Get().capabilities().Respond || st.pending.Get() != "" })
			}
		})
	})
	for _, op := range form.Actions {
		if op.Command == "" || op.Label == "" || op.ID == "" {
			continue
		}
		key := form.Handle + ":" + op.ID
		sent := st.submitted[key]
		if sent == nil {
			sent = ui.NewSignal(false)
		}
		disabled := func() bool {
			if !a.frame.Get().capabilities().Respond || a.textBlocked() || sent.Get() || st.pending.Get() != "" {
				return true
			}
			if !op.NeedsAnswers {
				return false
			}
			if expired.Get() || !p.pending() {
				return true
			}
			for _, q := range form.Questions {
				value := st.answers[q.Header]
				if value == nil || value.Get() == "" {
					return true
				}
			}
			return false
		}
		ui.Show(func() bool {
			return a.frame.Get().capabilities().Respond && (!op.NeedsAnswers || !expired.Get() && p.pending())
		}, func() {
			ui.Button(op.Label).Style(control).Disabled(disabled).OnClick(func() {
				if disabled() || !a.canRespond(p) || st.submitted[key] != nil {
					return
				}
				parts := []string{op.Command, form.Handle}
				if op.NeedsAnswers {
					if form.ExpiresAt <= time.Now().UnixMilli() {
						return
					}
					for _, q := range form.Questions {
						v := st.answers[q.Header].Peek()
						if !handlePattern.MatchString(v) || !slices.ContainsFunc(q.Options, func(o struct{ Label, Description, Value string }) bool { return o.Value == v }) {
							return
						}
						parts = append(parts, v)
					}
				}
				st.submitted[key] = sent
				sent.Set(true)
				st.notice.Set("Sending request…")
				a.send("odk-personal-agent-text", []any{strings.Join(parts, " ")}, func(value any, err error) {
					if a.suggestions.states[p.ID] != st || st.handle != form.Handle || st.submitted[key] != sent {
						return
					}
					data, _ := value.(object)
					if err == nil && receipt(value, "accepted") {
						st.notice.Set(op.Sent)
					} else if err == nil && data["delivery"] == "refused" {
						delete(st.submitted, key)
						sent.Set(false)
						st.notice.Set("Response was not sent.")
					} else {
						st.notice.Set(uncertain)
					}
				})
			})
		})
	}
}
