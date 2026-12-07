package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"time"
)

type extensionGroup struct {
	Name    string           `json:"name"`
	Path    string           `json:"path"`
	Entries []extensionEntry `json:"entries,omitempty"`
}

type extensionEntry struct {
	Name  string `json:"name"`
	Bytes int64  `json:"bytes"`
}

func (h *Host) listExtensions() []extensionGroup {
	specs := []struct{ name, rel string }{
		{"Preference panes", "Library/PreferencePanes"},
		{"Screen savers", "Library/Screen Savers"},
		{"Input methods", "Library/Input Methods"},
		{"Quick Look", "Library/QuickLook"},
		{"Audio plug-ins", "Library/Audio/Plug-Ins"},
		{"Internet plug-ins", "Library/Internet Plug-Ins"},
		{"Safari extensions", "Library/Safari/Extensions"},
		{"Widgets", "Library/Widgets"},
	}
	var groups []extensionGroup
	for _, spec := range specs {
		parent := h.rel(spec.rel)
		entries, err := os.ReadDir(parent)
		if err != nil {
			if !os.IsNotExist(err) {
				h.warn("%s: %v", parent, err)
			}
			continue
		}
		group := extensionGroup{Name: spec.name, Path: parent}
		for _, e := range entries {
			if !pathElementOK(e.Name()) || e.Name() == ".DS_Store" {
				continue
			}
			path := joinUnder(parent, e.Name())
			info, err := os.Lstat(path)
			if err != nil || info.Mode()&os.ModeSymlink != 0 {
				continue
			}
			size := info.Size()
			if info.IsDir() {
				size, err = directorySize(path)
				if err != nil {
					h.warn("%s: %v", path, err)
					continue
				}
			}
			group.Entries = append(group.Entries, extensionEntry{Name: e.Name(), Bytes: size})
		}
		if len(group.Entries) > 0 {
			groups = append(groups, group)
		}
	}
	return groups
}

type maintCommand struct {
	ID          string   `json:"id"`
	Description string   `json:"description"`
	Argv        []string `json:"argv"`
}

func maintenanceCommands() []maintCommand {
	return []maintCommand{
		{
			ID:          "launch-services",
			Description: "Reset the user Launch Services database",
			Argv:        []string{lsregisterPath, "-kill", "-r", "-domain", "user"},
		},
		{
			ID:          "dns",
			Description: "Flush the DNS cache with dscacheutil. A full flush also restarts mDNSResponder, which needs an administrator.",
			Argv:        []string{"dscacheutil", "-flushcache"},
		},
	}
}

func maintenanceByID(id string) (maintCommand, bool) {
	for _, c := range maintenanceCommands() {
		if c.ID == id {
			return c, true
		}
	}
	return maintCommand{}, false
}

func (h *Host) runMaintenance(id string) error {
	switch id {
	case "launch-services":
		return h.runCommandID("launch-services-user")
	case "dns":
		return h.runCommandID("dns-flush")
	default:
		return fmt.Errorf("unknown maintenance command %s", id)
	}
}

func (h *Host) softwareUpdates() (string, error) {
	if h.Runner == nil {
		return "", fmt.Errorf("softwareupdate is unavailable")
	}
	if _, err := h.Runner.LookPath("softwareupdate"); err != nil {
		return "", fmt.Errorf("softwareupdate: %w", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()
	out, err := h.Runner.Run(ctx, "softwareupdate", "-l")
	if err != nil {
		return out, err
	}
	return strings.TrimSpace(out), nil
}

func (h *Host) brewOutdated() (string, error) {
	if h.Runner == nil {
		return "", exec.ErrNotFound
	}
	if _, err := h.Runner.LookPath("brew"); err != nil {
		return "", err
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	out, err := h.Runner.Run(ctx, "brew", "outdated")
	if err != nil {
		return out, err
	}
	return strings.TrimSpace(out), nil
}

func notFound(err error) bool {
	return errors.Is(err, exec.ErrNotFound) || os.IsNotExist(err)
}
