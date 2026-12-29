package desk

import (
	"fmt"
	"math"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/FradSer/open-deskos/runtime/shell/assets"
	"github.com/egoist/mygo"
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/mobile"
)

var (
	grow     = s.Of(s.Grow(1), s.MinWidth(0), s.MinHeight(0))
	row      = s.Of(s.Gap(8), s.Align(s.Center), s.MinWidth(0))
	splitRow = s.Of(row, s.Wrap(true), s.Justify(s.SpaceBetween), s.NoShrink(true))
	stack    = s.Of(s.Gap(12), s.Align(s.Stretch), s.MinWidth(0))
	muted    = s.Of(s.TextColor(s.Palette.TextMuted), assets.CustomStyle(s.FontSize(14)))
	line     = s.Of(s.NoWrap(true), s.Ellipsis("…"), s.MinWidth(0))
	whole    = s.Of(s.Width(s.Fill), s.Height(s.Fill))
)

func (d *Desk) View() {
	c := ui.Current()
	d.viewport = c.Size()
	d.bind()
	d.shortcuts()
	seconds := 0
	var cancel func()
	var tick func()
	tick = func() {
		now := c.Now()
		d.now.Set(now)
		d.timer.Update(func(v timer) timer { return v.settle(now) })
		seconds++
		if d.online.Peek() {
			d.refreshAll(seconds)
		}
		cancel = c.After(time.Second, tick)
	}
	cancel = c.After(time.Second, tick)
	ui.OnCleanup(func() { cancel() })
	var gestures *deskGestures
	c.Root().Style(d.backdrop())
	root := ui.Column().Style(whole, s.Align(s.Stretch), s.Overflow(s.Clip))
	root.OnTouch(func(t ui.Touch) {
		if gestures != nil {
			gestures.touch(t)
		}
	}).Children(func() {
		d.toolbar()
		ui.Show(func() bool { return d.notice.Get() != "" }, func() {
			ui.Row().Style(row, s.PaddingX(12), s.When(d.system, s.Background(s.Palette.Background))).Children(func() {
				ui.Text(d.notice).Role(ui.RoleStatus).Style(grow, s.TextColor(s.Palette.Danger), s.MaxLines(2))
				ui.Button("Dismiss").OnClick(func() { d.notice.Set("") })
			})
		})
		ui.Row().Style(grow, s.Basis(0), s.Align(s.Stretch), s.Gap(12), s.When(d.system, s.Gap(6), s.Background(s.Palette.Background)), s.Padding(0, 12, 8)).Children(func() {
			ui.Show(d.showAgent, func() {
				d.surface(ui.Column()).Style(s.Width(func() s.Length { return s.Px(d.agentWidth()) }), s.MinWidth(0), s.MinHeight(0)).Label("Personal Agent").Children(d.agent.View)
				ui.Show(func() bool { return d.system() && d.showDesk() }, func() { ui.Divider() })
			})
			ui.Show(d.showDesk, func() {
				ui.Column().Style(grow, s.Basis(0), s.Align(s.Stretch), s.Overflow(s.Clip)).Children(func() {
					ui.DynamicOn(d.app.Get, func(id string) {
						g := d.newGestures(root, id)
						gestures = g
						ui.OnCleanup(func() {
							if gestures == g {
								gestures = nil
							}
						})
						if id == "" {
							d.home(g)
						} else {
							d.application(id, g)
						}
						if id != "" || !d.Mobile {
							d.handle(g)
						}
					})
				})
			})
		})
	})
	d.appearancePicker()
}

func (d *Desk) compact() bool { return d.viewport.Get().Width < 914 }
func (d *Desk) showAgent() bool {
	return !d.disabled.Get()["odk.page.personal-agent"] && (!d.compact() || d.agentOnly.Get())
}
func (d *Desk) showDesk() bool { return !d.compact() || !d.showAgent() }
func (d *Desk) agentWidth() float32 {
	size := d.viewport.Get()
	w := size.Width - 24
	if d.compact() {
		return w
	}
	// Keep a square canvas for the three columns and the Overview row.
	return max(338, min(w*.49, w-12-max(536, size.Height-104)))
}

// ToolbarHeight centers the host controls beside a 44-unit action.
const ToolbarHeight = 52

func (d *Desk) toolbar() {
	c := ui.Current()
	insets := c.TitleBar()
	width := func() float32 {
		bar := insets.Get()
		return d.viewport.Get().Width - bar.Left - bar.Right
	}
	iconButton := func(id, label string, action func()) ui.Element {
		return ui.Button("").Style(s.MinWidth(44), s.MinHeight(44), assets.CustomStyle(s.Padding(8))).Label(label).Tooltip(label).OnClick(action).Children(func() { d.icon(id, 22) })
	}
	label := func(font s.Attr) s.Attr {
		return s.Dynamic(func() s.Attr {
			if d.system() {
				return iconLabel(0)
			}
			return s.Of(s.PaddingX(8), iconLabel(16), font)
		})
	}
	navigation := func() {
		ui.Show(func() bool { return d.compact() && !d.disabled.Get()["odk.page.personal-agent"] }, func() {
			ui.DynamicOn(d.agentOnly.Get, func(agent bool) {
				if agent {
					iconButton("apps", "Show desk", func() { d.agentOnly.Set(false) })
				} else {
					iconButton("message", "Show Personal Agent", func() { d.agentOnly.Set(true) })
				}
			})
		})
	}
	connection := func() {
		// Icons have fixed touch targets. Budget the two variable-width
		// labels in units of the host's text scale before the toolbar overflows.
		labelWidth := func() float32 { return width() / max(1, c.Preferences().TextScale) }
		ui.Show(func() bool { return d.status.Get() != "" && labelWidth() > 520 }, func() {
			ui.Text(d.status).Style(line, iconLabel(0), muted).Role(ui.RoleStatus)
		})
		ui.Show(func() bool { return d.status.Get() == "Service unavailable" && d.Retry != nil }, func() {
			retry := func() {
				if d.status.Peek() != "Service unavailable" {
					return
				}
				d.status.Set("Connecting")
				d.Retry()
			}
			ui.Show(func() bool { return labelWidth() > 720 }, func() {
				ui.Button("Reconnect").Style(s.MinHeight(44)).OnClick(retry)
			}, func() { iconButton("refresh", "Reconnect", retry) })
		})
	}
	actions := func() {
		if d.HomeSettings != nil {
			ui.Show(func() bool { return d.HomeVisible == nil || d.HomeVisible() }, func() {
				iconButton("server", "Home settings", d.HomeSettings)
			})
		}
		ui.Show(func() bool {
			return !d.Mobile && !d.disabled.Get()["odk.status.pi-sessions"] && width() > 680
		}, func() {
			ui.Button("").Label("Find Agent Sessions").Tooltip("Agent Sessions").OnClick(func() {
				if d.app.Peek() == "" {
					d.source = "pi-sessions"
					d.selectPage("home")
					c.After(0, func() { d.restoreFocus("pi-sessions") })
				}
			}).Style(row, s.Height(44)).Children(func() {
				d.icon("terminal-2", 20)
				ui.Text(func() string {
					r := d.readings["pi-sessions"].data.Get()
					if !r.flag("ok") {
						return "—"
					}
					return strconv.Itoa(len(liveSessions(r)))
				}).Style(iconLabel(0))
			})
		})
		ui.Show(func() bool { return d.gamepad.Get() && !d.disabled.Get()["odk.status.gamepad"] }, func() {
			d.drawIcon("device-gamepad-2", "Gamepad connected", 22, s.Palette.Text)
		})
		ui.Show(func() bool { return !d.disabled.Get()["odk.status.connection"] && width() > 460 }, func() {
			ui.DynamicOn(d.netAvailable.Get, func(up bool) {
				if up {
					d.drawIcon("wifi", "Network connected", 20, s.Palette.Text)
				} else {
					d.drawIcon("wifi-off", "Network unavailable", 20, s.Palette.Text)
				}
			})
		})
		ui.Show(func() bool {
			return !d.disabled.Get()["odk.status.peripherals"] && !d.Mobile && width() > 420
		}, d.peripheralsButton)
		if !d.Mobile {
			iconButton("apps", "Built-in views", func() { d.open("app-manager") })
		}
		settings := iconButton("settings", "Appearance", func() { d.picker.Set(true) })
		if !d.Mobile {
			settings.ContextMenu(d.appearanceMenu)
		}
	}
	if !d.Mobile {
		toolbar := ui.Toolbar(func() {
			navigation()
			ui.Show(func() bool { return !d.compact() && (d.TitleBar != mygo.TitleBarDefault || !d.system()) }, func() {
				ui.Text("Open DeskOS").Style(label(d.heading()), s.When(func() bool {
					return d.TitleBar == mygo.TitleBarHiddenInset && d.system()
				}, s.FontWeight(s.Semibold)))
			})
			connection()
			ui.Spacer()
			if d.Development != nil {
				ui.Show(d.Development, func() { ui.Text("Development").Style(line, iconLabel(0), muted, s.MaxWidth(100)) })
			}
			actions()
			ui.Show(func() bool { return !d.disabled.Get()["odk.status.clock"] && width() > 390 }, func() {
				ui.Text(func() string { return d.now.Get().Format("15:04") }).Style(label(d.numeral()))
			})
		}).Label("Desk controls").Style(s.Width(s.Fill), s.MinHeight(ToolbarHeight), s.PaddingX(12))
		if d.TitleBar == mygo.TitleBarHiddenInset {
			toolbar.DragWindow().Style(s.Dynamic(func() s.Attr {
				bar := insets.Get()
				padding := float32(12)
				if width() < 320 {
					padding = 8
				}
				return s.Of(s.MinHeight(max(ToolbarHeight, bar.Height)), s.PaddingLeft(bar.Left+padding), s.PaddingRight(bar.Right+padding))
			}))
		}
		return
	}
	ui.DynamicOn(func() bool { return d.Development != nil && d.Development() }, func(development bool) {
		title := "Open DeskOS"
		if development {
			title = "Development"
		}
		mobile.TopBar(mobile.TopBarOptions{
			Title:   title,
			Leading: func() { ui.Toolbar(navigation).Style(s.Padding(0)) },
			Trailing: func() {
				// Use half of the TopBar gap for long titles. Keep both 44-unit targets.
				ui.Toolbar(func() { connection(); actions() }).Style(s.Padding(0), s.Gap(0), s.MarginStart(-2))
			},
		}).Label("Desk controls").Hidden(func() bool {
			// Give the draft and its actions the full height above a landscape keyboard.
			insets := c.SafeArea().Get()
			return d.showAgent() && d.viewport.Get().Height-insets.Top-insets.Bottom < 180
		})
	})
}

func (d *Desk) home(gestures *deskGestures) {
	// Keep the Overview out of the pager. Only the area below it changes.
	body := ui.ScrollView().Style(grow, s.Basis(0), s.Width(s.Fill), s.Align(s.Center), s.Gap(12), s.Padding(4))
	gestures.bindPages(body)
	size := body.Size()
	metric := ui.NewMemo(func() gridSize { return fitGrid(size.Get(), d.dataSize(14)) })
	body.Children(func() {
		d.packageFeedback(s.Width(func() s.Length { return s.Px(metric.Get().width()) }))
		ui.Show(func() bool { return !d.disabled.Get()["odk.page.dashboard"] }, func() {
			ui.Column().Label("Overview").Style(s.Width(func() s.Length { return s.Px(metric.Get().width()) }),
				s.MinHeight(func() s.Length { return s.Px(metric.Get().overview) }),
				s.Justify(s.Center), s.PaddingX(8), s.Gap(10), s.Overflow(s.Clip)).
				Children(func() { d.overview(metric) })
		})
		ui.DynamicOn(d.page.Get, func(id string) { d.grid(id, metric, gestures) })
	})
}

type gridSize struct {
	columns        int
	cell, overview float32
}

func (g gridSize) width() float32 { return g.cell*float32(g.columns) + 12*float32(g.columns-1) }
func fitGrid(size ui.Size, fontSize float32) gridSize {
	w, h := size.Width-8, size.Height-8
	// Reserve room for the heading, readings and units when host text grows.
	minCell := max(164, 9.5*fontSize)
	cols := min(3, max(1, int((w+12)/(minCell+12))))
	cell := (w - 12*float32(cols-1)) / float32(cols)
	if cols == 3 {
		cell = min(cell, max(minCell, (h-24)/3))
	}
	cell = max(0, float32(math.Floor(float64(cell))))
	header := cell
	switch cols {
	case 1:
		header = min(cell, 132)
		cell = min(cell, max(minCell, h-12-header))
	case 2:
		header = min(cell, max(116, h-12-cell))
	case 3:
		header = min(cell, max(116, h-24-cell*2))
	}
	return gridSize{cols, cell, header}
}
func axis(spec string) (int, int) {
	a, b, _ := strings.Cut(spec, "/")
	x, _ := strconv.Atoi(strings.TrimSpace(a))
	end, _ := strconv.Atoi(strings.TrimSpace(b))
	return max(x, 1), max(1, end-x)
}

func (d *Desk) grid(id string, metric ui.Reader[gridSize], gestures *deskGestures) {
	page := func() assets.Page {
		for _, p := range d.desktop.Get() {
			if p.ID == id {
				return p
			}
		}
		return assets.Page{}
	}
	width := s.Width(func() s.Length { return s.Px(metric.Get().width()) })
	name := func() string { return page().Name }
	if strings.HasPrefix(id, "installed:") {
		height := s.Height(func() s.Length { return s.Px(metric.Get().cell*2 + 12) })
		d.documentFrame().Style(width, height, s.Align(s.Stretch)).Label(name).Children(func() { d.renderPackage(id) })
		return
	}
	ordered := func() []assets.Widget {
		widgets := slices.Clone(page().Widgets)
		slices.SortStableFunc(widgets, func(a, b assets.Widget) int {
			xa, _ := axis(a.Col)
			ya, _ := axis(a.Row)
			xb, _ := axis(b.Col)
			yb, _ := axis(b.Row)
			return (ya-yb)*32 + xa - xb
		})
		return widgets
	}
	columns := s.Dynamic(func() s.Attr {
		g := metric.Get()
		return s.Columns(s.Repeat(g.columns, s.Fixed(g.cell)))
	})
	ui.Box().Label(name).Style(gestures.pageOffset(), width, columns, s.Gap(12)).Children(func() {
		ui.For(ordered, func(w assets.Widget) string { return w.ID }, func(w assets.Widget) {
			x, span := axis(w.Col)
			y, rows := axis(w.Row)
			place := s.Dynamic(func() s.Attr {
				g := metric.Get()
				width, height := min(span, g.columns), rows
				if g.columns < 3 && width > 1 && height == 1 {
					height = 2
				}
				size := s.Of(s.ColumnSpan(width), s.RowSpan(height), s.Height(float32(height)*(g.cell+12)-12))
				if g.columns == 3 {
					return s.Of(size, s.ColumnStart(x), s.RowStart(y))
				}
				return size
			})
			if w.OpensApp == "" {
				d.documentFrame().Style(place, s.Align(s.Stretch), s.Justify(s.Center)).Children(func() { d.renderPackage(w.ID) })
				return
			}
			id := w.OpensApp
			card := d.surface(ui.Button("")).Key(id).Label("Open "+info(id).name).
				Style(place, s.Direction(s.Vertical), s.Align(s.Stretch), s.Padding(0), s.MinWidth(0),
					assets.CustomStyle(s.Hover(s.Background(s.Palette.Surface), s.BorderColor(s.Palette.BorderStrong)))).
				Disabled(func() bool { return d.disabled.Get()["odk.app."+id] })
			d.target(card, func() {
				if !d.disabled.Peek()["odk.app."+id] {
					d.open(id)
				}
			})
			d.targets[len(d.targets)-1].id = id
			if d.source == id {
				card.AutoFocus(ui.FocusOptions{FocusVisible: true})
				d.source = ""
			}
			card.Children(func() {
				ui.DynamicOn(func() float32 { return metric.Get().cell }, func(cell float32) {
					if cell <= 0 {
						return
					}
					ui.Errored(func(err error, retry func()) { ui.Text("Reading unavailable").Style(muted) }, func() {
						d.widget(id, cell, card)
					})
				})
			})
		})
	})
}

func (d *Desk) overview(g ui.Reader[gridSize]) {
	fullDate := func() string { return d.now.Get().Format("Monday, January 2") }
	ui.Text(func() string {
		if g.Get().columns == 1 {
			return d.now.Get().Format("Mon, Jan 2")
		}
		return fullDate()
	}).Role(ui.RoleHeading).Level(2).Label(fullDate).Style(d.heading(), line, s.FontSize(func() float32 {
		if g.Get().columns == 1 {
			return 24
		}
		return min(40, max(20, g.Get().cell*.134))
	}))
	ui.Dynamic(func() {
		b := d.briefing.Get()
		label := map[string]string{"": "Waiting for Personal Agent…", "loading": "Updating overview…", "unavailable": "Personal Agent unavailable", "stale": "Previous briefing", "error": "Could not update the briefing.", "empty": "No new briefing."}[b.text("state")]
		var lines []string
		for _, item := range b.rows("items") {
			if text := item.text("text"); text != "" {
				lines = append(lines, text)
			}
		}
		if len(lines) == 0 && label == "" {
			label = "No new briefing."
		}
		if len(lines) > 0 {
			d.briefingText(b.rows("items"), strings.Join(lines, " "), g)
		}
		if label != "" {
			ui.Text(label).Role(ui.RoleStatus).Style(muted)
		}
	})
}

func (d *Desk) NetAvailable(up bool) { d.netAvailable.Set(up) }

func (d *Desk) restoreFocus(id string) {
	for _, t := range d.targets {
		if t.id == id {
			t.element.Focus(ui.FocusOptions{FocusVisible: true})
			d.source = ""
			return
		}
	}
}

func (d *Desk) title(value string) {
	ui.Text(value).Role(ui.RoleHeading).Level(2).Style(d.titleSize(22), d.heading(), s.MaxWidth(s.Fill))
}
func (d *Desk) section(value string) ui.Element {
	return ui.Text(value).Role(ui.RoleHeading).Level(3).Style(assets.CustomStyle(s.FontSize(17)), d.heading())
}
func (d *Desk) hint(label string) { ui.Text(label).Style(muted) }
func (d *Desk) pair(label, value string) {
	ui.Row().Style(splitRow).Children(func() {
		ui.Text(label).Style(muted)
		ui.Text(first(value, "—")).Style(s.MinWidth(0), s.FontSize(func() float32 { return d.dataSize(15) }), s.TextAlign(s.End)).Selectable()
	})
}

func (d *Desk) application(id string, gestures *deskGestures) {
	panel := d.surface(ui.Column()).Label(info(id).name).Style(grow, s.Basis(0), s.Align(s.Stretch), s.Gap(10),
		s.Padding(func() float32 {
			if d.viewport.Get().Width < 600 {
				return 12
			}
			return 20
		}))
	gestures.bindApp(panel)
	panel.Children(func() {
		ui.Errored(func(_ error, reset func()) {
			d.hint("This view is unavailable.")
			d.button("Try again", reset)
		}, func() {
			switch id {
			case "app-manager":
				d.catalogView()
			case "pi-sessions":
				d.sessionApp()
			case "pomodoro":
				d.timerView()
			case "year":
				d.yearView()
			case "devices":
				d.deviceApp()
			default:
				d.readingApp(id)
			}
		})
	})
}

func placementIssue(app record) string {
	reason := "The placement is unavailable."
	switch app.text("placementError") {
	case "occupied-placement":
		reason = "A built-in tile occupies this cell."
	case "desktop-full":
		reason = "The desk is full."
	case "unavailable-page":
		reason = "The page is unavailable."
	case "invalid-placement":
		reason = "The placement does not fit."
	}
	return first(app.text("name"), app.text("id")) + " · " + reason
}

func (d *Desk) packageFeedback(width s.Attr) {
	ui.Show(d.packageUnavailable.Get, func() {
		ui.Row().Style(row, width, s.Wrap(true)).Children(func() {
			ui.Text(func() string {
				if len(d.packages.Get()) > 0 {
					return "Installed apps unavailable. The displayed list is stale."
				}
				return "Installed apps unavailable."
			}).Role(ui.RoleStatus).Style(grow, s.TextColor(s.Palette.Danger))
			d.button("Refresh", func() {
				if !d.packageBusy.Peek() {
					d.loadPackages()
				}
			}).Label("Refresh installed apps").Disabled(d.packageBusy.Get)
		})
	})
	ui.Dynamic(func() {
		issues := d.placementIssues.Get()
		if len(issues) == 0 {
			return
		}
		details := func() {
			for _, issue := range issues {
				ui.Text(issue).Role(ui.RoleStatus)
			}
			d.hint("Ask the Agent to move or remove the widget.")
		}
		if len(issues) == 1 {
			ui.Column().Style(width, s.Gap(4), s.Align(s.Stretch)).Children(details)
			return
		}
		ui.Collapsible(fmt.Sprintf("%d unplaced widgets", len(issues)), ui.NewSignal(false), details).Style(width)
	})
}

func (d *Desk) catalogView() {
	d.title("Built-in views")
	ui.SearchField(&d.catalogQuery).Placeholder("Find a view").Label("Find a view").Style(s.MinHeight(44))
	ui.ScrollView().Style(grow, stack).Children(func() {
		d.packageFeedback(s.Width(s.Fill))
		ui.Dynamic(func() {
			filter := strings.ToLower(strings.TrimSpace(d.catalogQuery.Get()))
			catalog := d.catalog.Get()
			if d.catalogBusy.Get() {
				d.hint("Loading built-in views…")
				return
			}
			if catalog == nil && d.online.Get() {
				d.hint("Could not load built-in views.")
				d.button("Reload", d.loadCatalog)
				return
			}
			count := 0
			for _, app := range apps {
				state, listed := catalog[app.id]
				if app.id == "app-manager" || catalog != nil && !listed || d.disabled.Get()["odk.app."+app.id] {
					continue
				}
				if !strings.Contains(strings.ToLower(app.name+" "+app.id), filter) {
					continue
				}
				count++
				d.target(ui.Button("").Label("Open "+app.name).Style(row, s.MinHeight(48), s.Justify(s.Start)), func() { d.open(app.id) }).Children(func() {
					d.icon(app.icon, 22)
					ui.Text(app.name).Style(iconText(app.name, 0))
					ui.Spacer()
					if state != "" {
						d.hint(state)
					}
				})
			}
			if count == 0 && filter == "" {
				d.hint("No built-in views available.")
			} else if count == 0 {
				d.hint("No matching views.")
			}
		})
	})
}
