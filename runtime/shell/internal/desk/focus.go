package desk

import (
	"fmt"
	"math"
	"slices"
	"time"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// The session belongs to the desk. Closing a surface never changes its deadline.
type timer struct {
	mode, phase                            string
	focus, remaining, rounds, count, total int
	end                                    time.Time
}

func newTimer() timer { return timer{focus: 25 * 60}.prepare("Focus") }
func (t timer) duration() int {
	switch t.phase {
	case "Short break":
		return 5 * 60
	case "Long break":
		return 15 * 60
	default:
		return t.focus
	}
}

func (t timer) prepare(phase string) timer {
	if phase == "Focus" && t.rounds == 4 {
		t.rounds = 0
	}
	t.phase, t.mode, t.end = phase, "idle", time.Time{}
	t.remaining = t.duration()
	return t
}

func (t timer) settle(now time.Time) timer {
	if t.mode != "running" {
		return t
	}
	t.remaining = max(0, int(math.Ceil(t.end.Sub(now).Seconds())))
	if t.remaining == 0 {
		t.mode, t.end = "completed", time.Time{}
		if t.phase == "Focus" {
			t.rounds++
			t.count++
			t.total += t.focus
		}
	}
	return t
}

func (t timer) next() string {
	if t.phase != "Focus" {
		return "Focus"
	}
	if t.rounds == 4 {
		return "Long break"
	}
	return "Short break"
}
func (t timer) canSkip() bool { return (t.phase == "Focus") == (t.mode == "completed") }
func (t timer) action(now time.Time, action string) timer {
	t = t.settle(now)
	switch action {
	case "Start", "Resume":
		if t.mode != "idle" && t.mode != "paused" {
			return t
		}
	case "Pause":
		if t.mode == "running" {
			t.mode, t.end = "paused", time.Time{}
		}
		return t
	case "Continue":
		if t.mode != "completed" {
			return t
		}
		t = t.prepare(t.next())
	case "Skip break":
		if !t.canSkip() {
			return t
		}
		t = t.prepare("Focus")
	case "Reset":
		return t.prepare("Focus")
	default:
		return t
	}
	t.mode = "running"
	t.end = now.Add(time.Duration(t.remaining) * time.Second)
	return t
}

func (t timer) label() string {
	switch t.mode {
	case "running":
		if t.phase == "Focus" {
			return "Focusing"
		}
	case "paused":
		return "Paused"
	case "completed":
		return "Completed"
	}
	return t.phase
}
func (t timer) text() string { return fmt.Sprintf("%02d:%02d", t.remaining/60, t.remaining%60) }

func (d *Desk) dial(size float32) {
	dial := ui.Column().Style(s.Width(size), s.Height(size), s.Align(s.Center), s.Justify(s.Center), s.Gap(4))
	ui.Watch(d.timer.Get, func(_, _ timer) { dial.Repaint() })
	ui.Watch(d.active.Get, func(_, _ string) { dial.Repaint() })
	dial.Draw(func(p *ui.Painter, r ui.Rect) {
		t := d.timer.Peek()
		color := s.Palette.Accent
		if t.mode == "idle" {
			color = s.Palette.BorderStrong
		}
		if d.active.Peek() == "pixel" {
			drawPixelDial(p, r, t, color)
			return
		}
		width := max(4, size*.043)
		radius := (min(r.W, r.H) - width) / 2
		if radius <= 0 {
			return
		}
		var ring [121][2]float32
		for i := range ring {
			a := float64(i) * math.Pi / 60
			ring[i] = [2]float32{r.X + r.W/2 + radius*float32(math.Sin(a)), r.Y + r.H/2 - radius*float32(math.Cos(a))}
		}
		p.StrokePolyline(ring[:], width, s.Palette.Border)
		p.StrokePolyline(ring[:1+120*t.remaining/t.duration()], width, color)
	}).Children(func() {
		ui.Text(func() string { return d.timer.Get().text() }).Style(line, d.numeral(), s.FontSize(size*.229))
		if size >= 110 {
			ui.Text(func() string { return d.timer.Get().label() }).Style(muted, line)
		}
	})
}

// Sample the circle on a 32 by 32 grid. The origin and step are whole
// pixels, so a resize never leaves a blurred arc or partially filled cell.
func drawPixelDial(p *ui.Painter, r ui.Rect, t timer, color s.Color) {
	step := float32(math.Floor(float64(min(r.W, r.H)) / 32))
	if step < 1 {
		return
	}
	center := r.Center()
	x, y := float32(math.Round(float64(center.X))), float32(math.Round(float64(center.Y)))
	end := 120 * t.remaining / t.duration()
	for i := 119; i >= 0; i-- {
		angle := float64(i) * math.Pi / 60
		left := x + step*float32(math.Round(15*math.Sin(angle))-1)
		top := y - step*float32(math.Round(15*math.Cos(angle))+1)
		fill := s.Palette.Border
		if i < end {
			fill = color
		}
		p.Fill(ui.Rect{X: left, Y: top, W: step * 2, H: step * 2}, fill, 0)
	}
}

func (d *Desk) focusDurations(controls s.Attr) {
	minutes := []int{15, 25, 45}
	labels := make([]string, len(minutes))
	for i, m := range minutes {
		labels[i] = fmt.Sprintf("%d min", m)
	}
	choose := func(m int) {
		t := d.timer.Peek()
		if t.mode == "idle" && t.focus != m*60 {
			t.focus = m * 60
			d.timer.Set(t.prepare("Focus"))
		}
	}
	ui.Show(d.system, func() {
		selected := ui.NewSignal(slices.Index(minutes, d.timer.Peek().focus/60))
		group := ui.Segmented(selected, labels...)
		group.Label("Focus duration").Style(s.Width(s.Fill), s.MaxWidth(330), s.Wrap(true))
		ui.Watch(selected.Get, func(i, _ int) { choose(minutes[i]) })
		for i := range minutes {
			d.remoteTarget(group.Choice(i).Style(s.Grow(1), s.MinWidth(s.MaxContent), s.MinHeight(44), s.PaddingX(4)), func() { selected.Set(i) })
		}
	}, func() {
		ui.Row().Style(controls).Label("Focus duration").Children(func() {
			for i, m := range minutes {
				d.button(labels[i], func() { choose(m) }).
					Style(s.When(func() bool { return d.timer.Get().focus == m*60 }, s.BorderColor(s.Palette.Accent), s.BorderWidth(2)))
			}
		})
	})
}

func (d *Desk) timerView() {
	c := ui.Current()
	d.title("Pomodoro")
	run := func(action string) func() {
		return func() {
			d.timer.Update(func(t timer) timer { return t.action(c.Now(), action) })
		}
	}
	scroll := ui.ScrollView().Style(grow, s.Align(s.Center), s.Gap(16), s.Padding(4))
	size := scroll.Size()
	scroll.Children(func() {
		ui.DynamicOn(func() float32 { r := size.Get(); return max(96, min(296, r.Width-16, r.Height-226)) }, d.dial)
		ui.Text(func() string {
			t := d.timer.Get()
			return fmt.Sprintf("%s · Round %d of 4", t.phase, min(4, t.rounds+boolInt(t.phase == "Focus" && t.mode != "completed")))
		}).Style(muted)
		ui.DynamicOn(func() string { return d.timer.Get().mode }, func(mode string) {
			t := d.timer.Peek()
			controls := s.Of(row, s.Width(s.Fill), s.Wrap(true), s.Justify(s.Center))
			if mode == "idle" {
				d.focusDurations(controls)
			}
			ui.Row().Style(controls).Children(func() {
				action := map[string]string{"idle": "Start", "running": "Pause", "paused": "Resume", "completed": "Continue"}[mode]
				label := action
				if mode == "completed" {
					label = "Start " + t.next()
				}
				d.target(ui.PrimaryButton(label).Style(s.MinHeight(44), s.MinWidth(96)), run(action))
				if mode != "idle" {
					d.button("Reset", run("Reset"))
				}
				if t.canSkip() {
					d.button("Skip break", run("Skip break"))
				}
			})
		})
		ui.Text(func() string {
			t := d.timer.Get()
			return fmt.Sprintf("Completed · %d blocks · %d min", t.count, t.total/60)
		}).Style(muted)
	})
}
func boolInt(v bool) int {
	if v {
		return 1
	}
	return 0
}

func yearProgress(now time.Time) (float32, int) {
	start := time.Date(now.Year(), 1, 1, 0, 0, 0, 0, now.Location())
	end := start.AddDate(1, 0, 0)
	return float32(now.Sub(start).Seconds() / end.Sub(start).Seconds()), end.AddDate(0, 0, -1).YearDay()
}

func (d *Desk) yearView() {
	d.title("Year progress")
	day := ui.NewSignal(d.now.Peek())
	ui.Watch(func() int { return d.now.Get().YearDay() }, func(dayNum, prev int) { day.Set(d.now.Peek()) })
	ui.ScrollView().Style(grow, stack, s.Padding(6)).Children(func() {
		ui.Text(func() string {
			n := d.now.Get()
			p, _ := yearProgress(n)
			return fmt.Sprintf("%d   %.3f%%", n.Year(), p*100)
		}).Style(d.numeral(), s.FontSize(34))
		d.progress("Year elapsed", 10, s.Palette.Accent, func() float64 { p, _ := yearProgress(d.now.Get()); return float64(p) })
		ui.Text(func() string {
			n := d.now.Get()
			_, days := yearProgress(n)
			return fmt.Sprintf("%s  ·  Day %d of %d", n.Format("Monday, January 2"), n.YearDay(), days)
		}).Style(muted)
		ui.Calendar(day).Style(s.AlignSelf(s.Center))
		d.button("Today", func() { day.Set(d.now.Peek()) }).Style(s.AlignSelf(s.Center))
	})
}
