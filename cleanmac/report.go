package main

import (
	"encoding/json"
	"fmt"
	"io"
	"strings"
)

const previewLimit = 5

func writeReport(w io.Writer, rep Report, verbose bool) error {
	if rep.Volume != nil {
		fmt.Fprintf(w, "Volume  %s\n  %s free of %s\n\n", rep.Volume.Path, formatByteSize(rep.Volume.FreeBytes), formatByteSize(rep.Volume.TotalBytes))
	}
	if len(rep.Categories) == 0 {
		fmt.Fprintln(w, "Nothing to clean.")
	}
	for _, cat := range rep.Categories {
		tag := "review"
		if cat.WillRemove {
			tag = "clean"
		} else if cat.InDefaultClean {
			tag = "default"
		}
		fmt.Fprintf(w, "%-16s %10s  %5d  %s\n", cat.ID, formatByteSize(cat.Bytes), len(cat.Items), tag)
		limit := previewLimit
		if verbose {
			limit = len(cat.Items)
		}
		for i, it := range cat.Items {
			if i >= limit {
				fmt.Fprintf(w, "    … %d more\n", len(cat.Items)-limit)
				break
			}
			fmt.Fprintf(w, "    %10s  %s", formatByteSize(it.Size), it.path())
			if it.Note != "" {
				fmt.Fprintf(w, "  (%s)", it.Note)
			}
			fmt.Fprintln(w)
		}
		if cat.Detail != "" {
			for _, line := range strings.Split(strings.TrimSpace(cat.Detail), "\n") {
				fmt.Fprintf(w, "    %s\n", line)
			}
		}
		for _, id := range cat.Commands {
			argv, err := commandArgv(id)
			if err != nil {
				continue
			}
			fmt.Fprintf(w, "    $ %s\n", strings.Join(argv, " "))
		}
	}
	if len(rep.Categories) > 0 {
		fmt.Fprintf(w, "\nTotal             %10s\n", formatByteSize(rep.TotalBytes))
		fmt.Fprintf(w, "Default clean     %10s\n", formatByteSize(rep.CleanBytes))
	}
	if rep.DryRun {
		fmt.Fprintln(w, "\nDry run. Nothing was removed.")
		fmt.Fprintln(w, "  cleanmac clean --apply")
		fmt.Fprintln(w, "  cleanmac clean --apply trash xcode homebrew broken-agents broken-prefs")
	}
	for _, warning := range rep.Warnings {
		fmt.Fprintf(w, "warning: %s\n", warning)
	}
	return nil
}

func writeJSON(w io.Writer, v any) error {
	enc := json.NewEncoder(w)
	enc.SetIndent("", "  ")
	return enc.Encode(v)
}

func writeApplyResult(w io.Writer, result ApplyResult, jsonOut bool) error {
	if jsonOut {
		return writeJSON(w, result)
	}
	if result.Moved > 0 {
		fmt.Fprintf(w, "Moved %d %s (%s) to Trash.\n", result.Moved, itemWord(result.Moved), formatByteSize(result.MovedBytes))
	}
	if result.Deleted > 0 {
		fmt.Fprintf(w, "Deleted %d %s (%s) from Trash.\n", result.Deleted, itemWord(result.Deleted), formatByteSize(result.DeletedBytes))
	}
	if result.Moved == 0 && result.Deleted == 0 && len(result.Commands) == 0 {
		fmt.Fprintln(w, "Nothing removed.")
	}
	for _, id := range result.Commands {
		fmt.Fprintf(w, "Ran %s.\n", id)
	}
	for _, f := range result.Failures {
		fmt.Fprintf(w, "failed: %s\n", f)
	}
	return nil
}

func itemWord(n int) string {
	if n == 1 {
		return "item"
	}
	return "items"
}

func writeLarge(w io.Writer, rep LargeReport) {
	fmt.Fprintf(w, "Large files  min %s", formatByteSize(rep.MinBytes))
	if rep.Older != "" {
		fmt.Fprintf(w, "  older than %s", rep.Older)
	}
	fmt.Fprintln(w)
	for _, root := range rep.Roots {
		fmt.Fprintf(w, "  %s\n", root)
	}
	fmt.Fprintln(w)
	if len(rep.Files) == 0 {
		fmt.Fprintln(w, "Nothing at that size.")
		return
	}
	for _, f := range rep.Files {
		fmt.Fprintf(w, "  %10s  %s  %s\n", formatByteSize(f.Bytes), f.Modified.Format("2006-01-02"), f.Path)
	}
	fmt.Fprintf(w, "\n%d %s, %s\n", len(rep.Files), itemWord(len(rep.Files)), formatByteSize(rep.Bytes))
	fmt.Fprintln(w, "Nothing was removed.")
}

func writeApps(w io.Writer, apps []App) {
	if len(apps) == 0 {
		fmt.Fprintln(w, "No applications found.")
		return
	}
	for _, app := range apps {
		tag := ""
		if app.System {
			tag = "  system"
		}
		id := app.BundleID
		if id == "" {
			id = "-"
		}
		fmt.Fprintf(w, "  %10s  %-24s  %s%s\n    %s\n", formatByteSize(app.Bytes), app.Name, id, tag, app.Path)
	}
}

func writeUninstallPlan(w io.Writer, items []Item, apply bool) {
	var total int64
	for _, it := range items {
		total += it.Size
		label := it.Kind
		if label == "" {
			label = it.Category
		}
		fmt.Fprintf(w, "  %10s  %-10s  %s\n", formatByteSize(it.Size), label, it.path())
	}
	fmt.Fprintf(w, "\n%s across %d %s\n", formatByteSize(total), len(items), itemWord(len(items)))
	if !apply {
		fmt.Fprintln(w, "Dry run. Nothing was removed.")
		fmt.Fprintln(w, "Re-run with --apply to move the app and these leftovers to the Trash.")
	}
}

func writeAgents(w io.Writer, agents []launchAgent, login string, loginErr string) {
	fmt.Fprintln(w, "LaunchAgents")
	if len(agents) == 0 {
		fmt.Fprintln(w, "  none")
	}
	for _, agent := range agents {
		state := "ok"
		if agent.Broken {
			state = "broken"
		}
		fmt.Fprintf(w, "  %-8s  %s\n", state, agent.Path)
		if agent.Program != "" {
			fmt.Fprintf(w, "            %s\n", agent.Program)
		}
		if agent.Note != "" && (agent.Program == "" || !strings.Contains(agent.Note, agent.Program)) {
			fmt.Fprintf(w, "            %s\n", agent.Note)
		}
	}
	fmt.Fprintln(w, "\nLogin items")
	if loginErr != "" {
		fmt.Fprintf(w, "  unavailable: %s\n", loginErr)
		return
	}
	if strings.TrimSpace(login) == "" {
		fmt.Fprintln(w, "  none")
		return
	}
	fmt.Fprintf(w, "  %s\n", strings.TrimSpace(login))
}

func writeExtensions(w io.Writer, groups []extensionGroup) {
	if len(groups) == 0 {
		fmt.Fprintln(w, "No user extensions found.")
		return
	}
	for _, group := range groups {
		fmt.Fprintf(w, "%s\n  %s\n", group.Name, group.Path)
		for _, e := range group.Entries {
			fmt.Fprintf(w, "  %10s  %s\n", formatByteSize(e.Bytes), e.Name)
		}
	}
}

func writeMaintenance(w io.Writer, commands []maintCommand, apply bool) {
	for _, c := range commands {
		fmt.Fprintf(w, "%s\n  %s\n  $ %s\n", c.ID, c.Description, strings.Join(c.Argv, " "))
	}
	if !apply {
		fmt.Fprintln(w, "\nDry run. Pass --apply to run a command.")
	}
}
