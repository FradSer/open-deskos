package assets

import (
	"crypto/sha256"
	"fmt"
	"testing"
	"time"
)

func TestBundledAssets(t *testing.T) {
	if err := Load(); err != nil {
		t.Fatal(err)
	}
	if len(Layout.Pages) != 5 || len(Layout.Pages[2].Widgets) != 6 {
		t.Fatal("missing desk pages")
	}
	for name, sha := range map[string]string{"zpix.ttf": "fb18664ac66d1c6f09c2663b4c1a049f9a00e678f12bfc1c080679aa8e4951d4", "zpix.woff2": "68a563e2da1b64578da2d61f6f951ad166f2717e69cae09dc456683e4e329952"} {
		data, err := Files.ReadFile("fonts/" + name)
		if err != nil || fmt.Sprintf("%x", sha256.Sum256(data)) != sha {
			t.Fatal(name)
		}
	}
	for id, pair := range icons {
		for _, svg := range pair {
			if svg == nil || len(svg.Unsupported()) > 0 {
				t.Errorf("%s: %v", id, svg.Unsupported())
			}
		}
	}
	for key, seq := range Onee.Animations {
		if len(seq.Steps) == 0 || seq.At(time.Minute, true) == nil || seq.At(0, false) == nil {
			t.Error(key)
		}
		for _, step := range seq.Steps {
			if poses[step.Expression][0] == nil {
				t.Error(step.Expression)
			}
		}
	}
}
