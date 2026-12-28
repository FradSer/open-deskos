//go:build !android && !ios && !windows

package service

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

func TestSmokeResolvesNodeBeforeChangingHome(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Fatal(err)
	}
	folder := t.TempDir()
	t.Setenv("PATH", folder+string(os.PathListSeparator)+os.Getenv("PATH"))

	launcher := `#!/bin/sh
if [ "$HOME" != "` + os.Getenv("HOME") + `" ]; then exit 42; fi
exec "` + node + `" "$@"
`
	if err := os.WriteFile(filepath.Join(folder, "node"), []byte(launcher), 0700); err != nil {
		t.Fatal(err)
	}
	checkPrivateState(t)
}
