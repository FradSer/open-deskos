//go:build !windows && !android && !ios

package main

import "github.com/egoist/mygo"

func settleWindowsPanel(*mygo.Window, bool) {}
