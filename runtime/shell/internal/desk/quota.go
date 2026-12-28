package desk

import (
	"fmt"
	"regexp"
	"slices"
	"strings"
	"time"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

type quota struct {
	name, horizon, reset string
	value                float64
	known                bool
}
type group struct {
	title, detail string
	windows       []quota
}
type allowance struct {
	provider, account, plan, key, fileName, problem string
	groups                                          []group
	primary, short                                  quota
	credits                                         record
}

var hours = regexp.MustCompile("(?i)^([0-9]+(?:[.][0-9]+)?) *(?:h|hour|hours)\\b")
var pro = regexp.MustCompile("(?i)\\bpro\\b")

func window(raw record) quota {
	q := quota{name: raw.text("label"), horizon: raw.text("horizon"), reset: raw.text("description")}
	q.value, q.known = numeric(raw["remainingPct"])
	q.known = q.known && q.value >= 0 && q.value <= 100
	if q.horizon == "" {
		if strings.Contains(strings.ToLower(q.name), "week") {
			q.horizon = "long"
		}
		if hours.MatchString(q.name) {
			q.horizon = "short"
		}
	}
	if q.reset == "" {
		if t := stamp(raw["resetAt"]); !t.IsZero() {
			q.reset = "Resets " + t.Format("Jan 2 · 15:04")
		}
	}
	return q
}
func quotaName(q quota) string {
	if q.horizon == "short" {
		if m := hours.FindStringSubmatch(q.name); m != nil {
			return m[1] + "h"
		}
		return "5h"
	}
	if q.horizon == "long" {
		return "Weekly"
	}
	return first(q.name, "Remaining")
}
func allowances(r record) []allowance {
	var all []allowance
	for _, raw := range r.obj("snapshot").rows("accounts") {
		a := allowance{provider: raw.text("provider"), account: raw.text("account"), plan: raw.text("plan"), fileName: raw.text("fileName"), problem: raw.text("error"), credits: raw.obj("resetCredits")}
		a.key = first(raw.text("id"), a.provider+"/"+first(a.account, a.fileName))
		for _, g := range raw.rows("groups") {
			group := group{title: first(g.text("title"), g.text("label")), detail: g.text("description")}
			for _, q := range g.rows("quotas") {
				w := window(q)
				if w.horizon == "short" && a.provider == "codex" && pro.MatchString(a.plan) {
					continue
				}
				group.windows = append(group.windows, w)
				if !w.known || a.problem != "" {
					continue
				}
				if w.horizon == "short" && (!a.short.known || w.value < a.short.value) {
					a.short = w
				}
				if !a.primary.known || w.tighter(a.primary) {
					a.primary = w
				}
			}
			if a.provider == "antigravity" {
				for _, h := range []string{"short", "long"} {
					if !slices.ContainsFunc(group.windows, func(w quota) bool { return w.horizon == h }) {
						group.windows = append(group.windows, quota{horizon: h})
					}
				}
			}
			if len(group.windows) > 0 {
				a.groups = append(a.groups, group)
			}
		}
		all = append(all, a)
	}
	return all
}
func (q quota) tighter(other quota) bool {
	if (q.horizon == "long") != (other.horizon == "long") {
		return q.horizon == "long"
	}
	return q.value < other.value
}
func (a allowance) name() string {
	return first(map[string]string{"codex": "Codex", "antigravity": "Antigravity", "xai": "xAI"}[a.provider], a.provider, "AI usage")
}
func (a allowance) state() string {
	if a.problem != "" {
		return "Unavailable"
	}
	status := "Available"
	if len(a.groups) == 0 {
		return "Quota unknown"
	}
	for _, g := range a.groups {
		for _, q := range g.windows {
			switch {
			case !q.known:
				if status == "Available" {
					status = "Quota unknown"
				}
			case q.value == 0:
				return "Exhausted window"
			case q.value < 25:
				status = "Running low"
			}
		}
	}
	return status
}
func (d *Desk) meter(q quota) {
	if !q.known {
		return
	}
	color := s.Palette.Accent
	if q.value < 25 {
		color = s.Palette.Danger
	}
	d.progress(quotaName(q)+" remaining", 6, color, func() float64 { return q.value / 100 })
}

func (d *Desk) quotaWidget(cell float32, card ui.Element) {
	c := ui.Current()
	var hovering bool
	card.OnHover(func(inside bool) { hovering = inside })
	visible := card.InView(ui.InViewOptions{Amount: .5})
	source := &d.readings["quota"].data
	available := func() []allowance {
		return slices.DeleteFunc(allowances(source.Get()), func(a allowance) bool { return !a.primary.known })
	}
	active := ui.NewSignal("")
	elapsed := time.Duration(0)
	ui.Watch(func() time.Time { return d.now.Get() }, func(now, prev time.Time) {
		if prev.IsZero() || !visible.Get() || hovering || card.Focused() || c.Preferences().ReduceMotion || c.WindowHidden().Get() {
			return
		}
		elapsed += min(time.Second, now.Sub(prev))
		if elapsed < 6*time.Second {
			return
		}
		elapsed = 0
		accounts := available()
		if len(accounts) > 1 {
			active.Set(accounts[(chosen(accounts, active.Peek())+1)%len(accounts)].key)
		}
	})
	ui.Dynamic(func() {
		accounts := available()
		if state := d.readingState(source.Get(), "quota"); state != "" || len(accounts) == 0 {
			d.widgetHeading("AI usage", "gauge", cell)
			ui.Spacer()
			d.large("—", min(62, cell*.21)).Style(s.TextColor(s.Palette.TextMuted))
			ui.Spacer()
			ui.Text(first(state, "No quota data")).Style(muted, s.MaxLines(2)).Role(ui.RoleStatus)
			return
		}
		index := chosen(accounts, active.Get())
		a := accounts[index]
		ui.Row().Style(row).Children(func() {
			ui.Text(a.name()).Style(grow, line, d.heading(), s.FontSize(func() float32 { return d.dataSize(max(14, min(20, cell*.075))) }))
			if len(accounts) > 1 {
				d.compactText(fmt.Sprintf("%d/%d", index+1, len(accounts)))
			}
		})
		d.compactText(first(a.account, "Unknown account"))
		ui.Spacer()
		ui.Row().Style(row, s.Gap(4)).Children(func() {
			d.large(fmt.Sprintf("%.0f%%", a.primary.value), min(50, cell*.19))
			ui.Text(quotaName(a.primary)).Style(line, muted)
		})
		d.meter(a.primary)
		if a.primary.horizon != "short" && (a.short.known || a.provider == "antigravity" || a.provider == "codex" && !pro.MatchString(a.plan)) {
			label := "Unavailable"
			if a.short.known {
				label = fmt.Sprintf("%.0f%% left", a.short.value)
			}
			d.compactText(quotaName(a.short) + " · " + label)
			d.meter(a.short)
		}
	})
}
func chosen(accounts []allowance, key string) int {
	index := 0
	for i, a := range accounts {
		if a.key == key {
			return i
		}
		if a.primary.tighter(accounts[index].primary) {
			index = i
		}
	}
	return index
}
func (d *Desk) quotaList(r record) {
	accounts := allowances(r)
	if len(accounts) == 0 {
		d.hint("No connected accounts.")
	}
	for _, a := range accounts {
		ui.Row().Style(row, s.Wrap(true)).Children(func() {
			d.icon(first(map[string]string{"codex": "terminal-2", "antigravity": "brand-google"}[a.provider], "sparkles"), 22)
			d.section(a.name()).Style(s.Dynamic(func() s.Attr { return iconLabel(d.dataSize(17)) }))
			if a.plan != "" {
				d.hint(a.plan)
			}
			ui.Spacer()
			d.hint(a.state())
		})
		ui.Text(first(a.account, "Account identity unavailable")).Selectable()
		if a.problem != "" {
			d.hint("Check this account's authorization.")
			continue
		}
		for _, g := range a.groups {
			if g.title != "" {
				d.section(g.title)
			}
			if g.detail != "" {
				d.hint(g.detail)
			}
			for _, q := range g.windows {
				value := "Unavailable"
				if q.known {
					value = fmt.Sprintf("%.1f%% left", q.value)
				}
				d.pair(first(q.name, quotaName(q)), value)
				d.meter(q)
				if q.reset != "" {
					d.hint(q.reset)
				}
			}
		}
		if a.credits != nil {
			d.pair("Reset credits", measurement(a.credits["available"], 0, ""))
			for _, v := range asArray(a.credits["expiresAt"]) {
				if t := stamp(v); !t.IsZero() {
					d.hint("Expires " + t.Format("Jan 2 · 15:04"))
				}
			}
		}
		if a.fileName != "" {
			d.hint(a.fileName)
		}
	}
}
