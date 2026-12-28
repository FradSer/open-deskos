//go:build !android && !ios

package service

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestSmokeHasPrivateState(t *testing.T) { checkPrivateState(t) }
func checkPrivateState(t *testing.T) {
	t.Helper()
	t.Setenv("ODK_SAMPLE_CREDENTIAL", "must not cross the boundary")
	root := t.TempDir()
	dir := filepath.Join(root, "src")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	script := `require('node:readline').createInterface({input:process.stdin}).on('line', line=>{
 const home=require('node:os').homedir()
 console.log(JSON.stringify({id:JSON.parse(line).id,result:{home, state:process.env.XDG_STATE_HOME,private:!process.env.ODK_SAMPLE_CREDENTIAL,exists:require('node:fs').existsSync(home)}}))
})`
	if err := os.WriteFile(filepath.Join(dir, "service.js"), []byte(script), 0600); err != nil {
		t.Fatal(err)
	}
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
