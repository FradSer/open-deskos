package agentui

import (
	"fmt"
	"regexp"
	"strings"
	"unicode/utf8"

	"github.com/FradSer/open-deskos/runtime/shell/assets"
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/markdown"
)

// The same read-only components present a retained turn, a live response,
// a reported update or a suggestion. Only separate host projections bind actions.
type presentation struct {
	Text string
	UI   object
}

func first(candidates ...string) string {
	for _, text := range candidates {
		if strings.TrimSpace(text) != "" {
			return text
		}
	}
	return ""
}

func shorten(text string, limit int) string {
	if utf8.RuneCountInString(text) <= limit {
		return text
	}
	return string([]rune(text)[:limit]) + "…"
}

func readingSize() float32 {
	c := ui.Current()
	if !assets.HasCustomAppearance() {
		return c.Theme().FontSize
	}
	n := c.Size().Get()
	size := float32(16)
	if n.Width >= 700 && n.Height >= 520 {
		size = 18
	}
	if n.Width >= 1160 && n.Height >= 700 {
		size = 20
	}
	if n.Width >= 1600 && n.Height >= 980 {
		size = 24
	}
	return max(size, c.Theme().FontSize)
}

// Prose renders native Markdown without external images or link actions. An account
// link must come from the current Pi configuration request.
func Prose(text string) {
	if strings.TrimSpace(text) == "" {
		return
	}
	type typography struct {
		size  float32
		pixel bool
	}
	ui.DynamicOn(func() typography {
		id, custom := assets.CustomAppearance.Lookup(ui.Current().Theme())
		if !custom {
			return typography{}
		}
		return typography{readingSize(), id == "pixel"}
	}, func(t typography) {
		var th *markdown.Theme
		if t.size > 0 {
			th = &markdown.Theme{FontSize: t.size, LineHeight: 1.35, BlockSpacing: 0.5}
			if t.pixel {
				th.CodeFont = "Zpix"
				th.StrongWeight = s.Regular
				for i := range th.Headings {
					th.Headings[i].Weight = s.Regular
				}
			}
		}
		markdown.View(text, &markdown.Options{
			Theme: th, PreserveLineBreaks: true, OnLink: func(string) bool { return true },
		}).Style(s.Width(s.Fill), s.MinWidth(0))
	})
}

var technical = regexp.MustCompile("(?i)sha[-_\\s]?256|\\b[a-f0-9]{32,}\\b")

func field(node object, keys ...string) string {
	props, _ := node["props"].(object)
	for _, k := range keys {
		value, ok := props[k]
		if !ok || k == "type" {
			value = node[k]
		}
		switch value.(type) {
		case string, float64, bool:
			t := strings.TrimSpace(fmt.Sprint(value))
			if t == "" {
				continue
			}
			if technical.MatchString(t) {
				return "Value withheld."
			}
			return t
		}
	}
	return ""
}

func children(node object) []object {
	props, _ := node["props"].(object)
	var nodes []object
	for _, v := range []any{node["children"], props["children"], props["options"]} {
		if items, ok := v.([]any); ok {
			for _, entry := range items {
				if next, ok := entry.(object); ok {
					nodes = append(nodes, next)
				}
				if text, ok := entry.(string); ok {
					nodes = append(nodes, object{"type": "Option", "label": text})
				}
			}
			break
		}
	}
	return nodes
}

func contentText(node object) string {
	return field(node, "value", "text", "label", "summary", "title")
}
func contentValid(node object, depth int) bool {
	if depth > 8 {
		return false
	}
	switch field(node, "type") {
	case "Option":
		return field(node, "label", "text", "name") != ""
	case "Text", "Heading", "Badge", "Reading", "Metric", "Chip":
		if contentText(node) != "" {
			return true
		}
	case "Suggestion", "Suggestions", "Readings", "Row", "Stack", "OptionSet":
		for _, child := range children(node) {
			if contentValid(child, depth+1) {
				return true
			}
		}
	}
	return false
}

func body(text string, p *presentation) {
	if p == nil || field(p.UI, "type") != "Suggestion" || !contentValid(p.UI, 1) {
		Prose(text)
		return
	}
	Prose(p.Text)
	drawContent(p.UI, 1)
}

var dataSize = s.FontSize(func() float32 { return max(14, ui.Current().Theme().FontSize) })

func drawContent(node object, depth int) {
	if depth > 8 {
		return
	}
	kind := field(node, "type")
	color := s.Palette.Text
	tone := field(node, "tone")
	switch tone {
	case "warn":
		color = s.Palette.Danger
	case "good":
		color = s.Palette.Success
	}
	accent := s.When(tone == "good" || tone == "warn", s.BorderColor(color), s.BorderWidth(0, 0, 0, 3), s.PaddingLeft(8))
	switch kind {
	case "Heading":
		ui.Text(contentText(node)).Role(ui.RoleHeading).Level(2).
			Style(s.FontSize(func() float32 { return readingSize() + 2 }), accent)
	case "Text":
		Prose(contentText(node))
	case "Badge":
		// Model-provided status text can wrap. MyGo sidebar badges cannot.
		ui.Text(contentText(node)).Style(s.AlignSelf(s.Start), s.MaxWidth(s.Fill), accent,
			s.Background(color.Alpha(.08)), s.Padding(4, 8), s.Radius(func() float32 { return ui.Current().Theme().Radius }),
			assets.CustomStyle(s.FontSize(14)))
	case "Reading", "Metric", "Chip":
		label := field(node, "label", "name", "key")
		value := field(node, "value", "text", "reading", "metric")
		ui.DynamicOn(func() bool {
			return ui.Current().Size().Get().Width < 540 || len(value) > 64 || strings.ContainsAny(value, "\r\n")
		}, func(stacked bool) {
			group, align := ui.Row, s.Baseline
			if stacked {
				group, align = ui.Column, s.Stretch
			}
			group().Style(s.Gap(6), s.Align(align), s.MinWidth(0)).Children(func() {
				if label != "" {
					ui.Text(label).Style(dataSize, caption, s.When(!stacked, s.Width(s.Percent(34))))
				}
				if value != "" {
					ui.Text(value).Style(accent, s.When(!stacked, fill), s.FontSize(func() float32 {
						if kind != "Metric" {
							return max(14, readingSize())
						}
						if assets.HasCustomAppearance() {
							return 24
						}
						return max(24, ui.Current().Theme().Rem(1.5))
					}))
				}
			})
		})
	case "OptionSet":
		if label := field(node, "label", "ariaLabel", "name"); label != "" {
			ui.Text(label).Style(caption)
		}
		for _, item := range children(node) {
			drawContent(item, depth+1)
		}
	case "Option":
		if label := field(node, "label", "text", "name"); label != "" {
			ui.Text("• " + label).Style(s.FontSize(readingSize))
		}
		for _, item := range children(node) {
			drawContent(item, depth+1)
		}
	case "Divider":
		ui.Divider()
	case "Suggestion", "Suggestions", "Row", "Stack", "Readings":
		nodes := children(node)
		if kind == "Row" || kind == "Stack" && field(node, "direction") == "horizontal" {
			ui.Row().Style(row, s.Wrap(true)).Children(func() {
				for _, child := range nodes {
					if !contentValid(child, depth+1) {
						continue
					}
					if field(child, "type") == "Badge" {
						drawContent(child, depth+1)
						continue
					}
					ui.Column().Style(stack, s.Basis(180), s.Grow(1), s.MaxWidth(s.Fill)).Children(func() {
						drawContent(child, depth+1)
					})
				}
			})
			return
		}
		for i, child := range nodes {
			if field(child, "type") == "Divider" && (i == 0 || i == len(nodes)-1) {
				continue
			}
			drawContent(child, depth+1)
		}
	}
}
