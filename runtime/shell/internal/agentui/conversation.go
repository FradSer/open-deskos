package agentui

import (
	"slices"
	"strings"
	"time"

	"github.com/FradSer/open-deskos/runtime/shell/assets"
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

func (a *Screen) conversation() {
	h := &a.history
	items := ui.NewMemoFunc(func() []entry { return inThread(h.items.Get(), a.thread.Get()) }, nil)
	visible := func() []entry {
		rows := items.Get()
		return rows[max(0, len(rows)-h.limit.Get()):]
	}
	// When the reader asks for older messages, prepend a batch and compensate
	// for the height it adds. The composer and existing rows stay mounted.
	var previousY float32
	var offset float32
	restoring := false
	earlier := func() bool {
		if restoring || len(items.Peek()) <= h.limit.Peek() {
			return false
		}
		offset = h.scroll.MaxY() - h.scroll.Y()
		restoring = true
		h.limit.Set(h.limit.Peek() + 12)
		return true
	}
	ui.AfterFrame(func() {
		y := h.scroll.Y()
		if restoring {
			restoring = false
			y = max(0, h.scroll.MaxY()-offset)
			h.scroll.ScrollTo(0, y)
		} else if y < previousY && y < 64 {
			earlier()
		}
		previousY = y
	})
	var feed ui.Element
	ui.Column().Style(stack, fill).Children(func() {
		ui.ScrollView().Style(fill, s.Align(s.Stretch), s.Gap(func() float32 { return readingSize() }), s.Padding(6)).
			TrackScroll(h.scroll).Ref(&feed).Label("Conversation").Role(ui.RoleLog).FocusBind(a.focus, "conversation").
			OnKey(func(k ui.KeyEvent) bool {
				return k.Mods == 0 && h.scroll.Y() < 64 && (k.Key == ui.KeyHome || k.Key == ui.KeyPageUp || k.Key == ui.KeyUp) && earlier()
			}).
			Children(func() {
				a.consumer(feed)
				ui.Show(func() bool { return len(items.Get()) > h.limit.Get() }, func() {
					ui.Button("Load earlier messages").Style(control, s.AlignSelf(s.Center)).OnClick(func() {
						earlier()
					})
				})
				ui.Show(func() bool {
					return len(items.Get()) == 0 && a.config.Get() == nil && len(a.frame.Get().Agents.Tasks) == 0
				}, func() {
					ui.Text(func() string {
						if a.thread.Get() != "" {
							return "No messages for this task."
						}
						if a.frame.Get().ready() {
							return "Ask about your desk."
						}
						return ""
					}).Style(s.TextColor(s.Palette.TextMuted), s.FontSize(readingSize), s.TextAlign(s.Center), s.PaddingY(16))
				})
				ui.For(visible, func(m entry) string { return m.key }, func(m entry) { a.message(m, feed) })
				ui.Show(func() bool { return a.thread.Get() == "" }, func() {
					ui.For(func() []task { return a.frame.Get().Agents.Tasks }, func(t task) string { return t.TaskID }, a.taskView)
					ui.DynamicOn(a.config.Get, func(cfg *config) {
						if cfg != nil {
							a.configView(cfg)
						}
					})
				})
			})
		viewport := feed.Size()
		ui.Show(func() bool {
			// The floating control and its bottom inset must fit inside the log.
			return viewport.Get().Height >= 44+8 && h.scroll.MaxY()-h.scroll.Y() > 40
		}, func() {
			a.iconButton("arrow-down", "Latest", "Jump to latest", false, func() {
				a.latest()
				a.focus.Set("conversation")
			}).Style(s.Position(s.Absolute), s.Right(16), s.Bottom(8))
		})
	})
}

func bubble(owner bool) ui.Element {
	background := s.Palette.Surface
	if owner {
		background = s.Palette.Accent.Alpha(.12)
	}
	return ui.Column().Style(stack, s.MaxWidth(s.Percent(94)), s.AlignSelf(s.Start),
		s.When(owner, s.AlignSelf(s.End), s.Background(s.Palette.Surface), s.Padding(8, 12)),
		assets.CustomStyle(s.Padding(12, 16), s.Background(background), s.BorderWidth(1), s.BorderColor(s.Palette.Border)),
		s.Radius(func() float32 { return ui.Current().Theme().Radius })).
		Role(ui.RoleGroup)
}

func (a *Screen) message(m entry, feed ui.Element) {
	var owner ui.Element
	if m.prompt != "" {
		owner = bubble(true).Label("You")
		if m.reply != nil && m.answer != "" {
			owner.Focusable()
		}
		owner.Children(func() {
			ui.Text(m.prompt).Style(s.FontSize(readingSize)).Selectable()
			if m.note != "" {
				ui.Text(m.note).Style(caption).Role(ui.RoleStatus)
			}
		})
	}
	if m.answer == "" && len(m.actions) == 0 && m.suggestion == nil && len(m.sources) == 0 {
		return
	}
	bubble(false).Label(a.name).Children(func() {
		if m.reply != nil && m.prompt != "" && m.answer != "" {
			excerpt := shorten(strings.Join(strings.Fields(m.prompt), " "), 119)
			ui.Row().Style(row, s.MinHeight(44), s.MaxWidth(s.Fill)).Role(ui.RoleButton).Focusable().
				Label("Original message · " + excerpt).OnClick(func() {
				owner.Focus()
				owner.ScrollIntoView(ui.ScrollIntoViewOptions{Align: s.Start, NearestContainer: true})
			}).Children(func() {
				if a.Icon != nil {
					a.Icon("corner-down-right")
				}
				ui.Text(excerpt).Style(fill, caption, s.MaxLines(2))
			})
		}
		if m.suggestion != nil {
			a.suggestionView(*m.suggestion, feed)
		} else {
			body(m.answer, m.presentation)
		}
		if len(m.sources) > 0 {
			ui.Column().Style(stack).Label("Related tasks").Children(func() {
				for _, src := range m.sources {
					a.sourceRow(src, reference{MessageID: m.updateID, SourceKey: src.Key, SourceRevision: src.Revision}, m.answer)
				}
			})
		}
		if len(m.actions) > 0 {
			a.replyActions(m.actions)
		}
	})
}

func (a *Screen) sourceRow(src source, ref reference, preview string) {
	title := src.title()
	ui.Row().Style(row).Children(func() {
		label := ui.Row().Style(fill, row, s.MinHeight(44))
		if src.ThreadID != "" {
			label = label.Role(ui.RoleButton).Label("View task: " + title).Focusable().OnClick(func() { a.openThread(src.ThreadID) })
		}
		label.Children(func() {
			if a.Icon != nil {
				a.Icon("terminal-2")
			}
			ui.Text(title).Style(fill, assets.CustomStyle(s.FontSize(15)))
		})
		if !ref.valid() {
			return
		}
		ui.Button("Reply").Style(control, s.NoShrink(true)).Label("Reply to " + title).Disabled(func() bool {
			f := a.frame.Get()
			return !f.replyEnabled() || a.submission.Get() != nil || !a.history.canReply(ref)
		}).OnClick(func() {
			if !a.frame.Peek().replyEnabled() || !a.history.canReply(ref) || a.submission.Peek() != nil {
				return
			}
			a.reply.Set(&replyTarget{ref: ref, title: ui.NewSignal(title), preview: shorten(preview, 100)})
			a.keyboard.Set(true)
			a.openThread(src.ThreadID)
			a.focus.Set("composer")
		})
	})
	if ref.valid() {
		ui.Show(func() bool { a.history.items.Get(); return !a.history.canReply(ref) }, func() { ui.Text("Reply reference is ambiguous.").Style(caption) })
	}
}

var avatarIcons = map[string]string{"agent": "message", "code": "terminal-2", "book": "book-open", "compass": "compass", "spark": "sparkles"}

func (a *Screen) taskView(t task) {
	ui.Row().Style(row).Children(func() {
		name := "Temporary agent"
		if t.Identity != nil {
			name = t.Identity.Name
		}
		if a.Icon != nil {
			icon := "message"
			if t.Identity != nil {
				icon = first(avatarIcons[t.Identity.Avatar], icon)
			}
			a.Icon(icon)
		}
		ui.Column().Style(fill).Children(func() {
			ui.Text(name).Style(s.FontSize(readingSize))
			ui.Text(func() string {
				if a.frame.Get().Agents.State != "live" {
					return "Status unavailable"
				}
				return first(map[string]string{"starting": "Starting", "running": "Running", "cancelling": "Cancelling"}[t.State], "Status unavailable")
			}).Style(caption)
		})
		if t.Identity != nil {
			ui.Show(func() bool { return a.frame.Get().botsAvailable() }, func() {
				ui.Button("Open").Style(control).Label("Open conversation with " + name).OnClick(func() { a.botsPage("chat", t.Identity.ID) })
			})
		}
	})
}

// Delay expiry on the window's own clock. The click handler checks the
// absolute deadline again before it sends a command.
func expiredAt(deadline int64) *ui.Signal[bool] {
	now := time.Now().UnixMilli()
	expired := ui.NewSignal(deadline > 0 && deadline <= now)
	if deadline > now {
		d := time.Duration(min(deadline-now, int64((365*24*time.Hour)/time.Millisecond))) * time.Millisecond
		ui.OnCleanup(ui.Current().After(d, func() { expired.Set(true) }))
	}
	return expired
}

func (a *Screen) replyActions(actions []replyAction) {
	seen := make(map[string]bool)
	for _, action := range actions {
		if action.Context != "" && !seen[action.Context] {
			ui.Text(action.Context).Style(caption)
			seen[action.Context] = true
		}
	}
	ui.Row().Style(row, s.Wrap(true)).Label("Next steps").Children(func() {
		for _, action := range actions {
			if !digest.MatchString(action.ID) || action.Label == "" {
				continue
			}
			expired := expiredAt(action.ExpiresAt)
			disabled := func() bool { return expired.Get() || a.history.pendingAction.Get() != "" || a.textBlocked() }
			ui.Button(action.Label).Style(control, s.MaxWidth(s.Fill)).Disabled(disabled).OnClick(func() {
				if disabled() || !slices.Contains(a.frame.Peek().ReplyActions, action) ||
					action.ExpiresAt > 0 && action.ExpiresAt <= time.Now().UnixMilli() {
					return
				}
				h := &a.history
				h.pendingAction.Set(action.ID)
				a.send("odk-personal-agent-reply-action", []any{action.ID}, func(value any, err error) {
					if h.pendingAction.Peek() != action.ID || err == nil && receipt(value, "accepted") {
						return
					}
					data, _ := value.(object)
					if err == nil && data["delivery"] == "refused" {
						h.pendingAction.Set("")
						a.notice.Set("This action is no longer available. Check the latest status.")
					} else {
						a.notice.Set(uncertain)
					}
				})
			})
		}
	})
}
