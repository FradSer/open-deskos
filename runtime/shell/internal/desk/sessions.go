package desk

import (
	"fmt"
	"math"
	"reflect"
	"slices"
	"strings"
	"time"

	"github.com/FradSer/open-deskos/runtime/shell/assets"
	"github.com/FradSer/open-deskos/runtime/shell/internal/agentui"
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

type sessionView struct {
	key, search  ui.Signal[string]
	filter       ui.Signal[int]
	list, detail *ui.ScrollState
}

var sessionFilters = []string{"Live", "Working", "Idle", "Exited", "All"}

func (v *sessionView) reset() {
	v.key.Set("")
	v.search.Set("")
	v.filter.Set(0)
	v.list.ScrollTo(0, 0)
}
func validScan(r record) bool {
	all, ok := r["sessions"].([]any)
	if !ok || !r.flag("ok") {
		return false
	}
	for _, v := range all {
		switch object(v).text("status") {
		case "running", "settled", "exited", "unknown":
		default:
			return false
		}
	}
	return true
}
func sessionKey(r record) string {
	return fmt.Sprintf("%q|%v|%v|%v", first(r.text("uuid"), r.text("sessionId"), r.text("id"), r.text("cwd")), r["pid"], r["startedAt"], r["hostedPi"])
}
func status(r record) string {
	switch r.text("status") {
	case "running":
		return "Working"
	case "settled":
		return "Idle"
	case "exited":
		return "Exited"
	default:
		if r.flag("historyOnly") {
			return "Saved"
		}
		return "Unconfirmed"
	}
}
func sessionTitle(r record) string {
	return first(r.text("name"), r.text("latestGoal"), r.text("workspaceName"), r.text("sessionId"), "No goal stated")
}
func sessionPath(r record) string {
	path := first(r.text("cwd"), r.text("workspaceName"), "No directory reported")
	if r.flag("hostedPi") {
		return "Hosted Pi · " + path
	}
	return path
}
func sessionLabel(r record) string {
	a := r.text("agent")
	if a == "" {
		return status(r)
	}
	agent := first(map[string]string{"pi": "Pi", "codex": "Codex", "claude": "Claude"}[a], a)
	return agent + " · " + status(r)
}
func filtered(r record, filter int, search string) []record {
	if !validScan(r) {
		return nil
	}
	query := strings.ToLower(strings.TrimSpace(search))
	list := []record{}
	for _, item := range r.rows("sessions") {
		live := item.text("status") == "running" || item.text("status") == "settled" || item.text("status") == "unknown" && item.flag("isAlive") && item["historyOnly"] == false
		if filter == 0 && !live || filter > 0 && filter < 4 && status(item) != sessionFilters[filter] {
			continue
		}
		if query != "" && !strings.Contains(strings.ToLower(strings.Join([]string{sessionTitle(item), sessionPath(item), sessionLabel(item), item.text("latestGoal"), item.text("workspaceName"), item.text("sessionId"), item.text("uuid"), item.text("nativeSessionId")}, " ")), query) {
			continue
		}
		list = append(list, item)
	}
	return list
}
func liveSessions(r record) []record { return filtered(r, 0, "") }
func (d *Desk) matching() []record {
	return filtered(d.readings["pi-sessions"].data.Get(), d.sessions.filter.Get(), d.sessions.search.Get())
}
func (d *Desk) switchSession(previous bool) {
	sessions := d.matching()
	if len(sessions) == 0 {
		return
	}
	i := slices.IndexFunc(sessions, func(r record) bool { return sessionKey(r) == d.sessions.key.Peek() })
	if previous {
		i--
	} else {
		i++
	}
	d.sessions.key.Set(sessionKey(sessions[(i+len(sessions))%len(sessions)]))
}

func (d *Desk) sessionApp() {
	v := &d.sessions
	scan := &d.readings["pi-sessions"].data
	var previous int
	ui.WatchFunc(d.matching, func(list, old []record) {
		if v.key.Peek() == "" {
			return
		}
		for i, r := range list {
			if sessionKey(r) == v.key.Peek() {
				previous = i
				return
			}
		}
		if len(list) == 0 {
			v.key.Set("")
		} else {
			v.key.Set(sessionKey(list[min(previous, len(list)-1)]))
		}
		d.publishPage()
	}, func(a, b []record) bool { return reflect.DeepEqual(a, b) })
	ui.DynamicOn(v.key.Get, func(key string) {
		if key != "" {
			d.sessionDetail(key)
			return
		}
		ui.ScrollView().Style(grow, stack, s.Padding(3)).TrackScroll(v.list).Children(func() {
			ui.Row().Style(splitRow).Children(func() {
				d.title("Agent Sessions")
				ui.Button(func() string { return sessionFilters[v.filter.Get()] }).Style(s.MinHeight(44)).Label("Filter sessions").OnClick(func() {
					d.input("action", "pi-session-filter")
				})
			})
			ui.SearchField(&v.search).Label("Search sessions").Placeholder("Search sessions").Style(s.MinHeight(44))
			ui.Text(func() string {
				r := scan.Get()
				source := first(r.obj("source").text("label"), "Agent Sessions")
				if r == nil && d.online.Get() {
					return "Reading sessions…"
				}
				if !validScan(r) {
					return source + " unavailable"
				}
				count := len(d.matching())
				if count == 0 {
					return "No matching sessions · " + source
				}
				return fmt.Sprintf("%d sessions · %s", count, source)
			}).Role(ui.RoleStatus).Style(muted, line)
			ui.For(d.matching, sessionKey, func(item record) {
				key := sessionKey(item)
				cell := ui.Button("").Label(sessionTitle(item)).Style(stack, s.Direction(s.Vertical), s.Gap(5), s.MinHeight(68),
					assets.CustomStyle(s.Padding(12), s.Radius(0), s.BorderWidth(0, 0, 1, 0), s.Background(s.Transparent)))
				d.target(cell, func() {
					v.key.Set(key)
					d.publishPage()
				}).Children(func() {
					ui.Row().Style(splitRow).Children(func() {
						ui.Text(sessionTitle(item)).Style(s.MaxWidth(s.Fill), d.heading(), s.MaxLines(2), s.Ellipsis("…"))
						ui.Text(sessionLabel(item)).Style(muted)
					})
					ui.Text(sessionPath(item)).Style(line, muted)
					if a := item.text("activity"); a != "" {
						ui.Text(a).Style(line)
					}
				})
			})
		})
	})
}

func (d *Desk) sessionDetail(key string) {
	v := &d.sessions
	c := ui.Current()
	current := func() record {
		for _, r := range d.matching() {
			if sessionKey(r) == key {
				return r
			}
		}
		return nil
	}
	var start record
	for _, r := range d.readings["pi-sessions"].data.Peek().rows("sessions") {
		if sessionKey(r) == key {
			start = r
			break
		}
	}
	var result ui.Signal[record]
	var cancel func()
	closed := false
	ui.OnCleanup(func() {
		closed = true
		if cancel != nil {
			cancel()
		}
	})
	var load func()
	load = func() {
		if closed || v.key.Peek() != key {
			return
		}
		args := record{"sessionId": first(start.text("sessionId"), start.text("uuid")), "cwd": start.text("cwd"), "hostedPi": start.flag("hostedPi")}
		d.send("odk-pi-session-events", []any{args}, func(data any, err error) {
			if closed || v.key.Peek() != key {
				return
			}
			r := object(data)
			if err != nil || !validEvents(r) {
				r = record{"reason": r.text("reason")}
			}
			if !reflect.DeepEqual(r, result.Peek()) {
				follow := result.Peek() == nil || v.detail.MaxY()-v.detail.Y() <= 1 && !v.detail.Scrolling()
				result.Set(r)
				if follow {
					v.detail.ScrollTo(0, math.MaxFloat32)
				}
			}
			cancel = c.After(2*time.Second, load)
		})
	}
	cancel = c.After(0, load)
	ui.Row().Style(row).Children(func() {
		ui.Text(func() string { return sessionLabel(current()) }).Style(d.heading(), assets.CustomStyle(s.FontSize(18)), line)
		ui.Spacer()
		ui.Text(func() string { return elapsedLabel(start["startedAt"], d.now.Get()) }).Style(muted, line)
	})
	ui.Text(sessionPath(start)).Style(muted, line).Selectable()
	ui.ScrollView().Style(grow, stack, s.Padding(4)).TrackScroll(v.detail).Focusable().AutoFocus().OnKey(func(e ui.KeyEvent) bool {
		switch e.Key {
		case ui.KeyEnter, ui.KeySpace:
			return d.Back()
		case ui.KeyDown:
			v.detail.ScrollTo(0, v.detail.Y()+108)
			return true
		case ui.KeyUp:
			v.detail.ScrollTo(0, v.detail.Y()-108)
			return true
		}
		return false
	}).Children(func() {
		ui.Dynamic(func() {
			r := result.Get()
			if r == nil {
				d.hint("Reading events…")
				return
			}
			if !r.flag("ok") {
				note := map[string]string{"session-log-missing": "No session log is available.", "session-log-unreadable": "Cannot read this session log.", "session-log-tail-limit": "Recent output exceeds the 2 MiB limit.", "session-identity-required": "This session has no readable identity.", "no-reported-events": "No events reported by this source."}[r.text("reason")]
				d.hint(first(note, "Session events unavailable."))
				return
			}
			if r.flag("truncated") {
				d.hint("Showing recent events only.")
			}
			d.eventRows(r.rows("events"))
		})
	})
}
func validEvents(r record) bool {
	all, ok := r["events"].([]any)
	if !ok || !r.flag("ok") {
		return false
	}
	for _, v := range all {
		item := object(v)
		if _, ok := item["text"].(string); !ok || item.text("kind") == "" {
			return false
		}
	}
	return true
}
func elapsedLabel(v any, now time.Time) string {
	t, err := time.Parse(time.RFC3339, stringOf(v))
	if ms, ok := v.(float64); ok {
		t = time.UnixMilli(int64(ms))
	} else if err != nil {
		return ""
	}
	if now.Before(t) {
		return ""
	}
	return now.Sub(t).Truncate(time.Second).String()
}

// Pair only anonymous calls by position. A bounded tail can start with
// results whose calls have already left the window.
func eventPairs(events []record) map[int]int {
	pairs := make(map[int]int)
	named := make(map[string]int)
	var calls, results []int
	for i, e := range events {
		id := e.text("toolCallId")
		switch e.text("kind") {
		case "tool":
			if id == "" {
				calls = append(calls, i)
			} else {
				named[id] = i
			}
		case "result":
			if id == "" {
				results = append(results, i)
			} else if k, ok := named[id]; ok {
				pairs[k], pairs[i] = i, k
			}
		}
	}
	for len(results) > 0 && len(calls) > 0 {
		// Skip an orphan at the start even if a new call has no result yet.
		if len(results) > len(calls) || results[0] < calls[0] {
			results = results[1:]
			continue
		}
		c, r := calls[0], results[0]
		pairs[c], pairs[r] = r, c
		calls, results = calls[1:], results[1:]
	}
	return pairs
}

func (d *Desk) eventRows(events []record) {
	if len(events) == 0 {
		d.hint("No session events recorded yet.")
		return
	}
	pairs := eventPairs(events)
	visible := make([]int, 0, len(events))
	folded := false
	for i, item := range events {
		switch item.text("kind") {
		case "user", "assistant":
			folded = false
		case "thinking":
			if !d.ShowReasoning && folded {
				continue
			}
			folded = true
		}
		visible = append(visible, i)
	}
	for len(visible) > 0 {
		i := visible[0]
		visible = visible[1:]
		item := events[i]
		kind := item.text("kind")
		if kind == "thinking" && !d.ShowReasoning {
			d.hint("Thinking…")
			continue
		}
		title := first(map[string]string{"assistant": "Assistant", "user": "You", "thinking": "Thinking", "tool": "Tool", "result": "Result"}[kind], kind)
		block := ui.Column().Style(stack, s.Gap(4))
		color := s.Palette.TextMuted
		join := false
		switch kind {
		case "user":
			block.Style(s.Padding(10), s.Background(s.Palette.SurfaceHover))
		case "tool", "result":
			peer, paired := pairs[i]
			title = first(item.text("toolName"), title)
			outcome := "Pending"
			result := item
			if kind == "tool" && paired {
				result = events[peer]
				join = len(visible) > 0 && visible[0] == peer
			} else if kind == "result" && paired {
				title = first(events[peer].text("toolName"), title)
			}
			if result.text("kind") == "result" {
				outcome, color = "Done", s.Palette.Success
				if result.flag("isError") {
					outcome, color = "Failed", s.Palette.Danger
				}
			}
			title += " · " + outcome
			block.Style(s.Padding(10), s.Background(s.Palette.SurfaceHover), s.BorderWidth(0, 0, 0, 3), s.BorderColor(color))
		}
		block.Children(func() {
			ui.Text(title).Style(muted, d.heading(), s.TextColor(color))
			eventBody(item)
			if join {
				eventBody(events[visible[0]])
			}
		})
		if join {
			visible = visible[1:]
		}
	}
}

func eventBody(item record) {
	switch item.text("kind") {
	case "assistant", "result":
		agentui.Prose(item.text("text"))
	default:
		ui.Text(item.text("text")).Selectable()
	}
	if item.flag("truncated") {
		ui.Text("Message truncated.").Style(muted)
	}
}
