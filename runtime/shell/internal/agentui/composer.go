package agentui

import (
	"math"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/FradSer/open-deskos/runtime/shell/assets"
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// Acknowledging an earlier send must not erase subsequent editing, even
// when the new draft happens to be another copy of the same text.
type draft struct {
	value    *ui.Signal[string]
	observed string
	revision uint64
}

func newDraft() draft { return draft{value: ui.NewSignal("")} }
func (d *draft) changed(text, _ string) {
	if d.observed != text {
		d.revision++
		d.observed = text
	}
}
func (d *draft) current() (string, uint64) {
	text := d.value.Peek()
	d.changed(text, "")
	return strings.TrimSpace(text), d.revision
}
func (d *draft) clear(revision uint64) {
	if _, current := d.current(); current == revision {
		d.value.Set("")
	}
}

type submission struct {
	text, previousOwner string
	reply               *replyTarget
	prior               map[string]bool
	observed            bool
	// Keep the submission identity stable when a disconnect precedes its receipt.
	uncertain ui.Signal[bool]
}

func (r *submission) complete(f *status) bool {
	if r.reply != nil {
		for _, item := range f.Remote.Replies {
			if !r.prior[item.ID] && item.Text == r.text && item.ReplyTo == r.reply.ref && f.ready() &&
				slices.Contains([]string{"delivered", "answered", "failed"}, item.Status) {
				return true
			}
		}
	}
	for _, item := range f.Conversation.Turns {
		if !r.prior[item.ID] && item.Transcript == r.text && (item.State == "idle" || item.State == "error") &&
			(r.reply == nil && item.ReplyTo == nil || r.reply != nil && item.ReplyTo != nil && *item.ReplyTo == r.reply.ref) {
			return true
		}
	}
	// A failed save can leave only the live terminal status, without a
	// matching history turn or remote receipt. Keep its source binding.
	if r.reply != nil && (!uuid.MatchString(f.OwnerTurnID) || r.prior[f.OwnerTurnID] || f.ReplyTo == nil || *f.ReplyTo != r.reply.ref) {
		return false
	}
	if f.Transcript != r.text || (f.OwnerTurnID != "" && f.OwnerTurnID == r.previousOwner) {
		return false
	}
	if f.State == "thinking" || f.State == "transcribing" {
		r.observed = true
	}
	return f.ready() && (r.observed || f.OwnerTurnID != "")
}

const (
	uncertain = "Delivery is unconfirmed. Check before resending."
	offline   = "Connection unavailable. Your draft is kept."
)

var voiceErrors = map[string]string{
	"microphone": "Microphone unavailable.", "timeout": "Recording timed out.",
	"unavailable": "Recording connection lost.", "protocol": "Recording transfer failed.",
	"invalid_audio": "Recording audio is invalid.", "cleanup": "Recording cleanup failed.",
}

func (a *Screen) voiceAvailable() bool { return !a.link.Get() && !a.frame.Get().textOnly() }
func (a *Screen) Recording() bool      { return !a.link.Get() && a.frame.Get().localRecording() }

func (a *Screen) applyInputStatus(prior, f *status) {
	if !a.voiceAvailable() {
		a.keyboard.Set(true)
	}
	if req := a.submission.Peek(); req != nil {
		if req.complete(f) {
			a.submission.Set(nil)
		} else if !f.connected() {
			req.uncertain.Set(true)
		}
	}
	if prior.OwnerTurnID != f.OwnerTurnID || !f.StopInput {
		a.stopRequest.Set("")
	}
	if f.State != prior.State || !f.connected() {
		a.voiceCommand.Set("")
	}
	if a.Recording() && !prior.localRecording() {
		if f.CancelInput {
			a.focus.Set("cancel")
		} else {
			a.focus.Set("submit-voice")
		}
	} else if !a.link.Peek() && prior.localRecording() && !f.localRecording() {
		if a.keyboard.Peek() {
			a.focus.Set("composer")
		} else {
			a.focus.Set("mic")
		}
	}
	switch {
	case a.submission.Peek() != nil && a.submission.Peek().uncertain.Peek():
		a.notice.Set(uncertain)
	case a.link.Peek() && f.State == "unavailable" && f.NeedsLocalNetwork:
		a.notice.Set("Allow local network access. Check Settings if blocked.")
	case f.State == "unavailable":
		a.notice.Set(offline)
	case f.VoiceFailure == "busy":
		a.notice.Set("Personal Agent is busy. Retry when it is idle.")
	case f.VoiceFailure == "configuration":
		a.notice.Set("Pi configuration is active. Retry when it closes.")
	case f.VoiceFailure == "unavailable" && f.State == "idle":
		a.notice.Set(voiceErrors["unavailable"])
	case f.State == "error" && f.ProposalReply == nil:
		a.notice.Set(first(voiceErrors[f.VoiceFailure], f.Message, "Request failed."))
	case f.TextInput != nil && !*f.TextInput && f.ready():
		a.notice.Set("Text input unavailable.")
	default:
		a.notice.Set("")
	}
}

func (a *Screen) blocked() bool {
	if cfg := a.config.Get(); cfg != nil && (cfg.pending.Get() || cfg.mode == "/login" && activeLogin(cfg.snapshot.Get())) {
		return true
	}
	f := a.frame.Get()
	return !f.ready() || f.VoiceFailure == "cleanup" || a.voiceCommand.Get() != "" || a.submission.Get() != nil
}

func (a *Screen) textBlocked() bool {
	f := a.frame.Get()
	return a.blocked() || f.TextInput != nil && !*f.TextInput || a.reply.Get() != nil && !f.replyEnabled()
}

func (a *Screen) submit() {
	text, revision := a.composer.current()
	if text == "" || !a.keyboard.Peek() || a.textBlocked() {
		return
	}
	if len(text) > 3000 {
		a.notice.Set("Message is too long. Shorten it before sending.")
		return
	}
	if slices.Contains(commands, text) {
		if a.link.Peek() {
			a.notice.Set("Open Pi configuration on the desk.")
			return
		}
		if a.openConfig(text) {
			a.composer.clear(revision)
		}
		return
	}
	f := a.frame.Peek()
	args := []any{text}
	target := a.reply.Peek()
	if target != nil {
		if !a.history.canReply(target.ref) {
			a.notice.Set("Reply reference unavailable. Select a current task.")
			return
		}
		args = append(args, target.ref.wire())
	} else {
		a.openThread("")
	}
	req := &submission{text: text, previousOwner: f.OwnerTurnID, reply: target, prior: make(map[string]bool)}
	for _, item := range f.Conversation.Turns {
		req.prior[item.ID] = true
	}
	for _, item := range f.Remote.Replies {
		req.prior[item.ID] = true
	}
	a.notice.Set("")
	a.submission.Set(req)
	a.latest()
	a.send("odk-personal-agent-text", args, func(value any, err error) {
		if err == nil && receipt(value, "accepted") {
			if a.reply.Peek() == target {
				a.composer.clear(revision)
				a.reply.Set(nil)
			}
			return
		}
		if a.submission.Peek() != req {
			return
		}
		data, _ := value.(object)
		if err == nil && data["delivery"] == "refused" {
			a.submission.Set(nil)
			a.notice.Set("Message was not sent. You can edit and send again.")
		} else {
			req.uncertain.Set(true)
			a.notice.Set(uncertain)
		}
	})
}

// Mic handles local and Remote intents identically. Neither button nor
// channel repeats a request while a recording transition is outstanding.
func (a *Screen) Mic() {
	f := a.frame.Peek()
	if !a.voiceAvailable() || a.voiceCommand.Peek() != "" || (f.State != "recording" && a.blocked()) {
		return
	}
	mode := "start"
	if f.State == "recording" {
		mode = "send"
	}
	a.voiceRevision++
	revision := a.voiceRevision
	a.voiceCommand.Set(mode)
	a.notice.Set("")
	a.send("odk-personal-agent-toggle", nil, func(value any, err error) {
		if revision != a.voiceRevision || a.voiceCommand.Peek() != mode || err == nil && receipt(value, "accepted") {
			return
		}
		data, _ := value.(object)
		if mode == "send" && err == nil && data["accepted"] == false {
			a.voiceCommand.Set("")
			a.notice.Set("Recording is still active. Send again or cancel it.")
		} else if mode == "send" {
			a.notice.Set("Recording submission not confirmed.")
		} else {
			a.voiceCommand.Set("")
			a.notice.Set(voiceErrors["microphone"])
		}
	})
}

func (a *Screen) cancelVoice() {
	f := a.frame.Peek()
	if !a.Recording() || !f.CancelInput || a.voiceCommand.Peek() != "" {
		return
	}
	a.voiceRevision++
	revision := a.voiceRevision
	a.voiceCommand.Set("cancel")
	a.send("odk-personal-agent-cancel", nil, func(value any, err error) {
		if revision != a.voiceRevision || a.voiceCommand.Peek() != "cancel" || err == nil && receipt(value, "accepted") {
			return
		}
		data, _ := value.(object)
		if err == nil && data["accepted"] == false {
			a.voiceCommand.Set("")
			a.notice.Set("Recording is still active. Cancel again or send it.")
		} else {
			a.notice.Set("Recording cancellation not confirmed.")
		}
	})
}

func (a *Screen) stoppable() string {
	f := a.frame.Get()
	if f.State == "thinking" && f.StopInput && !f.OwnerOnly && f.ReplyTo == nil &&
		uuid.MatchString(f.OwnerTurnID) && a.reply.Get() == nil && a.thread.Get() == "" {
		return f.OwnerTurnID
	}
	return ""
}

func (a *Screen) stop(id string) {
	if id == "" || id != a.stoppable() || a.stopRequest.Peek() != "" {
		return
	}
	a.stopRequest.Set(id)
	a.send("odk-personal-agent-stop-turn", []any{id}, func(value any, err error) {
		if a.stopRequest.Peek() != id || err == nil && receipt(value, "sent") {
			return
		}
		data, _ := value.(object)
		if err == nil && data["sent"] == false {
			a.stopRequest.Set("")
			a.notice.Set("Stop request was not sent.")
		} else {
			a.notice.Set("Stop request unconfirmed.")
		}
	})
}

func messageField(d *draft, send func()) *ui.TextAreaElement {
	field := ui.TextArea(d.value).Lines(1, 4).Placeholder("Message…").OnSubmit(send).
		OnTextKey(func(k ui.TextKey) bool {
			if k.Key != ui.KeyEnter || k.Mods != 0 {
				return false
			}
			send()
			return true
		})
	end := utf8.RuneCountInString(d.value.Peek())
	field.SetTextSelection(end, end)
	// MyGo reveals the caret on edits, but shrinking a multiline field does
	// not move the caret. Setting a selection would commit an active IME.
	ui.Watch(field.Size().Get, func(size, old ui.Size) {
		if (size.Width >= old.Width && size.Height >= old.Height) || !field.Focused() {
			return
		}
		start, end := field.TextSelection()
		if start != end {
			return
		}
		if end == utf8.RuneCountInString(d.value.Peek()) {
			field.ScrollTo(0, math.MaxFloat32)
		} else if !field.Composing() {
			field.SetTextSelection(start, end)
		}
	})
	// Center one native line in the 44-unit touch target. Larger text
	// expands the field without changing the system font size.
	field.Style(fill, s.MinHeight(44), s.PaddingY(10),
		s.LineHeight(func() float32 { return 22 / min(16, ui.Current().Theme().Rem(1)) }),
		s.MaxHeight(func() float32 {
			if availableHeight() < 460 {
				return 64
			}
			return 112
		}))
	return field
}

func (a *Screen) composerDetails() {
	ui.Show(func() bool { return a.reply.Get() != nil }, func() {
		ui.Row().Style(row).Label("Reply reference").Children(func() {
			ui.Column().Style(fill, s.Gap(2)).Children(func() {
				ui.Text(func() string {
					if target := a.reply.Get(); target != nil {
						return "Reply to " + target.title.Get()
					}
					return ""
				}).Style(s.MaxLines(1))
				ui.Show(roomForDetails, func() {
					ui.Text(func() string {
						if target := a.reply.Get(); target != nil {
							return target.preview
						}
						return ""
					}).Style(caption, s.MaxLines(1))
				})
			})
			ui.Show(roomForDetails, func() {
				ui.Button("Cancel reply").Style(control).OnClick(a.clearReply).
					Disabled(func() bool { return a.submission.Get() != nil })
			}, a.compactCancel)
		})
	})
	ui.Show(func() bool { return a.notice.Get() != "" }, func() {
		notice := ui.Row().Style(row)
		notice.Children(func() {
			ui.Text(a.notice).Style(fill, assets.CustomStyle(s.FontSize(14)), s.MaxLines(4)).Role(ui.RoleStatus).Tooltip(a.notice)
			a.checkButton(roomForActions(notice))
		})
	})
}

func (a *Screen) compactCancel() {
	a.iconButton("x", "Cancel", "Cancel reply", false, a.clearReply).
		Disabled(func() bool { return a.submission.Get() != nil })
}

// Keep the focused button mounted when only its label needs to change.
func (a *Screen) checkButton(full func() bool) {
	connect := func() bool {
		f := a.frame.Get()
		return a.link.Get() && f.State == "unavailable" && f.NeedsLocalNetwork
	}
	label := func() string {
		if connect() {
			return "Connect"
		}
		return "Check status"
	}
	check := func() {
		if connect() {
			a.send("odk-personal-agent-connect", nil, func(any, error) {})
			return
		}
		a.checkStatus()
	}
	ui.Button("").Style(control, assets.CustomStyle(s.PaddingX(8))).Label(label).Tooltip(label).OnClick(check).Children(func() {
		ui.Show(full, func() { ui.Text(label).Style(s.SingleLine(true)) }, func() {
			ui.DynamicOn(connect, func(needsAccess bool) {
				icon, text := "refresh", "Check"
				if needsAccess {
					icon, text = "wifi", "Connect"
				}
				if a.Icon != nil {
					a.Icon(icon)
				} else {
					ui.Text(text)
				}
			})
		})
	})
}

func (a *Screen) compactActions() {
	a.threadBack("compact-back")
	ui.Show(func() bool { return a.reply.Get() != nil }, a.compactCancel)
	ui.Show(func() bool { return a.notice.Get() != "" }, func() { a.checkButton(func() bool { return false }) })
}

func (a *Screen) composerView() {
	ui.Show(func() bool { return !a.compactLink() }, a.composerDetails)
	ui.Show(func() bool { return !a.link.Get() && a.keyboard.Get() && !a.Recording() }, a.commandMenu)
	ui.Row().Style(row, s.NoShrink(true)).Children(func() {
		ui.Show(a.compactLink, a.compactActions)
		ui.Show(a.Recording, func() {
			waiting := func() bool { return a.voiceCommand.Get() != "" }
			a.iconButton("x", "Cancel", "Cancel recording", false, a.cancelVoice).
				Disabled(func() bool { return !a.frame.Get().CancelInput || waiting() }).FocusBind(a.focus, "cancel")
			ui.Meter(func() float64 { return max(0, min(1, a.frame.Get().Level)) }, 0, 1, nil).
				Label("Microphone input level").Style(fill, assets.CustomStyle(s.Height(12)))
			a.iconButton("arrow-up", "Send", "Send voice request", true, a.Mic).Disabled(waiting).FocusBind(a.focus, "submit-voice")
		}, func() {
			ui.Show(a.keyboard, func() {
				ui.Show(a.voiceAvailable, func() {
					a.iconButton("microphone", "Mic", "Start voice request", false, a.Mic).Disabled(a.blocked).FocusBind(a.focus, "mic")
				})
				messageField(&a.composer, a.submit).Label(func() string { return "Message " + a.name.Get() }).FocusBind(a.focus, "composer")
			}, func() {
				a.iconButton("keyboard", "Type", "Switch to keyboard input", false, func() { a.keyboard.Set(true); a.focus.Set("composer") })
				ui.Button("Tap to talk").Label("Start voice request").Style(fill, control).
					OnClick(a.Mic).Disabled(a.blocked).FocusBind(a.focus, "mic")
			})
			ui.DynamicOn(a.stoppable, func(turnID string) {
				if turnID != "" {
					a.iconButton("player-stop", "Stop", "Stop response", false, func() { a.stop(turnID) }).
						Disabled(func() bool { return a.stopRequest.Get() == turnID })
				} else {
					ui.Show(a.keyboard, func() {
						a.iconButton("arrow-up", "Send", "Send message", true, a.submit).
							Disabled(func() bool { return strings.TrimSpace(a.composer.value.Get()) == "" || a.textBlocked() })
					})
				}
			})
		})
	})
}
