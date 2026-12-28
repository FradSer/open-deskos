package desk

import (
	"fmt"
	"image"
	"math"
	"testing"

	"github.com/FradSer/open-deskos/runtime/shell/assets"
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// Compare painted glyphs, not just layout boxes. The same letters either side
// of an inline object must share a baseline regardless of the font's leading.
func inkBounds(t *testing.T, img *image.RGBA, x0, x1 int) image.Rectangle {
	t.Helper()
	var box image.Rectangle
	bg := int(img.RGBAAt(0, 0).R)
	for y := 0; y < img.Bounds().Dy(); y++ {
		for x := max(x0, 0); x < min(x1, img.Bounds().Dx()); x++ {
			if v := int(img.RGBAAt(x, y).R) - bg; v > 50 || v < -50 {
				box = box.Union(image.Rect(x, y, x+1, y+1))
			}
		}
	}
	if box.Empty() {
		t.Fatalf("no ink at %d..%d, size %v", x0, x1, img.Bounds())
	}
	return box
}

func TestIconAlignment(t *testing.T) {
	if err := assets.Load(); err != nil {
		t.Fatal(err)
	}
	for _, example := range []struct {
		heading    bool
		text, word string
	}{
		{false, "HHH HHH", "HHH"}, {false, "日日", "日"}, {false, "中中", "中"},
		{true, "HHHH", "HHHH"}, {true, "日日", "日日"}, {true, "中中", "中中"},
	} {
		for _, cell := range []float32{164, 213, 384} {
			t.Run(fmt.Sprintf("heading=%v-%s-%.0f", example.heading, example.text, cell), func(t *testing.T) {
				d := New(Options{})
				tt := ui.NewTester(func() {
					d.bind()
					ui.Column().Style(s.Padding(10), s.Background(s.Palette.Background)).Children(func() {
						if example.heading {
							d.widgetHeading(example.text, "clock", cell)
						} else {
							item := record{"text": example.text, "segments": []any{record{"text": example.text, "icon": "mail"}}}
							d.briefingText([]record{item}, example.text, ui.NewSignal(gridSize{columns: 3, cell: cell}))
						}
					})
				}, 420, 124)
				defer tt.Close()
				tt.SetDark(true)
				for _, scale := range []float32{1, 1.25, 1.5, 2} {
					tt.SetScale(scale)
					for _, theme := range themes {
						d.selected.Set(theme.id)
						tt.Frame()
						r, ok := tt.Find(example.word)
						if !ok {
							t.Fatalf("no %s %v", example.word, tt.Texts())
						}
						// Divide the gap so that side bearings stay with the word.
						img := tt.Image()
						a, b := int(math.Round(float64(r.X*scale))), int(math.Round(float64((r.X+r.W)*scale)))
						split := a - int(2*scale)
						icon := inkBounds(t, img, 0, split)
						word := inkBounds(t, img, split, b)
						center := float64(word.Min.Y+word.Max.Y-icon.Min.Y-icon.Max.Y) / 2 / float64(scale)
						var jump float64
						if !example.heading {
							tail := inkBounds(t, img, b, img.Bounds().Dx())
							jump = float64(tail.Max.Y-word.Max.Y) / float64(scale)
						}
						if math.Abs(center) > 1 || math.Abs(jump) > 0.5 {
							t.Errorf("%s @%g: center=%.2f, jump=%.2f icon %v text %v", theme.id, scale, center, jump, icon, word)
						}
					}
				}
				checkUI(t, tt)
			})
		}
	}
}
