//go:build !android && !ios

package main

import (
	"bytes"
	"context"
	"errors"
	"flag"
	"fmt"
	"image/png"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"sync"
	"syscall"
	"time"

	"github.com/FradSer/open-deskos/runtime/shell/assets"
	"github.com/FradSer/open-deskos/runtime/shell/internal/desk"
	"github.com/FradSer/open-deskos/runtime/shell/internal/packages"
	"github.com/FradSer/open-deskos/runtime/shell/internal/service"
	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
)

var version = "0.1.0"

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, "odk-shell:", err)
		os.Exit(1)
	}
}

// A bind mount keeps the directory identity. A child, including the package
// verifier, can therefore detect the selected runtime without an environment flag.
func graphicsLauncher(root string) (string, error) {
	if _, err := os.Lstat(root); os.IsNotExist(err) {
		return "", nil
	} else if err != nil {
		return "", err
	}
	selected, err := os.Stat(filepath.Join(root, "usr"))
	if err != nil {
		return "", err
	}
	active, err := os.Stat("/usr")
	if err != nil || os.SameFile(active, selected) {
		return "", err
	}
	return filepath.Join(root, "run"), nil
}

func enterGraphics(verify bool) error {
	if runtime.GOOS != "linux" || runtime.GOARCH != "arm64" {
		return nil
	}
	launcher, err := graphicsLauncher("/opt/odk/graphics/current")
	if err != nil || launcher == "" {
		return err
	}
	bin, err := os.Executable()
	if err != nil {
		return err
	}
	args := []string{launcher}
	if verify {
		args = append(args, "--verify")
	}
	return syscall.Exec(launcher, append(append(args, bin), os.Args[1:]...), os.Environ())
}

func run() error {
	showVersion := flag.Bool("version", false, "print version and target")
	kiosk := flag.Bool("kiosk", os.Getenv("ODK_SHELL_KIOSK") == "1", "fill the primary panel")
	smoke := flag.Bool("smoke", false, "verify a native window and an isolated service")
	screenshot := flag.String("screenshot", "", "write the isolated smoke frame as a PNG file")
	verify := flag.String("verify-package", "", "verify an isolated local package")
	out := flag.String("result", "", "write the package check result")
	flag.Parse()
	if *showVersion {
		fmt.Printf("odk-shell %s %s/%s\n", version, runtime.GOOS, runtime.GOARCH)
		return nil
	}
	if flag.NArg() != 0 {
		return errors.New("unexpected arguments")
	}
	if err := enterGraphics(*verify != ""); err != nil {
		return err
	}
	server, registerErr := packages.Register()
	if registerErr != nil {
		return registerErr
	}
	if *verify != "" {
		return server.Verify(*verify, *out)
	}
	if err := assets.Load(); err != nil {
		return err
	}
	mygo.App.SetName("Open DeskOS")
	if *smoke {
		mygo.App.SetActivationPolicy(mygo.ActivationPolicyAccessory)
	}
	if *screenshot != "" && !*smoke {
		return errors.New("screenshots require --smoke")
	}
	h := &host{packages: server, smoke: *smoke, screenshot: *screenshot}
	if *smoke {
		h.deadline = time.Now().Add(35 * time.Second)
		limit := time.AfterFunc(time.Until(h.deadline), mygo.App.Quit)
		defer limit.Stop()
	}
	mygo.App.OnReady(func() {
		opts := windowOptions(*kiosk && !*smoke, *smoke, mygo.Screen.PrimaryDisplay())
		h.configure(opts.TitleBarStyle)
		opts.Content = ui.View(h.view)
		h.window = mygo.NewWindow(opts)
		settleWindowsPanel(h.window, *kiosk && !*smoke)
		if h.smoke {
			h.window.ShowInactive()
		}
	})
	mygo.App.OnWindowAllClosed(mygo.App.Quit)
	err := mygo.App.Run()
	if h.client != nil {
		h.client.Close()
	}
	if err != nil {
		return err
	}
	if *smoke {
		if !h.verified || !time.Now().Before(h.deadline) {
			return errors.New("native window or service smoke failed")
		}
		fmt.Println("ODK_SHELL_SMOKE_OK")
	}
	return nil
}

func dimension(key string, fallback, minValue int) int {
	if n, err := strconv.Atoi(os.Getenv(key)); err == nil && n >= minValue && n <= 16384 {
		return n
	}
	return fallback
}
func windowOptions(kiosk, smoke bool, screen mygo.Display) mygo.WindowOptions {
	b := screen.WorkArea
	opts := mygo.WindowOptions{Title: "Open DeskOS", MinWidth: 320, MinHeight: 420, UseContentSize: true}
	opts.Width = dimension("ODK_SHELL_WIDTH", min(1920, max(320, b.Width-64)), 320)
	opts.Height = dimension("ODK_SHELL_HEIGHT", min(1280, max(420, b.Height-96)), 420)
	if kiosk {
		b = screen.Bounds
		opts.Width = dimension("ODK_SHELL_WIDTH", b.Width, 320)
		opts.Height = dimension("ODK_SHELL_HEIGHT", b.Height, 420)
		if runtime.GOOS == "windows" {
			opts.DisableShadow = true
			opts.Width, opts.Height = b.Width, b.Height
		}
		opts.Position = &mygo.Point{X: b.X, Y: b.Y}
		opts.Frameless, opts.DisableResize, opts.DisableMove, opts.DisableMaximize, opts.DisableMinimize = true, true, true, true, true
		opts.AutoHideMenuBar = true
	} else {
		// The host fixes the window frame at creation. The view decides
		// whether to reveal the material as the appearance changes.
		opts.TitleBarStyle = mygo.TitleBarDefault
		switch runtime.GOOS {
		case "darwin":
			opts.TitleBarStyle = mygo.TitleBarHiddenInset
			opts.TitleBarHeight = desk.ToolbarHeight
			opts.Vibrancy = mygo.VibrancyTitlebar
		case "windows":
			opts.Vibrancy = mygo.VibrancyMica
		}
	}
	if smoke {
		opts.Width, opts.Height = 1280, 776
		opts.Hidden, opts.DisableFocus, opts.SkipTaskbar = true, true, true
	}
	return opts
}

func stateDir() string {
	home, _ := os.UserHomeDir()
	base := os.Getenv("XDG_STATE_HOME")
	if base == "" {
		base = filepath.Join(home, ".local", "state")
	}
	if runtime.GOOS == "windows" {
		base = os.Getenv("LOCALAPPDATA")
		if base == "" {
			base = filepath.Join(home, "AppData", "Local")
		}
	}
	return filepath.Join(base, "odk")
}

type host struct {
	packages        *packages.Server
	window          *mygo.Window
	ui              *ui.Context
	desk            *desk.Desk
	client          *service.Client
	smoke, verified bool
	deadline        time.Time
	screenshot      string
	generation      uint64
}

// The browser and its desktop entry belong to the host's /usr.
func openHostURL(launcher, url string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	return exec.CommandContext(ctx, launcher, "/usr/bin/gio", "open", url).Run()
}

func (h *host) configure(titleBar mygo.TitleBarStyle) {
	options := desk.Options{Send: h.send, Retry: h.connect, Theme: os.Getenv("ODK_THEME"), TitleBar: titleBar}
	if h.smoke {
		options.Ready = func() {
			ui.AfterFrame(sync.OnceFunc(func() {
				go func() {
					data, err := h.window.CapturePage()
					config, decodeErr := png.DecodeConfig(bytes.NewReader(data))
					if err == nil && decodeErr == nil && h.screenshot != "" {
						err = os.WriteFile(h.screenshot, data, 0600)
					}
					h.ui.Post(func() {
						h.verified = err == nil && decodeErr == nil && config.Width > 0 && config.Height > 0
						mygo.App.Quit()
					})
				}()
			}))
		}
	} else {
		options.Package = h.mount
		options.StateDir = stateDir()
		options.ShowReasoning = os.Getenv("ODK_PI_REASONING") == "shown"
		if launcher := service.HostLauncher(); launcher != "" {
			options.OpenURL = func(url string) { go openHostURL(launcher, url) }
		} else {
			options.OpenURL = func(url string) { _ = mygo.Shell.OpenExternal(url) }
		}
	}
	h.desk = desk.New(options)
}

func (h *host) view() {
	h.ui = ui.Current()
	h.desk.View()
	h.ui.Post(h.connect)
	if !h.smoke {
		h.desk.Gamepads()
		h.network()
	}
}

func (h *host) connect() {
	h.generation++
	generation := h.generation
	if h.client != nil {
		go h.client.Close()
		h.client = nil
	}
	c, err := service.Start(service.Root(), h.smoke, func(name string, args []any) {
		h.ui.Post(func() {
			if h.generation == generation && h.client != nil {
				h.desk.Event(name, args)
			}
		})
	})
	if err != nil {
		fmt.Fprintln(os.Stderr, "Cannot start local service:", err)
		h.desk.Disconnect()
		if h.smoke {
			mygo.App.Quit()
		}
		return
	}
	h.client = c
	go func() {
		<-c.Done()
		h.ui.Post(func() {
			if h.generation != generation {
				return
			}
			h.desk.Disconnect()
			if h.smoke {
				mygo.App.Quit()
			}
		})
	}()
}
func (h *host) send(method string, args []any, done func(any, error)) {
	c := h.client
	if c == nil {
		done(nil, service.ErrOffline)
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	c.Send(ctx, method, args, func(result any, err error) {
		cancel()
		h.ui.Post(func() {
			if c == h.client {
				done(result, err)
			}
		})
	})
}
func (h *host) network() {
	// Report a local connection only. No probes go to external services.
	ctx, cancel := context.WithCancel(context.Background())
	ui.OnCleanup(cancel)
	go func() {
		ticker := time.NewTicker(15 * time.Second)
		defer ticker.Stop()
		for {
			up := false
			addrs, _ := net.InterfaceAddrs()
			for _, addr := range addrs {
				if ip, _, err := net.ParseCIDR(addr.String()); err == nil && ip.IsGlobalUnicast() {
					up = true
					break
				}
			}
			h.ui.Post(func() { h.desk.NetAvailable(up) })
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
			}
		}
	}()
}
