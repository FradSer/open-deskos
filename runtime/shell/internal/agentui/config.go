package agentui

import (
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/FradSer/open-deskos/runtime/shell/assets"
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

var commands = []string{"/login", "/model", "/thinking"}

type piSnapshot struct {
	Providers []struct {
		ID, Name string
		Methods  []string
	}
	Models         []struct{ ID, Name, Provider string }
	Selected       struct{ ID, Provider string }
	ThinkingLevels []string
	ThinkingLevel  string
	Busy           bool
	Login          struct {
		State, Message string
		Event          struct{ Message, URL string }
		Prompt         struct {
			Type, Message string
			Options       []struct{ ID, Label string }
		}
	}
}

type config struct {
	mode     string
	snapshot *ui.Signal[*piSnapshot]
	pending  *ui.Signal[bool]
	failure  *ui.Signal[string]
	answer   *ui.Signal[string]
}

func (a *Screen) commandMenu() {
	matches := func() []string {
		draft := a.composer.value.Get()
		if !strings.HasPrefix(draft, "/") || a.blocked() {
			return nil
		}
		var list []string
		for _, command := range commands {
			if strings.HasPrefix(command, draft) {
				list = append(list, command)
			}
		}
		return list
	}
	ui.DynamicOnFunc(matches, func(list []string) {
		if len(list) == 0 {
			return
		}
		ui.Row().Style(row, s.Gap(6), s.NoShrink(true), s.Wrap(true)).Children(func() {
			for _, command := range list {
				ui.Button(command).Style(control, assets.CustomStyle(s.PaddingX(8))).OnClick(func() {
					if a.openConfig(command) {
						a.composer.value.Set("")
					}
				})
			}
		})
	}, slices.Equal)
}

func activeLogin(p *piSnapshot) bool {
	return p != nil && (p.Login.State == "working" || p.Login.State == "prompt")
}

func (a *Screen) openConfig(mode string) bool {
	if prior := a.config.Peek(); prior != nil && prior.mode == "/login" {
		if prior.pending.Peek() || activeLogin(prior.snapshot.Peek()) {
			a.latest()
			return false
		}
	}
	a.openThread("")
	cfg := &config{mode: mode, snapshot: ui.NewSignal[*piSnapshot](nil), pending: ui.NewSignal(false),
		answer: ui.NewSignal(""), failure: ui.NewSignal("")}
	a.config.Set(cfg)
	a.runConfig(cfg, object{"action": "list"})
	a.latest()
	return true
}

func (a *Screen) closeConfig(cancel bool) {
	cfg := a.config.Peek()
	if cfg == nil {
		return
	}
	a.config.Set(nil)
	cfg.answer.Set("")
	if cancel && cfg.mode == "/login" {
		a.send("odk-personal-agent-config", []any{object{"action": "cancel"}}, noop)
	}
	if cancel {
		a.focus.Set("composer")
	}
}

func (a *Screen) runConfig(cfg *config, command object) {
	if cfg != a.config.Peek() || cfg.pending.Peek() {
		return
	}
	cfg.pending.Set(true)
	cfg.failure.Set("")
	a.send("odk-personal-agent-config", []any{command}, func(value any, err error) {
		if cfg != a.config.Peek() {
			return
		}
		cfg.pending.Set(false)
		next := new(piSnapshot)
		if err != nil || !decode(value, next) {
			cfg.failure.Set("Pi configuration unavailable. Check the connection and retry.")
			return
		}
		cfg.snapshot.Set(next)
		if next.Login.State == "prompt" {
			a.focus.Set("pi-answer")
		}
		a.latest()
	})
}

type piChoice struct {
	label   string
	command object
}

func choices(mode string, p *piSnapshot) (string, []piChoice, int, string) {
	var list []piChoice
	var title, note string
	selected := 0
	switch mode {
	case "/login":
		login := p.Login
		if login.State == "prompt" || login.State == "working" {
			for _, o := range login.Prompt.Options {
				list = append(list, piChoice{o.Label, object{"action": "answer", "value": o.ID}})
			}
			return login.Prompt.Message, list, 0, first(login.Event.Message, "Complete Pi sign-in.")
		}
		title = "Provider"
		if login.State == "done" {
			note = "Signed in with Pi."
		} else {
			note = login.Message
		}
		for _, provider := range p.Providers {
			for _, method := range provider.Methods {
				label := "API key"
				if method == "oauth" {
					label = "Sign in"
				} else if method != "api_key" {
					continue
				}
				list = append(list, piChoice{first(provider.Name, provider.ID) + " · " + label,
					object{"action": "login", "provider": provider.ID, "method": method}})
			}
		}
		if len(list) == 0 && note == "" {
			note = "No sign-in methods available."
		}
	case "/model":
		title = "Model"
		for _, model := range p.Models {
			if model.ID == p.Selected.ID && model.Provider == p.Selected.Provider {
				selected = len(list)
			}
			list = append(list, piChoice{first(model.Name, model.ID) + " · " + model.Provider,
				object{"action": "model", "provider": model.Provider, "model": model.ID}})
		}
		if len(list) == 0 {
			note = "No authenticated models. Use /login first."
		}
	case "/thinking":
		title = "Thinking level"
		for _, level := range p.ThinkingLevels {
			if level == p.ThinkingLevel {
				selected = len(list)
			}
			list = append(list, piChoice{level, object{"action": "thinking", "level": level}})
		}
		if len(list) == 0 {
			note = "Select an available model first."
		}
	}
	if p.Busy && note == "" {
		note = "Personal Agent is busy."
	}
	return title, list, selected, note
}

func (a *Screen) configView(cfg *config) {
	bubble(false).Label("Pi configuration").Children(func() {
		ui.Row().Style(row).Children(func() {
			ui.Text(cfg.mode).Role(ui.RoleHeading).Style(fill, s.FontSize(readingSize))
			ui.Button("Close").Style(control).OnClick(func() { a.closeConfig(true) })
		})
		ui.Show(cfg.pending, func() { ui.Text("Checking Pi…").Role(ui.RoleStatus).Style(caption) })
		ui.DynamicOn(cfg.snapshot.Get, func(p *piSnapshot) {
			if p == nil {
				return
			}
			title, list, initial, note := choices(cfg.mode, p)
			if note != "" {
				ui.Text(note).Style(caption).Role(ui.RoleStatus)
			}
			login := cfg.mode == "/login" && activeLogin(p)
			if login {
				link := p.Login.Event.URL
				if parsed, err := url.Parse(link); err == nil && parsed.Scheme == "https" && parsed.Host != "" && parsed.User == nil {
					ui.Button("Open Pi sign-in").Style(control).OnClick(func() {
						if cfg != a.config.Peek() || cfg.snapshot.Peek() != p {
							return
						}
						a.send("odk-personal-agent-auth-open", []any{link}, func(value any, err error) {
							if cfg == a.config.Peek() && cfg.snapshot.Peek() == p && (err != nil || value != true) {
								cfg.failure.Set("Pi sign-in could not open. Retry.")
							}
						})
					})
				}
				if p.Login.State == "working" {
					ui.OnCleanup(ui.Current().After(time.Second, func() { a.runConfig(cfg, object{"action": "list"}) }))
					return
				}
			}
			if title != "" {
				ui.Text(title).Style(caption)
			}
			answer := login && p.Login.Prompt.Type != "select"
			selected := ui.NewSignal(initial)
			filter := ui.NewSignal("")
			match := func(i int) bool {
				return strings.Contains(strings.ToLower(list[i].label), strings.ToLower(filter.Get()))
			}
			disabled := func() bool {
				if cfg.pending.Get() || p.Busy && !login {
					return true
				}
				if answer {
					return cfg.answer.Get() == "" || len(cfg.answer.Get()) > 3000
				}
				return len(list) == 0 || !match(selected.Get())
			}
			submit := func() {
				if cfg.snapshot.Peek() != p || disabled() {
					return
				}
				if answer {
					value := cfg.answer.Peek()
					cfg.answer.Set("")
					a.runConfig(cfg, object{"action": "answer", "value": value})
				} else {
					a.runConfig(cfg, list[selected.Peek()].command)
				}
			}
			if answer {
				ui.TextInput(cfg.answer).Password(p.Login.Prompt.Type == "secret").OnSubmit(submit).
					Label("Pi sign-in · "+title).Style(control).Disabled(cfg.pending).FocusBind(a.focus, "pi-answer")
			} else if len(list) > 0 {
				if len(list) > 8 {
					ui.Text("Search " + strings.ToLower(title)).Style(caption)
					ui.TextInput(filter).Label("Search " + strings.ToLower(title)).Style(control)
				}
				ui.ScrollView().Style(s.MaxHeight(200), s.MinWidth(0)).Children(func() {
					ui.RadioGroup(func() {
						ui.For(func() []int {
							var indices []int
							for i := range list {
								if match(i) {
									indices = append(indices, i)
								}
							}
							return indices
						}, func(i int) int { return i }, func(i int) {
							ui.Radio(selected, i, list[i].label).Style(control, s.MaxWidth(s.Fill)).Disabled(cfg.pending)
						})
					}).Label(title)
				})
			}
			ui.PrimaryButton("Apply").Style(control).Disabled(disabled).OnClick(submit)
		})
		ui.Show(func() bool { return cfg.failure.Get() != "" }, func() {
			ui.Text(cfg.failure).Role(ui.RoleStatus)
			ui.Button("Retry").Style(control).OnClick(func() { a.runConfig(cfg, object{"action": "list"}) })
		})
	})
}
