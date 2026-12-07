package main

import (
	"context"
	"fmt"
	"io"
	"os"
	"os/exec"
	"runtime"
	"strconv"
	"strings"
	"time"
)

type options struct {
	Home         string
	JSON         bool
	Apply        bool
	Verbose      bool
	AllowForeign bool
	AllowRoot    bool
	Help         bool
	Min          int64
	MinSet       bool
	Older        time.Duration
	Limit        int
	LimitSet     bool
}

type usageError struct{ msg string }

func (e usageError) Error() string { return e.msg }

func usageErr(msg string) error { return usageError{msg: msg} }

func usageText() string {
	var b strings.Builder
	b.WriteString(`cleanmac is a macOS cleaner. It scans junk, large files, and apps.
Nothing is removed unless you pass --apply. Review categories are listed by
scan and left in place until you name them.

Usage:
  cleanmac scan [category...]
  cleanmac clean [--apply] [category...]
  cleanmac large [--min 100MB] [--older 30d] [--limit 100] [path...]
  cleanmac apps
  cleanmac uninstall [--apply] <app>
  cleanmac login-items
  cleanmac extensions
  cleanmac maintenance [launch-services|dns]
  cleanmac updates
  cleanmac version

Flags:
  --apply               move planned items to the Trash
  --home PATH           home directory to clean
  --json                print JSON
  --verbose             list every planned path
  --min SIZE            large-file threshold (default 100MB, decimal)
  --older DURATION      large files last modified at least this long ago (30d, 12h, 1w)
  --limit N             large-file rows (default 100, 0 lists every match)
  --allow-foreign-os    allow --apply when not running on macOS
  --allow-root          allow --apply as root

Sizes use decimal units: 1 MB = 1000 KB. Cleanup moves files into ~/.Trash.
Emptying the Trash is permanent. Archives, DeviceSupport, and user documents
are not part of any category.

Categories:
`)
	for _, c := range categoryTable() {
		tag := "review"
		if c.Clean {
			tag = "default"
		}
		fmt.Fprintf(&b, "  %-16s %-8s %s\n", c.ID, tag, c.Help)
	}
	b.WriteString(`
  cleanmac clean --apply
      removes the default categories
  cleanmac clean --apply trash xcode
      also empties the Trash and removes Xcode DerivedData
`)
	return b.String()
}

func parseArgs(args []string) (options, string, []string, error) {
	var opts options
	var pos []string
	for i := 0; i < len(args); i++ {
		a := args[i]
		if a == "--" {
			pos = append(pos, args[i+1:]...)
			break
		}
		name, inline, hasVal := splitFlag(a)
		if name == "" {
			pos = append(pos, a)
			continue
		}
		switch name {
		case "-h", "--help":
			if hasVal {
				return opts, "", nil, usageErr(name + " takes no value")
			}
			opts.Help = true
		case "--json", "--apply", "--verbose", "-v", "--allow-foreign-os", "--allow-root":
			if hasVal {
				return opts, "", nil, usageErr(name + " takes no value")
			}
			switch name {
			case "--json":
				opts.JSON = true
			case "--apply":
				opts.Apply = true
			case "--verbose", "-v":
				opts.Verbose = true
			case "--allow-foreign-os":
				opts.AllowForeign = true
			case "--allow-root":
				opts.AllowRoot = true
			}
		case "--home", "--min", "--older", "--limit":
			raw, err := flagValue(args, &i, inline, hasVal, name)
			if err != nil {
				return opts, "", nil, err
			}
			switch name {
			case "--home":
				opts.Home = raw
			case "--min":
				n, err := parseByteSize(raw)
				if err != nil {
					return opts, "", nil, usageErr(err.Error())
				}
				opts.Min = n
				opts.MinSet = true
			case "--older":
				d, err := parseAge(raw)
				if err != nil {
					return opts, "", nil, usageErr(err.Error())
				}
				opts.Older = d
			case "--limit":
				n, err := strconv.Atoi(raw)
				if err != nil || n < 0 {
					return opts, "", nil, usageErr("--limit needs a non-negative integer")
				}
				opts.Limit = n
				opts.LimitSet = true
			}
		default:
			return opts, "", nil, usageErr("unknown flag " + a)
		}
	}
	if opts.Help {
		return opts, "help", nil, nil
	}
	if len(pos) == 0 {
		return opts, "", nil, nil
	}
	return opts, pos[0], pos[1:], nil
}

func splitFlag(arg string) (name, inline string, hasVal bool) {
	if arg == "-" || !strings.HasPrefix(arg, "-") {
		return "", "", false
	}
	name = arg
	if strings.HasPrefix(arg, "--") {
		if key, val, ok := strings.Cut(arg, "="); ok {
			return key, val, true
		}
	}
	return name, "", false
}

func flagValue(args []string, i *int, inline string, hasVal bool, name string) (string, error) {
	if hasVal {
		if inline == "" {
			return "", usageErr(name + " needs a value")
		}
		return inline, nil
	}
	*i++
	if *i >= len(args) {
		return "", usageErr(name + " needs a value")
	}
	return args[*i], nil
}

func dispatch(w io.Writer, opts options, cmd string, rest []string) error {
	switch cmd {
	case "scan", "clean":
		return cmdScanOrClean(w, opts, cmd, rest)
	case "large":
		return cmdLarge(w, opts, rest)
	case "apps":
		return cmdApps(w, opts, rest)
	case "uninstall":
		return cmdUninstall(w, opts, rest)
	case "login-items":
		return cmdLoginItems(w, opts, rest)
	case "extensions":
		return cmdExtensions(w, opts, rest)
	case "maintenance":
		return cmdMaintenance(w, opts, rest)
	case "updates":
		return cmdUpdates(w, opts, rest)
	default:
		return usageErr("unknown command " + cmd)
	}
}

func (opts options) host() (*Host, error) {
	home := opts.Home
	if home == "" {
		var err error
		home, err = os.UserHomeDir()
		if err != nil {
			return nil, err
		}
	}
	home = cleanPath(home)
	if err := validateHomeDirectory(home); err != nil {
		return nil, err
	}
	return &Host{Home: home, TempDir: os.TempDir(), Runner: execRunner{}}, nil
}

type execRunner struct{}

func (execRunner) LookPath(name string) (string, error) {
	return exec.LookPath(name)
}

func (execRunner) Run(ctx context.Context, name string, args ...string) (string, error) {
	cmd := exec.CommandContext(ctx, name, args...)
	out, err := cmd.CombinedOutput()
	if err != nil {
		text := strings.TrimSpace(string(out))
		if text == "" {
			return "", fmt.Errorf("%s: %w", name, err)
		}
		return string(out), fmt.Errorf("%s: %w\n%s", name, err, text)
	}
	return string(out), nil
}

func cmdScanOrClean(w io.Writer, opts options, cmd string, rest []string) error {
	if opts.Apply && cmd == "scan" {
		return usageErr("scan is read-only; use clean --apply")
	}
	var ids []string
	var err error
	if len(rest) == 0 {
		if cmd == "scan" {
			ids = allCategoryIDs()
		} else {
			ids = defaultCleanIDs()
		}
	} else {
		ids, err = normalizeCategoryIDs(rest)
		if err != nil {
			return err
		}
	}
	apply := opts.Apply && cmd == "clean"
	if err := refuseApplyContext(runtime.GOOS, os.Geteuid(), apply, opts.AllowForeign, opts.AllowRoot); err != nil {
		return err
	}
	h, err := opts.host()
	if err != nil {
		return err
	}
	will := map[string]bool{}
	if cmd == "clean" {
		for _, id := range ids {
			will[id] = true
		}
	}
	rep := h.scan(ids, will)
	rep.DryRun = !apply
	if !apply {
		if opts.JSON {
			return writeJSON(w, rep)
		}
		return writeReport(w, rep, opts.Verbose)
	}
	var items []Item
	var commands []string
	for _, cat := range rep.Categories {
		items = append(items, cat.Items...)
		commands = append(commands, cat.Commands...)
	}
	result, applyErr := h.applyItems(items, commands)
	if opts.JSON {
		payload := struct {
			Report Report      `json:"report"`
			Result ApplyResult `json:"result"`
		}{rep, result}
		if err := writeJSON(w, payload); err != nil {
			return err
		}
		return applyErr
	}
	if err := writeReport(w, rep, opts.Verbose); err != nil {
		return err
	}
	fmt.Fprintln(w)
	if err := writeApplyResult(w, result, false); err != nil {
		return err
	}
	return applyErr
}

func cmdLarge(w io.Writer, opts options, rest []string) error {
	if opts.Apply {
		return usageErr("large only reports files")
	}
	h, err := opts.host()
	if err != nil {
		return err
	}
	min := int64(100_000_000)
	if opts.MinSet {
		min = opts.Min
	}
	roots := rest
	if len(roots) == 0 {
		roots = defaultLargeRoots(h.Home)
		if len(roots) == 0 {
			return fmt.Errorf("no Downloads, Desktop, Documents, or Movies directory in %s", h.Home)
		}
	}
	limit := 100
	if opts.LimitSet {
		limit = opts.Limit
	}
	rep, err := h.scanLarge(roots, min, opts.Older, limit)
	if err != nil {
		return err
	}
	if opts.JSON {
		return writeJSON(w, rep)
	}
	writeLarge(w, rep)
	for _, warning := range rep.Warnings {
		fmt.Fprintf(w, "warning: %s\n", warning)
	}
	return nil
}

func cmdApps(w io.Writer, opts options, rest []string) error {
	if len(rest) > 0 {
		return usageErr("apps takes no arguments")
	}
	h, err := opts.host()
	if err != nil {
		return err
	}
	apps := h.discoverApps()
	if opts.JSON {
		return writeJSON(w, map[string]any{"apps": apps, "warnings": h.Warnings})
	}
	writeApps(w, apps)
	for _, warning := range h.Warnings {
		fmt.Fprintf(w, "warning: %s\n", warning)
	}
	return nil
}

func cmdUninstall(w io.Writer, opts options, rest []string) error {
	query := strings.TrimSpace(strings.Join(rest, " "))
	if query == "" {
		return usageErr("usage: cleanmac uninstall <app>")
	}
	if err := refuseApplyContext(runtime.GOOS, os.Geteuid(), opts.Apply, opts.AllowForeign, opts.AllowRoot); err != nil {
		return err
	}
	h, err := opts.host()
	if err != nil {
		return err
	}
	items, err := h.planUninstall(query)
	if err != nil {
		return err
	}
	if !opts.Apply {
		if opts.JSON {
			return writeJSON(w, map[string]any{"dry_run": true, "items": items})
		}
		writeUninstallPlan(w, items, false)
		return nil
	}
	result, applyErr := h.applyItems(items, nil)
	if opts.JSON {
		if err := writeJSON(w, map[string]any{"items": items, "result": result}); err != nil {
			return err
		}
		return applyErr
	}
	writeUninstallPlan(w, items, true)
	fmt.Fprintln(w)
	if err := writeApplyResult(w, result, false); err != nil {
		return err
	}
	return applyErr
}

func cmdLoginItems(w io.Writer, opts options, rest []string) error {
	if len(rest) > 0 {
		return usageErr("login-items takes no arguments")
	}
	h, err := opts.host()
	if err != nil {
		return err
	}
	agents := h.listLaunchAgents()
	login, loginErr := h.loginItemNames()
	if opts.JSON {
		payload := map[string]any{"launch_agents": agents, "login_items": strings.TrimSpace(login)}
		if loginErr != "" {
			payload["login_items_error"] = loginErr
		}
		return writeJSON(w, payload)
	}
	writeAgents(w, agents, login, loginErr)
	return nil
}

func (h *Host) loginItemNames() (string, string) {
	if runtime.GOOS != "darwin" {
		return "", "login items are available on macOS"
	}
	if h.Runner == nil {
		return "", "login items are unavailable"
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	out, err := h.Runner.Run(ctx, "osascript", "-e", `tell application "System Events" to get the name of every login item`)
	if err != nil {
		return "", err.Error()
	}
	return out, ""
}

func cmdExtensions(w io.Writer, opts options, rest []string) error {
	if len(rest) > 0 {
		return usageErr("extensions takes no arguments")
	}
	h, err := opts.host()
	if err != nil {
		return err
	}
	groups := h.listExtensions()
	if opts.JSON {
		return writeJSON(w, map[string]any{"groups": groups})
	}
	writeExtensions(w, groups)
	return nil
}

func cmdMaintenance(w io.Writer, opts options, rest []string) error {
	if len(rest) > 1 {
		return usageErr("usage: cleanmac maintenance [launch-services|dns]")
	}
	if len(rest) == 0 {
		if opts.JSON {
			return writeJSON(w, map[string]any{"commands": maintenanceCommands()})
		}
		writeMaintenance(w, maintenanceCommands(), false)
		return nil
	}
	cmd, ok := maintenanceByID(rest[0])
	if !ok {
		return usageErr("unknown maintenance command " + rest[0])
	}
	if !opts.Apply {
		if opts.JSON {
			return writeJSON(w, map[string]any{"dry_run": true, "commands": []maintCommand{cmd}})
		}
		writeMaintenance(w, []maintCommand{cmd}, false)
		return nil
	}
	if err := refuseApplyContext(runtime.GOOS, os.Geteuid(), true, opts.AllowForeign, opts.AllowRoot); err != nil {
		return err
	}
	h, err := opts.host()
	if err != nil {
		return err
	}
	if err := h.runMaintenance(cmd.ID); err != nil {
		return err
	}
	if opts.JSON {
		return writeJSON(w, map[string]any{"ran": cmd.ID})
	}
	fmt.Fprintf(w, "Ran %s.\n", cmd.ID)
	return nil
}

func cmdUpdates(w io.Writer, opts options, rest []string) error {
	if len(rest) > 0 {
		return usageErr("updates takes no arguments")
	}
	h, err := opts.host()
	if err != nil {
		return err
	}
	su, suErr := h.softwareUpdates()
	brew, brewErr := h.brewOutdated()
	brewMissing := notFound(brewErr)
	if brewMissing {
		brewErr = nil
	}
	if opts.JSON {
		payload := map[string]any{"softwareupdate": strings.TrimSpace(su), "brew": strings.TrimSpace(brew)}
		if suErr != nil {
			payload["softwareupdate_error"] = suErr.Error()
		}
		if brewMissing {
			payload["brew"] = ""
			payload["brew_note"] = "Homebrew is not installed"
		} else if brewErr != nil {
			payload["brew_error"] = brewErr.Error()
		}
		if err := writeJSON(w, payload); err != nil {
			return err
		}
	} else {
		fmt.Fprintln(w, "softwareupdate -l")
		if suErr != nil {
			fmt.Fprintf(w, "%s\n", suErr)
		} else if strings.TrimSpace(su) == "" {
			fmt.Fprintln(w, "No new software available.")
		} else {
			fmt.Fprintln(w, strings.TrimSpace(su))
		}
		fmt.Fprintln(w, "\nbrew outdated")
		if brewMissing {
			fmt.Fprintln(w, "Homebrew is not installed.")
		} else if brewErr != nil {
			fmt.Fprintf(w, "%s\n", brewErr)
		} else if strings.TrimSpace(brew) == "" {
			fmt.Fprintln(w, "No outdated Homebrew packages.")
		} else {
			fmt.Fprintln(w, strings.TrimSpace(brew))
		}
	}
	if suErr != nil {
		return suErr
	}
	return brewErr
}
