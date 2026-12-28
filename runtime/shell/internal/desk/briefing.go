package desk

import (
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/FradSer/open-deskos/runtime/shell/assets"
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

var factIcons = map[string]string{
	"sessions": "terminal-2", "plants": "leaf", "weather": "weather-cloud",
	"mail": "mail", "calendar": "calendar", "tasks": "checkbox", "reading": "book-open",
	"portfolio": "chart-line", "quota": "gauge", "apps": "apps", "status": "info-circle",
}

func ideographic(r rune) bool {
	return unicode.Is(unicode.Han, r) || unicode.Is(unicode.Hangul, r) || unicode.Is(unicode.Hiragana, r) || unicode.Is(unicode.Katakana, r)
}

// An inline box lets the icon wrap with the first word. For scripts that
// need no word spaces, keep only the first character inside the box.
func factPrefix(text string) (string, string) {
	for i, r := range text {
		if i > 0 && unicode.IsSpace(r) {
			return text[:i], text[i:]
		}
		if ideographic(r) {
			end := i + utf8.RuneLen(r)
			return text[:end], text[end:]
		}
	}
	return text, ""
}

func (d *Desk) briefingText(items []record, plain string, g ui.Reader[gridSize]) {
	size := func() float32 {
		if g.Get().columns == 1 {
			return 16
		}
		return min(36, max(16, g.Get().cell*.095))
	}
	ui.RichText(func() {
		for i, item := range items {
			if i > 0 {
				ui.Text(" ")
			}
			segments := item.rows("segments")
			if len(segments) == 0 {
				ui.Text(item.text("text"))
				continue
			}
			for _, part := range segments {
				icon, text := factIcons[part.text("icon")], part.text("text")
				if icon == "" {
					ui.Text(text)
					continue
				}
				word, rest := factPrefix(strings.TrimSpace(text))
				if word == "" {
					continue
				}
				if strings.TrimLeftFunc(text, unicode.IsSpace) != text {
					ui.Text(" ")
				}
				// The first child supplies the baseline to RichText.
				// Reverse the row so that the icon still precedes the word.
				ui.Row().Style(s.Reverse(true), s.Align(s.Center), s.Gap(4)).Children(func() {
					ui.Text(word).Style(s.Dynamic(func() s.Attr { return iconLabel(size()) }), labelEdge(word))
					ui.Icon(func() *ui.SVG { return assets.Icon(icon, d.active.Get() == "pixel") }).Style(s.Size(func() s.Length { return s.Px(size()) }), s.TextColor(s.Palette.TextMuted))
				})
				if rest != "" {
					ui.Text(rest)
				}
				if strings.TrimRightFunc(text, unicode.IsSpace) != text {
					ui.Text(" ")
				}
			}
		}
	}).Role(ui.RoleStatus).Label(plain).Style(s.FontSize(size), s.MaxLines(4), s.Ellipsis("…"))
}
