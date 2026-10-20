package main

import (
	"iofabrik/services"
	"os"
)

func main() {
	args := append([]string{"--ldsdk-verify"}, os.Args[1:]...)
	_, code := services.RunLDSDKCommand(args, os.Stdin, os.Stdout, os.Stderr)
	os.Exit(code)
}
