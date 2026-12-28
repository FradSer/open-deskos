package desk

import (
	"cmp"
	"encoding/base64"
	"fmt"
	"math"
	"slices"
	"strconv"
	"strings"
	"time"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// Preserve the distinction between zero and a missing measurement.
func numeric(raw any) (float64, bool) {
	v, ok := raw.(float64)
	return v, ok && !math.IsInf(v, 0) && !math.IsNaN(v)
}
func measurement(raw any, places int, unit string) string {
	if n, ok := numeric(raw); ok {
		return strconv.FormatFloat(n, 'f', places, 64) + unit
	}
	return "—"
}
func stamp(raw any) time.Time {
	if n, ok := numeric(raw); ok {
		if n > 0 && n < 1e11 {
			return time.Unix(int64(n), 0)
		}
		return time.UnixMilli(int64(n))
	}
	t, _ := time.Parse(time.RFC3339, stringOf(raw))
	return t.Local()
}

func (d *Desk) large(value string, size float32) ui.Element {
	return ui.Text(value).Style(line, d.numeral(), s.FontSize(size))
}
func (d *Desk) compactText(value string) {
	ui.Text(value).Style(muted, line)
}
func (d *Desk) readingState(r record, id string) string {
	switch {
	case d.Mobile:
		return "On desktop"
	case !d.online.Get():
		return "Offline"
	case r == nil:
		return "Loading…"
	case id == "pi-sessions" && !validScan(r):
		return "Unavailable"
	}
	state := first(r.text("state"), r.text("status"))
	switch state {
	case "syncing", "waiting", "loading":
		return "Waiting…"
	case "unconfigured":
		return "Not connected"
	case "unauthorized", "needs-auth":
		return "Sign in required"
	case "error", "unavailable":
		return "Unavailable"
	case "stale":
		return "Stale"
	}
	return ""
}

func (d *Desk) widget(id string, cell float32, card ui.Element) {
	size := min(62, max(30, cell*.206))
	padding := min(24, max(10, cell*.075))
	title := info(id).name
	if id == "quota" {
		title = "AI usage"
	}
	ui.Column().Style(whole, s.Padding(padding), s.Align(s.Stretch), s.Gap(max(4, min(12, cell*.03)))).Children(func() {
		switch id {
		case "quota":
			d.quotaWidget(cell, card)
			return
		case "weread":
			d.book(false, cell)
			return
		case "pomodoro":
			d.widgetHeading(title, info(id).icon, cell)
			ui.Column().Style(grow, s.Align(s.Center), s.Justify(s.Center)).Children(func() { d.dial(min(cell*.68, cell-padding*2-32)) })
			return
		case "year":
			d.widgetHeading(title, info(id).icon, cell)
			ui.Spacer()
			ui.Text(func() string { p, _ := yearProgress(d.now.Get()); return fmt.Sprintf("%.1f%%", p*100) }).Style(line, d.numeral(), s.FontSize(size))
			d.progress("Year elapsed", 8, s.Palette.Accent, func() float64 { p, _ := yearProgress(d.now.Get()); return float64(p) })
			ui.Spacer()
			ui.Text(func() string {
				n := d.now.Get()
				_, days := yearProgress(n)
				return fmt.Sprintf("Day %d of %d", n.YearDay(), days)
			}).Style(muted, line)
			return
		}
		ui.Dynamic(func() {
			r := d.readings[id].data.Get()
			state := d.readingState(r, id)
			heading := title
			if id == "weather" && r.text("place") != "" {
				heading = r.text("place")
			}
			d.widgetHeading(heading, info(id).icon, cell)
			switch id {
			case "pi-sessions":
				if state == "" {
					live := liveSessions(r)
					working := 0
					for _, item := range live {
						if item.text("status") == "running" {
							working++
						}
					}
					ui.Spacer()
					d.large(strconv.Itoa(len(live)), size*1.15)
					ui.Text("Live sessions").Style(line, s.FontSize(func() float32 { return d.dataSize(15) }))
					ui.Spacer()
					if r.obj("summary").flag("partial") {
						d.compactText("Partial status")
					} else {
						d.compactText(fmt.Sprintf("%d working", working))
					}
					return
				}
			case "futu":
				if d.portfolio(r, cell) {
					return
				}
			case "weather":
				if r.obj("current") != nil && (state == "" || state == "Stale") {
					ui.Spacer()
					d.conditions(r, size)
					ui.Spacer()
					d.compactText(dailyRange(r.obj("daily")))
					return
				}
			case "hydra":
				if r.flag("configured") {
					d.plants(r, true)
					return
				}
				if state == "" {
					state = "Not connected"
				}
			}
			ui.Spacer()
			d.large("—", size).Style(s.TextColor(s.Palette.TextMuted))
			ui.Spacer()
			ui.Text(first(state, map[string]string{"futu": "No holdings", "quota": "No accounts"}[id], "No reading")).Style(muted, s.MaxLines(2)).Role(ui.RoleStatus)
		})
	})
}
func (d *Desk) widgetHeading(name, icon string, cell float32) {
	ui.Row().Style(row, s.Gap(6)).Children(func() {
		d.icon(icon, min(24, cell*.105)).Style(s.TextColor(s.Palette.TextMuted))
		ui.Text(name).Style(grow, line, s.Dynamic(func() s.Attr {
			return iconLabel(d.dataSize(min(20, max(14, cell*.074))))
		}), labelEdge(name), d.heading())
	})
}

func (d *Desk) readingApp(id string) {
	if id == "weread" {
		d.book(true, 0)
		return
	}
	source := d.readings[id]
	ui.Row().Style(splitRow).Children(func() {
		ui.Text(info(id).name).Role(ui.RoleHeading).Level(2).Style(s.MaxWidth(s.Fill), d.heading(), d.titleSize(21))
		refresh := "Refresh"
		if id == "quota" {
			refresh = "Refresh quotas"
		}
		d.button(refresh, func() {
			if !source.busy.Peek() {
				d.refresh(id, true)
			}
		}).Disabled(func() bool { return source.busy.Get() || !d.online.Get() || d.Mobile })
	})
	if id == "futu" {
		d.holdingsView()
		return
	}
	ui.ScrollView().Style(grow, stack, s.Padding(4)).Children(func() {
		ui.Dynamic(func() {
			r := source.data.Get()
			state := d.readingState(r, id)
			if state != "" {
				ui.Text(state).Style(muted).Role(ui.RoleStatus)
				if state != "Stale" && (id != "quota" || len(r.obj("snapshot").rows("accounts")) == 0) {
					return
				}
				if id == "quota" {
					d.hint("Showing the previous response. Quotas may be out of date.")
				}
			}
			switch id {
			case "weather":
				d.section(first(r.text("place"), "Local weather"))
				d.conditions(r, 42)
				d.hint(dailyRange(r.obj("daily")))
				if days := r.rows("forecast"); len(days) > 0 {
					d.section("Forecast")
					for _, day := range days {
						date, _ := time.Parse(time.DateOnly, day.text("date"))
						ui.Row().Style(row, s.Wrap(true), s.MinHeight(44)).Children(func() {
							d.icon("weather-"+day.text("sky"), 24)
							ui.Text(date.Format("Mon, Jan 2")).Style(iconLabel(0))
							ui.Text(day.text("condition")).Style(iconLabel(0), muted, labelEdge(day.text("condition")))
							ui.Spacer()
							ui.Text(dailyRange(day)).Style(iconLabel(0))
						})
					}
				} else {
					d.hint("No forecast.")
				}
			case "quota":
				d.quotaList(r)
			case "hydra":
				if !r.flag("configured") {
					d.hint("Hydra is not connected.")
				} else {
					d.plants(r, false)
				}
			}
			if at := stamp(r["updatedAt"]); !at.IsZero() {
				d.hint("Updated " + at.Format("Jan 2 · 15:04"))
			}
		})
	})
}

func dailyRange(day record) string {
	hi, lo := measurement(day["high"], 0, "°"), measurement(day["low"], 0, "°")
	if hi == "—" && lo == "—" {
		return "No daily range"
	}
	return "↑ " + hi + "   ↓ " + lo
}
func (d *Desk) conditions(r record, size float32) {
	w := r.obj("current")
	ui.Row().Style(row).Children(func() {
		ui.Text(measurement(w["temperature"], 0, w.text("unit"))).Style(line, d.numeral(), iconLabel(size))
		ui.Spacer()
		d.icon("weather-"+w.text("sky"), size*.85)
	})
	label := w.text("condition")
	if r.text("status") == "stale" {
		label = "Stale · " + label
	}
	d.compactText(label)
}
func percent(raw any) string {
	n, ok := numeric(raw)
	if !ok || math.IsInf(n*100, 0) {
		return "—"
	}
	sign := ""
	if n > 0 {
		sign = "+"
	}
	return fmt.Sprintf("%s%.2f%%", sign, n*100)
}
func changeColor(raw any) s.Color {
	if n, ok := numeric(raw); ok {
		if n > 0 {
			return s.Palette.Success
		}
		if n < 0 {
			return s.Palette.Danger
		}
	}
	return s.Palette.Text
}
func (d *Desk) portfolio(r record, cell float32) bool {
	positions := r.rows("positions")
	if !r.obj("summary").flag("hasHoldings") || len(positions) == 0 {
		return false
	}
	summary := r.obj("summary")
	label := "Today"
	if summary.flag("mixedCurrencies") {
		label = "Mixed currencies"
	}
	if r.text("state") != "live" {
		label = "Stale · " + label
	}
	ui.Spacer()
	value := r["todayRatio"]
	if summary.flag("mixedCurrencies") {
		value = nil
	}
	d.large(percent(value), min(46, cell*.152)).Style(s.TextColor(changeColor(value)))
	d.compactText(label)
	ui.Spacer()
	limit := min(len(positions), max(1, min(3, int(cell-126)/30)))
	for _, p := range positions[:limit] {
		code := p.text("code")
		if _, symbol, ok := strings.Cut(code, "."); ok {
			code = symbol
		}
		ui.Row().Style(row, s.Gap(4), s.FontSize(14)).Children(func() {
			ui.Text(code).Style(line, grow, d.heading())
			if cell >= 203 {
				ui.Text(measurement(p["price"], 2, "")).Style(muted)
			}
			ui.Text(percent(p["dayRatio"])).Style(s.TextColor(changeColor(p["dayRatio"])))
		})
	}
	return true
}

func (d *Desk) holdingsView() {
	data := &d.readings["futu"].data
	query, order := ui.NewSignal(""), ui.NewSignal("Symbol")
	ui.SearchField(query).Placeholder("Search holdings").Label("Search holdings").Style(s.MinHeight(44))
	ui.Select(order, []string{"Symbol", "Gainers first", "Decliners first"}).Label("Sort holdings").Style(s.MinHeight(44))
	ui.ScrollView().Style(grow, stack, s.Padding(4)).Children(func() {
		ui.Dynamic(func() {
			r := data.Get()
			positions := r.rows("positions")
			if len(positions) == 0 {
				d.hint(first(d.readingState(r, "futu"), "No holdings."))
				return
			}
			if r.text("state") != "live" {
				d.hint("Stale holdings")
			}
			if r.obj("summary").flag("mixedCurrencies") {
				d.hint("Mixed currencies")
			} else {
				d.pair("Today", percent(r["todayRatio"]))
			}
			if t := stamp(r["updatedAt"]); !t.IsZero() {
				d.hint("Updated " + t.Format("Jan 2 · 15:04"))
			}
			q := strings.ToLower(strings.TrimSpace(query.Get()))
			positions = slices.DeleteFunc(positions, func(p record) bool { return !strings.Contains(strings.ToLower(p.text("code")+" "+p.text("name")), q) })
			mode := order.Get()
			rank := func(p record) float64 {
				v, ok := numeric(p["dayRatio"])
				if !ok {
					return math.Inf(1)
				}
				if mode == "Gainers first" {
					return -v
				}
				return v
			}
			slices.SortStableFunc(positions, func(a, b record) int {
				if mode != "Symbol" {
					if n := cmp.Compare(rank(a), rank(b)); n != 0 {
						return n
					}
				}
				return strings.Compare(a.text("code"), b.text("code"))
			})
			if len(positions) == 0 {
				d.hint("No matching holdings.")
			}
			for _, p := range positions {
				ui.Row().Style(splitRow, s.MinHeight(44)).Children(func() {
					ui.Column().Style(s.MaxWidth(s.Fill)).Children(func() {
						ui.Text(p.text("code")).Style(d.heading(), line)
						if p.text("name") != "" {
							d.compactText(p.text("name"))
						}
					})
					ui.Row().Style(row, s.Wrap(true)).Children(func() {
						ui.Text(measurement(p["price"], 2, ""))
						ui.Text(percent(p["dayRatio"])).Style(s.TextColor(changeColor(p["dayRatio"])))
					})
				})
			}
		})
	})
}

func (d *Desk) plants(r record, compact bool) {
	env := r.obj("env")
	state := "Live"
	switch {
	case !r.flag("connected"):
		state = "Waiting"
	case !r.flag("mainOnline"):
		state = "Offline"
	case env["stale"] != false:
		state = "Stale environment"
	}
	d.compactText(state)
	ui.Row().Style(row, s.Wrap(true), s.Justify(s.SpaceBetween)).Children(func() {
		for _, field := range []struct {
			key, unit string
			digits    int
		}{{"tempC", "°C", 1}, {"humidity", "%", 0}, {"pressureHpa", " hPa", 0}, {"lux", " lx", 0}} {
			ui.Text(measurement(env[field.key], field.digits, field.unit)).Style(d.heading(), s.FontSize(17))
		}
	})
	nodes := r.rows("nodes")
	if len(nodes) == 0 {
		d.hint("No plant readings.")
	}
	for i, node := range nodes {
		if compact && i > 1 {
			break
		}
		value := measurement(node["soilPercent"], 0, "%")
		if !node.flag("online") {
			value = "Offline"
		} else {
			fresh := r.flag("connected") && r.flag("mainOnline") && node["stale"] == false
			if !fresh || node.flag("soilStale") {
				value += " · Stale"
			}
			if fresh && node.flag("pump") {
				value += " · Watering"
			}
		}
		name := "Plant " + measurement(node["id"], 0, "")
		d.pair(name, value)
		if !compact && node.flag("online") {
			if n, ok := numeric(node["soilPercent"]); ok {
				d.progress(name+" soil moisture", 6, s.Palette.Accent, func() float64 { return n / 100 })
			}
		}
	}
}

func cover(data string) *ui.Bitmap {
	prefix, encoded, ok := strings.Cut(data, ",")
	if !ok || !strings.HasPrefix(prefix, "data:image/") || !strings.HasSuffix(prefix, ";base64") || len(encoded) > 1<<20 {
		return nil
	}
	buf, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil {
		return nil
	}
	b, _ := ui.DecodeBitmapScaled(buf, 256)
	return b
}

func (d *Desk) book(expanded bool, cell float32) {
	r := d.readings["weread"]
	var scroll *ui.ScrollState
	var excerpt ui.Element
	var quote string
	panel := ui.Column().Style(grow, stack, s.Justify(s.SpaceBetween)).Label("WeRead")
	if expanded {
		// Focus belongs to the reading panel. Route paging keys to its
		// excerpt even when the pointer is outside the scroll view.
		panel.Focusable().Label("Refresh highlight").Description("Press Enter or Space to refresh. Use Page Up, Page Down, Home or End to read.").OnKey(func(e ui.KeyEvent) bool {
			if e.Mods != 0 || scroll == nil {
				return false
			}
			h := excerpt.Bounds().H
			step := max(h-40, h/2)
			switch e.Key {
			case ui.KeyPageDown:
				scroll.ScrollTo(0, scroll.Y()+step)
			case ui.KeyPageUp:
				scroll.ScrollTo(0, scroll.Y()-step)
			case ui.KeyHome:
				scroll.ScrollTo(0, 0)
			case ui.KeyEnd:
				scroll.ScrollTo(0, scroll.MaxY())
			default:
				return false
			}
			return true
		})
		d.target(panel, func() {
			if len(panel.SelectedTexts()) == 0 && !r.busy.Peek() {
				d.refresh("weread", true)
			}
		})
	}
	panel.Children(func() {
		ui.Dynamic(func() {
			result := r.data.Get()
			h := result.obj("highlight")
			if h.text("markText") == "" {
				scroll = nil
				d.widgetHeading("WeRead", "book-open", 234)
				ui.Text(first(d.readingState(result, "weread"), "No saved highlights.")).Style(muted).Role(ui.RoleStatus)
				if expanded {
					d.hint("Click the reading to refresh.")
				}
				return
			}
			if expanded {
				if scroll == nil || quote != h.text("markText") {
					scroll = ui.NewScrollState()
					quote = h.text("markText")
				}
				excerpt = ui.ScrollView().Style(grow, s.Padding(4)).TrackScroll(scroll)
				excerpt.Children(func() {
					ui.Text(quote).Role(ui.RoleRegion).Label("Highlight excerpt").Style(s.FontSize(24)).Selectable()
				})
			} else {
				ui.Text(h.text("markText")).Style(grow, s.MaxLines(max(3, int((2*cell-125)/33))), s.Ellipsis("…"), s.FontSize(min(30, max(18, cell*.105))))
			}
			ui.Row().Style(row, s.Align(s.End)).Children(func() {
				ui.Column().Style(grow, s.Gap(4)).Children(func() {
					ui.Text(first(h.text("title"), "WeRead")).Style(d.heading(), s.FontSize(18), line)
					if h.text("author") != "" {
						d.compactText(h.text("author"))
					}
					if t := stamp(h["createTime"]); !t.IsZero() {
						d.compactText(t.Format("2006-01-02"))
					}
				})
				if b := cover(h.text("cover")); b != nil {
					w, h := b.Size()
					scale := min(72/float32(w), 96/float32(h))
					ui.Image(b).Style(s.Width(float32(w)*scale), s.Height(float32(h)*scale))
				}
			})
		})
	})
}
