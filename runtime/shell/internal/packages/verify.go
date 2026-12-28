package packages

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"sync"
	"time"

	"github.com/egoist/mygo"
)

type inspection struct {
	Token, HTML, Theme, Inspector string
	Preview                       bool
	Width, Height                 int
	Readings, API                 Object

	mu                     sync.Mutex
	populated, unavailable int
}

// Verify runs in a disposable process. It has no desk, service or device
// connection. Optional preview fixtures stay inside this process.
func (s *Server) Verify(input, output string) error {
	file, err := os.Open(input)
	if err != nil {
		return err
	}
	defer file.Close()
	var job inspection
	if err = json.NewDecoder(io.LimitReader(file, 2<<20)).Decode(&job); err != nil {
		return err
	}
	if job.Inspector == "" || len(job.HTML) == 0 || len(job.HTML) > 1<<20 ||
		job.Width < 1 || job.Width > 4096 || job.Height < 1 || job.Height > 4096 {
		return errors.New("invalid verification input")
	}
	doc := Object{"token": job.Token, "html": job.HTML, "theme": job.Theme,
		"width": job.Width, "height": job.Height, "inspector": job.Inspector}
	mygo.App.SetActivationPolicy(mygo.ActivationPolicyAccessory)
	result := make(chan Object, 1)
	finish := func(v Object) {
		select {
		case result <- v:
			mygo.App.Quit()
		default:
		}
	}
	failure := func(reason string) { finish(Object{"ok": false, "error": reason}) }
	ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
	defer cancel()
	stop := context.AfterFunc(ctx, func() { failure("verification-timeout") })
	defer stop()
	var page *mygo.Page
	mygo.App.WhenReady(func() {
		opts, err := s.Options()
		if err != nil {
			failure("cannot isolate package: " + err.Error())
			return
		}
		opts.BackgroundThrottling = mygo.ThrottlingOff
		w := mygo.NewWindow(mygo.WindowOptions{Title: "Open DeskOS package check", URL: "about:blank", Page: opts, UseContentSize: true,
			Width: job.Width, Height: job.Height, Frameless: true, Hidden: true, DisableFocus: true, SkipTaskbar: true})
		page = w.Page()
		var once sync.Once
		page.OnDidFinishLoad(func() {
			if page.URL() != origin+job.Token+"/" {
				return
			}
			// Read from the owning page, never from package messages.
			once.Do(func() {
				go func() {
					raw, err := page.EvalContext(ctx, "window.odkInspection")
					observation, ok := raw.(Object)
					if err != nil || !ok {
						failure("package inspection failed")
						return
					}
					finish(job.verdict(observation))
				}()
			})
		})
		if err = s.Attach(page, doc, job.reply); err != nil {
			failure(err.Error())
		}
	})
	if err = mygo.App.Run(); err != nil {
		return err
	}
	s.Detach(page)
	select {
	case v := <-result:
		data, err := json.Marshal(v)
		if err != nil || len(data) > 64<<10 {
			return errors.New("invalid verification result")
		}
		out, err := os.OpenFile(output, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if err != nil {
			return err
		}
		_, err = out.Write(data)
		closeErr := out.Close()
		if err != nil {
			return err
		}
		if closeErr != nil {
			return closeErr
		}
		if v["ok"] != true {
			return errors.New("package verification failed")
		}
		return nil
	default:
		return errors.New("verification ended without a verdict")
	}
}

// The package channel can request fixtures. It cannot finish an inspection.
func (job *inspection) reply(_ context.Context, m Object) any {
	var data Object
	switch m["type"] {
	case "odk-user-app-api-read":
		id, _ := m["sourceId"].(string)
		data, _ = job.API[id].(Object)
	case "odk-user-app-data-read":
		id, _ := m["readingId"].(string)
		data, _ = job.Readings[id].(Object)
	case "odk-user-app-device":
		return Object{"ok": false, "error": "device-unavailable"}
	default:
		return nil
	}
	if data == nil {
		return Object{"ok": false, "state": "unavailable", "error": "reading-unavailable"}
	}
	reading, _ := data["reading"].(Object)
	job.mu.Lock()
	defer job.mu.Unlock()
	if data["ok"] == true && (reading["state"] == "live" || data["state"] == "live") {
		job.populated++
	} else {
		job.unavailable++
	}
	return data
}

func (job *inspection) verdict(observation Object) Object {
	if reason, ok := observation["error"].(string); ok && reason != "" {
		if len(reason) > 2048 {
			reason = "script error"
		}
		return Object{"ok": false, "error": reason}
	}
	if job.Preview {
		if observation["preview"] == nil {
			return Object{"ok": false, "error": "missing preview measurements"}
		}
		job.mu.Lock()
		defer job.mu.Unlock()
		return Object{"ok": true, "preview": observation["preview"],
			"reads": Object{"populated": job.populated, "unavailable": job.unavailable}}
	}
	if observation["visible"] != true {
		return Object{"ok": false, "error": "user app has no visible body content"}
	}
	return Object{"ok": true}
}
