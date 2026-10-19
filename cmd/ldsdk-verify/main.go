package main

import (
	"iofabrik/services"
	"os"
)

func main() {
	args := os.Args[1:]
	if len(args) == 0 || args[0] != "--ldsdk-hook" {
		args = append([]string{"--ldsdk-verify"}, args...)
	}
	_, code := services.RunLDSDKCommand(args, os.Stdin, os.Stdout, os.Stderr)
	os.Exit(code)
}
