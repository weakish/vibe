package main

import (
	"fmt"
	"io"
	"os"
)

const version = "0.1.0"

func main() {
	os.Exit(run(os.Args[1:], os.Stdout, os.Stderr))
}

func run(args []string, stdout, stderr io.Writer) int {
	opts, cmd, rest, err := parseArgs(args)
	if err != nil {
		fmt.Fprintf(stderr, "cleanmac: %s\n", err)
		return 2
	}
	if cmd == "" || cmd == "help" || opts.Help {
		fmt.Fprint(stdout, usageText())
		if cmd == "" {
			return 2
		}
		return 0
	}
	if cmd == "version" {
		fmt.Fprintf(stdout, "cleanmac %s\n", version)
		return 0
	}
	if err := dispatch(stdout, opts, cmd, rest); err != nil {
		if _, ok := err.(usageError); ok {
			fmt.Fprintf(stderr, "cleanmac: %s\n", err)
			return 2
		}
		fmt.Fprintf(stderr, "cleanmac: %s\n", err)
		return 1
	}
	return 0
}
