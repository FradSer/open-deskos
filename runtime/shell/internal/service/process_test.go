//go:build !android && !ios

package service

import (
	"context"
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"
)

func writeServiceFixture(t *testing.T, script string) string {
	t.Helper()
	root := t.TempDir()
	dir := filepath.Join(root, "src")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "service.js"), []byte(script), 0600); err != nil {
		t.Fatal(err)
	}
	return root
}

func TestShutdownAllowsVerifierCleanup(t *testing.T) {
	t.Parallel()
	entry, err := filepath.Abs("../../src/service.js")
	if err != nil {
		t.Fatal(err)
	}
	// Exercise both shutdown timers and the verifier's real deadline.
	// Only the graphical child is simulated. It closes after the verdict.
	root := writeServiceFixture(t, `process.argv[1] = `+strconv.Quote(entry)+`
const { createRequire, runMain } = require('node:module')
const { EventEmitter } = require('node:events')
const { createUserAppVerifier } = createRequire(process.argv[1])('./user-app-verifier')
const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter() })
const verifier = createUserAppVerifier({ spawnProcess: () => child })
// A broken output pipe can stop the bridge before stdin emits 'end'.
// The verifier process closes after its own deadline in either order.
verifier.verify({ html: '<p>Clock</p>' }).then(async result => {
  setTimeout(() => child.emit('close', null, 'SIGKILL'), 100)
  await verifier.close()
  require('node:fs').writeFileSync('released', result.error)
})
runMain()`)
	ready := make(chan struct{})
	c, err := Start(root, true, func(event string, _ []any) {
		if event == "ready" {
			close(ready)
		}
	})
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	select {
	case <-ready:
	case <-c.Done():
		t.Fatal("service stopped before ready")
	case <-time.After(5 * time.Second):
		t.Fatal("service did not start")
	}
	c.Close()
	if result, err := os.ReadFile(filepath.Join(root, "released")); err != nil || string(result) != "verification-timeout" {
		t.Fatalf("verifier cleanup returned %q (%v)", result, err)
	}
}

func TestSmokeHasPrivateState(t *testing.T) { checkPrivateState(t) }
func checkPrivateState(t *testing.T) {
	t.Helper()
	t.Setenv("ODK_SAMPLE_CREDENTIAL", "must not cross the boundary")
	root := writeServiceFixture(t, `require('node:readline').createInterface({input:process.stdin}).on('line', line=>{
 const home=require('node:os').homedir()
 console.log(JSON.stringify({id:JSON.parse(line).id,result:{home, state:process.env.XDG_STATE_HOME,private:!process.env.ODK_SAMPLE_CREDENTIAL,exists:require('node:fs').existsSync(home)}}))
})`)
	c, err := Start(root, true, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	ctx, cancel := context.WithTimeout(t.Context(), time.Second*5)
	defer cancel()
	result, err := c.Call(ctx, "env", nil)
	if err != nil {
		t.Fatal(err)
	}
	data := result.(map[string]any)
	home, _ := data["home"].(string)
	user, _ := os.UserHomeDir()
	if home == "" || home == user || data["state"] != home || data["private"] != true || data["exists"] != true {
		t.Fatal("smoke service did not get isolated state")
	}
	c.Close()
	if _, err = os.Stat(home); !os.IsNotExist(err) {
		t.Fatal("smoke state left behind")
	}
}
