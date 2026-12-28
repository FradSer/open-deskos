package main

import (
	"log"
	"os"
	"path/filepath"

	"github.com/FradSer/open-deskos/runtime/shell/assets"
	"github.com/FradSer/open-deskos/runtime/shell/internal/mobile"
	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
)

func main() {
	mygo.App.SetName("Open DeskOS")
	mygo.App.WhenReady(func() {
		if err := assets.Load(); err != nil {
			log.Fatal(err)
		}
		androidDesk()
	})
	if err := mygo.App.Run(); err != nil {
		log.Fatal(err)
	}
}

func androidDesk() {
	// MyGo sets HOME to this application's private files directory.
	root, err := os.UserHomeDir()
	if err != nil {
		log.Fatal(err)
	}
	native := mygo.Native("odk")
	d, push := mobile.NewDesk(filepath.Join(root, "odk"), native.Call, mygo.RunOnMain)
	unsubscribe := native.On("status", push)
	d.NetAvailable(mygo.Network.Status().Online)
	stopNetwork := mygo.Network.OnChanged(func(s mygo.NetworkStatus) { d.NetAvailable(s.Online) })
	mygo.NewWindow(mygo.WindowOptions{Title: "Open DeskOS", Content: ui.View(func() {
		ui.OnCleanup(unsubscribe)
		ui.OnCleanup(stopNetwork)
		d.View()
		mobile.BindBars(mygo.SystemBars.SetStyle)
	})})
	d.Event("ready", nil)
}
