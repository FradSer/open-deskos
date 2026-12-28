//go:build !android && !ios

package service

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

// HostLauncher restores the board's tools from the private CM5 graphics mount.
// Other desktop processes already see the host.
func HostLauncher() string {
	const host = "/usr/lib/odk/host"
	if runtime.GOOS == "linux" && runtime.GOARCH == "arm64" {
		if _, err := os.Stat(host); !os.IsNotExist(err) {
			return host
		}
	}
	return ""
}

func nodeCommand(ctx context.Context, node string, args ...string) *exec.Cmd {
	if host := HostLauncher(); host != "" {
		return exec.CommandContext(ctx, host, append([]string{node}, args...)...)
	}
	return exec.CommandContext(ctx, node, args...)
}

// Start reserves stdout exclusively for the service protocol. Smoke never
// receives caller credentials, state directories or a live runtime socket.
func Start(root string, smoke bool, onEvent EventHandler) (*Client, error) {
	bin, err := os.Executable()
	if err != nil {
		return nil, err
	}
	cmd := nodeCommand(context.Background(), "node", "src/service.js")
	cleanup := func() {}
	if smoke {
		// Resolve a version manager's shim before switching to a disposable
		// profile. The service itself must never inherit the user's home.
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		probe := nodeCommand(ctx, "node", "-p", "process.execPath")
		probe.Dir = root
		probe.Env = selectedEnv("PATH", "HOME", "USERPROFILE", "SystemRoot", "ComSpec", "WINDIR", "TEMP", "TMP", "TMPDIR", "PATHEXT", "LOCALAPPDATA", "APPDATA", "XDG_CONFIG_HOME", "XDG_DATA_HOME")
		hideConsole(probe)
		resolved, err := probe.Output()
		if err != nil {
			return nil, err
		}
		node := strings.TrimSpace(string(resolved))
		if !filepath.IsAbs(node) {
			return nil, errors.New("invalid Node executable path")
		}
		cmd = nodeCommand(context.Background(), node, "src/service.js", "--smoke")
		profile, err := os.MkdirTemp("", "odk-smoke-*")
		if err != nil {
			return nil, err
		}
		cleanup = func() { os.RemoveAll(profile) }
		defer func() {
			if cmd.Process == nil {
				cleanup()
			}
		}()
		cmd.Env = selectedEnv("PATH", "SystemRoot", "ComSpec", "WINDIR", "LANG", "LC_ALL", "PATHEXT")
		for _, name := range []string{"HOME", "USERPROFILE", "LOCALAPPDATA", "APPDATA", "XDG_STATE_HOME", "XDG_CONFIG_HOME", "XDG_RUNTIME_DIR", "TEMP", "TMP", "TMPDIR"} {
			cmd.Env = append(cmd.Env, name+"="+profile)
		}
	} else {
		cmd.Env = os.Environ()
	}
	cmd.Dir = root
	cmd.Stderr = os.Stderr
	cmd.Env = append(cmd.Env, "ODK_SHELL_BINARY="+bin)
	hideConsole(cmd)
	in, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		in.Close()
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		in.Close()
		out.Close()
		return nil, err
	}
	c := connect(out, in, onEvent)
	stopped := make(chan struct{})
	go func() {
		<-c.Done()
		// Let the service enforce its own cleanup deadline first. A blocked
		// Node event loop cannot run its timer, so the parent still needs one.
		deadline := time.AfterFunc(15*time.Second, func() { cmd.Process.Kill() })
		// A decoder failure can leave unread bytes. Closing our read end
		// prevents a blocked stdout writer during shutdown.
		out.Close()
		cmd.Wait()
		deadline.Stop()
		cleanup()
		close(stopped)
	}()
	c.wait = sync.OnceFunc(func() { <-stopped })
	return c, nil
}

func selectedEnv(names ...string) []string {
	env := make([]string, 0, len(names))
	for _, name := range names {
		if value, ok := os.LookupEnv(name); ok {
			env = append(env, name+"="+value)
		}
	}
	return env
}

// Root identifies the release next to the executable, independent of the
// user's current working directory. Source runs set ODK_SHELL_ROOT.
func Root() string {
	if v := strings.TrimSpace(os.Getenv("ODK_SHELL_ROOT")); v != "" {
		root, err := filepath.Abs(v)
		if err == nil {
			return root
		}
	}
	executable, _ := os.Executable()
	if bin, err := filepath.EvalSymlinks(executable); err == nil {
		executable = bin
	}
	return filepath.Dir(filepath.Dir(executable))
}
