package packages

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"sync"
	"time"

	"github.com/egoist/mygo"
)

// Verify runs in a disposable process. It has no desk, service or device
// connection. Optional preview fixtures stay inside this process.
func (s *Server) Verify(input, output string) error {
	file, err := os.Open(input)
	if err != nil {
		return err
	}
	defer file.Close()
	var job struct {
		Token, HTML, Theme string
		Width, Height      int
		Readings, API      Object
	}
	if err = json.NewDecoder(io.LimitReader(file, 2<<20)).Decode(&job); err != nil {
		return err
	}
	if len(job.HTML) == 0 || len(job.HTML) > 1<<20 || job.Width < 1 || job.Width > 4096 || job.Height < 1 || job.Height > 4096 {
		return errors.New("invalid verification input")
	}
	doc := Object{"token": job.Token, "html": job.HTML, "theme": job.Theme,
		"width": job.Width, "height": job.Height}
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
	timer := time.AfterFunc(25*time.Second, func() { failure("verification-timeout") })
	defer timer.Stop()
	var page *mygo.Page
	var lock sync.Mutex
	reads := map[string]int{"populated": 0, "unavailable": 0}
	handle := func(_ context.Context, m Object) any {
		lock.Lock()
		defer lock.Unlock()
		switch m["type"] {
		case "odk-user-app-error":
			reason, _ := m["error"].(string)
			if reason == "" || len(reason) > 1024 {
				reason = "script error"
			}
			failure(reason)
		case "odk-user-app-verified":
			v := Object{"ok": true}
			if preview, ok := m["preview"]; ok {
				v["preview"] = preview
				v["reads"] = map[string]int{"populated": reads["populated"], "unavailable": reads["unavailable"]}
			}
			finish(v)
		case "odk-user-app-data-read", "odk-user-app-api-read":
			id, _ := m["readingId"].(string)
			fixtures := job.Readings
			if m["type"] == "odk-user-app-api-read" {
				fixtures = job.API
				id, _ = m["sourceId"].(string)
			}
			v, _ := fixtures[id].(Object)
			r, _ := v["reading"].(Object)
			if v != nil {
				if v["ok"] == true && (r["state"] == "live" || v["state"] == "live") {
					reads["populated"]++
				} else {
					reads["unavailable"]++
				}
				return v
			}
			return Object{"ok": false, "state": "unavailable", "error": "reading-unavailable"}
		case "odk-user-app-device":
			return Object{"ok": false, "error": "device-unavailable"}
		}
		return Object{"ok": true}
	}
	mygo.App.WhenReady(func() {
		opts, err := s.Options()
		if err != nil {
			failure("cannot isolate package: " + err.Error())
			return
		}
		w := mygo.NewWindow(mygo.WindowOptions{Title: "Open DeskOS package check", URL: "about:blank", Page: opts, UseContentSize: true,
			Width: job.Width, Height: job.Height, Frameless: true, Hidden: true, DisableFocus: true, SkipTaskbar: true})
		page = w.Page()
		if err = s.Attach(page, doc, handle); err != nil {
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
			return fmt.Errorf("package verification failed")
		}
		return nil
	default:
		return errors.New("verification ended without a verdict")
	}
}
