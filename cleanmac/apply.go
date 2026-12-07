package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"
)

func (h *Host) applyItems(items []Item, commands []string) (ApplyResult, error) {
	var result ApplyResult
	ordered := orderForApply(items)
	seen := map[string]bool{}
	for _, it := range ordered {
		path := it.path()
		if seen[path] {
			continue
		}
		seen[path] = true
		action := it.action()
		err := h.removeItem(it)
		if errors.Is(err, errSkip) {
			continue
		}
		if err != nil {
			result.Failures = append(result.Failures, err.Error())
			continue
		}
		if action == "delete" {
			result.Deleted++
			result.DeletedBytes += it.Size
		} else {
			result.Moved++
			result.MovedBytes += it.Size
		}
	}
	ran := map[string]bool{}
	for _, id := range commands {
		if ran[id] {
			continue
		}
		ran[id] = true
		if err := h.runCommandID(id); err != nil {
			result.Failures = append(result.Failures, err.Error())
			continue
		}
		result.Commands = append(result.Commands, id)
	}
	if len(result.Failures) > 0 {
		return result, fmt.Errorf("%d removal%s failed", len(result.Failures), plural(len(result.Failures)))
	}
	return result, nil
}

// ApplyResult counts what a clean run changed.
type ApplyResult struct {
	Moved        int      `json:"moved"`
	MovedBytes   int64    `json:"moved_bytes"`
	Deleted      int      `json:"deleted"`
	DeletedBytes int64    `json:"deleted_bytes"`
	Commands     []string `json:"commands,omitempty"`
	Failures     []string `json:"failures,omitempty"`
}

func plural(n int) string {
	if n == 1 {
		return ""
	}
	return "s"
}

func orderForApply(items []Item) []Item {
	var leftovers, apps, rest []Item
	for _, it := range items {
		switch {
		case it.Category == "uninstall" && it.Kind == "leftover":
			leftovers = append(leftovers, it)
		case it.Category == "uninstall" && it.Kind == "app":
			apps = append(apps, it)
		default:
			rest = append(rest, it)
		}
	}
	out := append(append(leftovers, rest...), apps...)
	return out
}

func (h *Host) removeItem(it Item) error {
	if !itemAllowed(h, it) {
		return fmt.Errorf("refusing %s", it.path())
	}
	path := it.path()
	if err := requireUnlinkedDirectory(filepath.Dir(path)); err != nil {
		if os.IsNotExist(err) {
			return errSkip
		}
		return err
	}
	switch it.Category {
	case "broken-agents":
		missing, _, err := h.agentProgramMissing(path)
		if err != nil {
			if os.IsNotExist(err) {
				return errSkip
			}
			return fmt.Errorf("%s: %w", path, err)
		}
		if !missing {
			return errSkip
		}
	case "broken-prefs":
		if !h.prefStillBroken(it.Name, it.Parent) {
			return errSkip
		}
	case "uninstall":
		if err := h.confirmUninstall(it); err != nil {
			return err
		}
		if !itemAllowed(h, it) {
			return fmt.Errorf("refusing %s", path)
		}
	}
	info, err := os.Lstat(path)
	if err != nil {
		if os.IsNotExist(err) {
			return errSkip
		}
		return fmt.Errorf("%s: %w", path, err)
	}
	if info.Mode()&os.ModeSymlink != 0 && it.Category != "trash" {
		return fmt.Errorf("refusing symlink %s", path)
	}
	if (it.Category == "broken-agents" || it.Category == "broken-prefs") && !info.Mode().IsRegular() {
		return fmt.Errorf("refusing non-regular plist %s", path)
	}
	if !it.CheckedAt.IsZero() && info.ModTime().After(it.CheckedAt) {
		return errSkip
	}
	if withinPath(h.trashDir(), path) {
		return fmt.Errorf("refusing %s because it contains the Trash", path)
	}
	if it.Category == "trash" {
		if err := os.RemoveAll(path); err != nil {
			return fmt.Errorf("%s: %w", path, err)
		}
		return nil
	}
	return h.moveToTrash(path)
}

func (h *Host) moveToTrash(path string) error {
	trash := h.trashDir()
	if err := requireUnlinkedDirectory(h.Home); err != nil {
		return err
	}
	if err := os.Mkdir(trash, 0o700); err != nil && !os.IsExist(err) {
		return err
	}
	if err := requireUnlinkedDirectory(trash); err != nil {
		return err
	}
	base := filepath.Base(path)
	if !pathElementOK(base) {
		return fmt.Errorf("refusing %s", path)
	}
	dest := filepath.Join(trash, base)
	if _, err := os.Lstat(dest); err == nil {
		dest = filepath.Join(trash, fmt.Sprintf("%s %d", base, time.Now().UnixNano()))
	} else if !os.IsNotExist(err) {
		return err
	}
	if err := os.Rename(path, dest); err != nil {
		return fmt.Errorf("%s: %w", path, err)
	}
	return nil
}

func commandArgv(id string) ([]string, error) {
	switch id {
	case "brew-cleanup":
		return []string{"brew", "cleanup"}, nil
	case "simctl-delete-unavailable":
		return []string{"xcrun", "simctl", "delete", "unavailable"}, nil
	case "dns-flush":
		return []string{"dscacheutil", "-flushcache"}, nil
	case "launch-services-user":
		return []string{lsregisterPath, "-kill", "-r", "-domain", "user"}, nil
	default:
		return nil, fmt.Errorf("unknown command %s", id)
	}
}

const lsregisterPath = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"

func (h *Host) runCommandID(id string) error {
	argv, err := commandArgv(id)
	if err != nil {
		return err
	}
	if h.Runner == nil {
		return fmt.Errorf("%s: no command runner", id)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	_, err = h.Runner.Run(ctx, argv[0], argv[1:]...)
	if err != nil {
		return fmt.Errorf("%s: %w", id, err)
	}
	return nil
}
