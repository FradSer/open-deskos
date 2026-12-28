// Package assets contains the local artwork, fonts and shared layout of the Shell.
package assets

import (
	"embed"
	"encoding/json"
	"fmt"
	"sync"
	"time"

	"github.com/egoist/mygo/ui"
)

//go:embed layout.json appearance.json fonts/*.ttf fonts/*.woff2 icons.json onee/*.json
var Files embed.FS

func decode(name string, dst any) error {
	data, err := Files.ReadFile(name)
	if err != nil {
		return err
	}
	return json.Unmarshal(data, dst)
}

type Widget struct{ ID, OpensApp, Col, Row string }
type Page struct {
	ID, Name, Kind, Plugin  string
	GridRows, PlacementRows int
	Widgets                 []Widget
}
type Pose struct {
	Expression           string
	HoldMs, TransitionMs int
}
type Sequence struct {
	PlaybackMode string
	Steps        []Pose
}

var (
	Colors map[string]map[string]string
	Layout struct{ Pages []Page }
	Onee   struct{ Animations map[string]Sequence }
	icons  = map[string][2]*ui.SVG{}
	poses  = map[string][2]ui.ImageSource{}
)

var Load = sync.OnceValue(func() error {
	for _, font := range []struct{ file, name string }{
		{"zpix.ttf", "Zpix"}, {"NotoSansSC-Regular.ttf", "Noto Sans SC"}, {"Montserrat-Bold.ttf", "Montserrat"},
	} {
		bytes, err := Files.ReadFile("fonts/" + font.file)
		if err != nil {
			return err
		}
		if err = ui.RegisterFont(bytes, font.name); err != nil {
			return fmt.Errorf("font %s: %w", font.name, err)
		}
	}
	if err := decode("appearance.json", &Colors); err != nil {
		return err
	}
	if err := decode("layout.json", &Layout); err != nil {
		return err
	}
	var drawings map[string]struct{ Standard, Pixel string }
	if err := decode("icons.json", &drawings); err != nil {
		return err
	}
	for key, v := range drawings {
		icons[key] = [2]*ui.SVG{ui.MustParseSVG([]byte(v.Standard)), ui.MustParseSVG([]byte(v.Pixel))}
	}
	if err := decode("onee/onee.avatar.json", &Onee); err != nil {
		return err
	}
	var expressions map[string]string
	if err := decode("onee/poses.json", &expressions); err != nil {
		return err
	}
	for name, raw := range expressions {
		pose := ui.MustParseSVG([]byte(raw))
		// Sample the original pose on a 24-cell grid for the Pixel material.
		poses[name] = [2]ui.ImageSource{pose, ui.NewBitmap(pose.Image(24, 24, nil)).Pixelated()}
	}
	return nil
})

func Icon(id string, pixel bool) *ui.SVG {
	if pixel {
		return icons[id][1]
	}
	return icons[id][0]
}

func (seq Sequence) At(elapsed time.Duration, pixel bool) ui.ImageSource {
	var total int
	for _, step := range seq.Steps {
		total += step.HoldMs + step.TransitionMs
	}
	if total == 0 {
		return nil
	}
	ms := int(elapsed.Milliseconds())
	if seq.PlaybackMode == "loop" {
		ms %= total
	}
	for i, step := range seq.Steps {
		ms -= step.HoldMs + step.TransitionMs
		if ms < 0 || i == len(seq.Steps)-1 {
			pose := poses[step.Expression]
			if pixel {
				return pose[1]
			}
			return pose[0]
		}
	}
	return nil
}
