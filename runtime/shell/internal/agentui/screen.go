package agentui

import (
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/FradSer/open-deskos/runtime/shell/assets"
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// Screen keeps conversation state outside the view so switching pages or
// themes never clears a draft. Status and send callbacks run on the UI thread.
type Screen struct {
	Icon   func(name string)
	Avatar func(phase string)

	send                      func(string, []any, func(any, error))
	frame                     *ui.Signal[*status]
	name, focus, reaction     *ui.Signal[string]
	link, keyboard            *ui.Signal[bool]
	composer                  draft
	notice                    *ui.Signal[string]
	submission                *ui.Signal[*submission]
	voiceCommand, stopRequest *ui.Signal[string]
	reply                     *ui.Signal[*replyTarget]
	thread                    *ui.Signal[string]
	history                   history
	suggestions               suggestions
	bots                      bots
	config                    *ui.Signal[*config]
	revision, voiceRevision   uint64
	mounted                   *ui.Context
}

func New(send func(method string, args []any, done func(any, error))) *Screen {
	if send == nil {
		send = func(_ string, _ []any, done func(any, error)) { done(nil, errors.New("agent unavailable")) }
	}
	return &Screen{
		send: send, frame: ui.NewSignal(&status{State: "connecting"}),
		name: ui.NewSignal("Personal Agent"), focus: ui.NewSignal(""), reaction: ui.NewSignal(""),
		link: ui.NewSignal(false), keyboard: ui.NewSignal(false),
		composer: newDraft(), notice: ui.NewSignal(""), submission: ui.NewSignal[*submission](nil),
		voiceCommand: ui.NewSignal(""), stopRequest: ui.NewSignal(""),
		reply: ui.NewSignal[*replyTarget](nil), thread: ui.NewSignal(""),
		history: newHistory(), suggestions: newSuggestions(), bots: newBots(), config: ui.NewSignal[*config](nil),
	}
}

func (a *Screen) Name(name string) {
	if name = strings.TrimSpace(name); name != "" {
		a.name.Set(name)
	}
}

// UseDisplayLink limits the conversation to status, text and task replies.
func (a *Screen) UseDisplayLink() {
	a.link.Set(true)
	a.keyboard.Set(true)
}

// Status accepts the bounded public projection emitted by the resident client.
// A broken frame revokes actions while keeping prior messages readable.
func (a *Screen) Status(data any) {
	f := new(status)
	if !decode(data, f) || !slices.Contains([]string{"starting", "sending", "recording", "transcribing", "thinking", "idle", "error", "unavailable"}, f.State) {
		f = &status{State: "unavailable"}
	}
	prior := a.frame.Peek()
	if f.Proposals == nil && f.ProposalCapabilities == nil && f.connected() {
		f.ProposalCapabilities = prior.ProposalCapabilities
	}
	if a.link.Peek() {
		f.StopInput = false
		f.Agents.BotRevision = ""
		f.ReplyActions = nil
		f.ProposalCapabilities = &capabilities{Read: f.capabilities().Read}
	}
	a.revision++
	a.frame.Set(f)
	a.applyInputStatus(prior, f)
	a.suggestions.update(f)
	a.updateHistory(f)
	a.updateBots(f)
	if !f.connected() {
		a.closeConfig(false)
	}
	if a.mounted != nil && prior.connected() && f.State == "idle" {
		if !prior.ready() && f.Message != "" && (prior.OwnerTurnID == "" || prior.OwnerTurnID == f.OwnerTurnID) {
			a.reaction.Set("complete")
		} else if len(f.Notifications) > 0 && (len(prior.Notifications) == 0 || f.Notifications[0].ID != prior.Notifications[0].ID) ||
			len(f.Remote.Messages) > 0 && (len(prior.Remote.Messages) == 0 || f.Remote.Messages[0].ID != prior.Remote.Messages[0].ID) {
			a.reaction.Set("notification")
		}
	} else {
		a.reaction.Set("")
	}
}

// Back consumes navigation only while a local action can handle it.
// HasConversationBack reports the nested views available to a linked display.
func (a *Screen) HasConversationBack() bool {
	return a.thread.Get() != "" || a.reply.Get() != nil && a.submission.Get() == nil
}

func (a *Screen) Back() bool {
	switch {
	case a.Recording() && a.frame.Peek().CancelInput:
		a.cancelVoice()
	case a.bots.mode.Peek() != "":
		a.backBots()
	case a.config.Peek() != nil:
		a.closeConfig(true)
	case a.reply.Peek() != nil && a.submission.Peek() == nil:
		a.clearReply()
	case a.thread.Peek() != "":
		a.openThread("")
	default:
		return false
	}
	return true
}

func (a *Screen) checkStatus() {
	revision := a.revision
	a.send("odk-personal-agent-status", nil, func(value any, err error) {
		if revision != a.revision {
			return
		}
		if err != nil {
			value = nil
		}
		a.Status(value)
	})
}

var (
	control = s.Of(s.MinHeight(44), s.MinWidth(44), assets.CustomStyle(s.FontSize(15)))
	row     = s.Of(s.Align(s.Center), s.Gap(8), s.MinWidth(0))
	fill    = s.Of(s.Grow(1), s.MinWidth(0), s.MinHeight(0))
	stack   = s.Of(s.Align(s.Stretch), s.Gap(8), s.MinWidth(0))
	caption = s.Of(s.TextColor(s.Palette.TextMuted), assets.CustomStyle(s.FontSize(14)))
	heading = s.Of(s.FontWeight(s.Semibold), assets.CustomStyle(s.FontWeight(s.Regular), s.FontSize(18)))
)

func (a *Screen) iconButton(icon, fallback, label string, primary bool, click func()) ui.Element {
	text := fallback
	if a.Icon != nil {
		text = ""
	}
	var button ui.Element
	if primary {
		button = ui.PrimaryButton(text)
	} else {
		button = ui.Button(text)
	}
	button.Style(control, assets.CustomStyle(s.Padding(8))).Label(label).Tooltip(label).OnClick(click)
	if a.Icon != nil {
		button.Children(func() { a.Icon(icon) })
	}
	return button
}

func (a *Screen) phase() string {
	phase := a.frame.Get().phase()
	if phase != "idle" {
		return phase
	}
	if a.voiceCommand.Get() != "" {
		return "preparing"
	}
	if req := a.submission.Get(); req != nil {
		if req.uncertain.Get() {
			return "error"
		}
		return "sending"
	}
	if r := a.reaction.Get(); r != "" {
		return r
	}
	if a.focus.Get() == "composer" {
		return "attentive"
	}
	return phase
}

func (a *Screen) caption() string {
	f := a.frame.Get()
	if f.State == "idle" {
		if a.voiceCommand.Get() != "" {
			return "Starting…"
		}
		if req := a.submission.Get(); req != nil {
			if req.uncertain.Get() {
				return "Delivery not confirmed"
			}
			return "Sending…"
		}
		if text := a.suggestions.caption(); text != "" && f.ProposalError == "" {
			return text
		}
	}
	return f.caption()
}

// Android can either resize the window or reserve insets for the keyboard.
func availableHeight() float32 {
	c := ui.Current()
	insets := c.SafeArea().Get()
	return c.Size().Get().Height - insets.Top - insets.Bottom
}

// Reserve the height for controls and wrapped commands on short displays.
func roomForDetails() bool {
	return availableHeight() >= ui.Current().Theme().Rem(18)
}

// A wide desktop can still give the Agent a narrow pane.
func roomForActions(row ui.Element) func() bool {
	size := row.Size()
	return func() bool {
		w := size.Get().Width
		return roomForDetails() && (w == 0 || w >= ui.Current().Theme().Rem(18))
	}
}

func (a *Screen) compactLink() bool {
	return a.link.Get() && availableHeight() < 360
}

func (a *Screen) compactHeader() {
	ui.Text(func() string {
		if notice := a.notice.Get(); notice != "" {
			return notice
		}
		title := a.name.Get()
		if reply := a.reply.Get(); reply != nil {
			title = "Reply to " + reply.title.Get()
		}
		if status := a.caption(); status != "" {
			return title + " · " + status
		}
		return title
	}).Role(ui.RoleStatus).Style(caption, s.NoShrink(true), s.MaxLines(1), s.Ellipsis("…"), s.TextAlign(s.Center))
}

func (a *Screen) threadBack(target string) {
	ui.Show(func() bool { return a.thread.Get() != "" && a.reply.Get() == nil }, func() {
		a.iconButton("chevron-left", "Back", "Back to conversation", false, func() { a.openThread("") }).FocusBind(a.focus, target)
	})
}

func (a *Screen) header() {
	header := ui.Row().Style(row, s.Justify(s.Center), s.NoShrink(true))
	side := s.When(roomForActions(header), s.MinWidth(56))
	header.Children(func() {
		ui.Box().Style(side, s.Align(s.Start)).Children(func() { a.threadBack("back") })
		ui.Column().Style(fill, s.Align(s.Center), s.Gap(4)).Children(func() {
			if a.Avatar != nil {
				ui.Show(roomForDetails, func() {
					ui.DynamicOn(a.phase, func(phase string) { a.Avatar(phase) })
				})
			}
			ui.Column().Style(s.MaxWidth(s.Fill), s.MinHeight(44), s.Justify(s.Center), s.Align(s.Center), s.Gap(2),
				assets.CustomStyle(s.Padding(4, 8), s.Background(s.Palette.Surface), s.BorderWidth(1), s.BorderColor(s.Palette.Border)),
				s.Radius(func() float32 { return ui.Current().Theme().Radius })).Children(func() {
				ui.Text(a.name).Role(ui.RoleHeading).Level(1).Style(heading, s.TextAlign(s.Center), s.MaxLines(1))
				state := ui.NewMemo(a.caption)
				ui.Show(func() bool {
					text := state.Get()
					return text != "" && (roomForDetails() || !strings.HasPrefix(a.notice.Get(), text))
				}, func() {
					ui.Text(state).Role(ui.RoleStatus).Style(caption, s.TextAlign(s.Center), s.MaxLines(2))
				})
			})
		})
		ui.Box().Style(side, s.Align(s.End)).Children(func() {
			ui.Show(func() bool { f := a.frame.Get(); return f.botsAvailable() && f.State != "recording" }, func() {
				ui.Button("Bots").Style(control, assets.CustomStyle(s.PaddingX(8))).Label(func() string {
					if a.bots.unread.Get() > 0 {
						return "Bots · New result"
					}
					return "Bots"
				}).OnClick(func() { a.botsPage("list", "") }).FocusBind(a.focus, "bots")
				ui.Show(func() bool { return a.bots.unread.Get() > 0 }, func() { ui.Text("New").Style(caption) })
			})
		})
	})
}

func (a *Screen) View() {
	c := ui.Current()
	a.mounted = c
	ui.OnCleanup(func() {
		if a.mounted == c {
			if cfg := a.config.Peek(); cfg != nil && cfg.mode == "/login" {
				a.closeConfig(true)
			}
			a.mounted = nil
		}
	})
	ui.Watch(a.reaction.Get, func(phase, _ string) {
		if phase != "" {
			ui.OnCleanup(c.After(1500*time.Millisecond, func() { a.reaction.Set("") }))
		}
	})
	ui.Watch(a.composer.value.Get, a.composer.changed)
	ui.Column().Style(s.Width(s.Fill), s.Height(s.Fill), s.MinHeight(0), s.Align(s.Center)).
		OnKey(func(k ui.KeyEvent) bool { return k.Key == ui.KeyEscape && k.Mods == 0 && !k.Repeat && a.Back() }).
		Children(func() {
			ui.Column().Style(stack, s.Width(s.Fill), s.MaxWidth(1040), s.Height(s.Fill), s.MinHeight(0), s.Padding(8, 12),
				s.When(func() bool { return a.compactLink() || !roomForDetails() }, s.PaddingY(0), s.Gap(4))).Children(func() {
				ui.Show(func() bool { return a.bots.mode.Get() != "" }, a.botsView, func() {
					ui.Show(a.compactLink, a.compactHeader, a.header)
					a.conversation()
					a.composerView()
				})
			})
		})
}

func receipt(value any, key string) bool {
	data, _ := value.(object)
	return data[key] == true
}

func noop(any, error) {}
