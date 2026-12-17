//go:build !windows
// +build !windows

package main

import (
	"errors"
	"os"
)

func reparse(fi os.FileInfo) bool { return false }
func install() error              { return errors.New("Windows only") }
