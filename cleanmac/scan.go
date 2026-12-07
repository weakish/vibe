package main

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"sort"
	"strings"
	"time"
)

func (h *Host) scan(ids []string, willRemove map[string]bool) Report {
	rep := Report{
		DryRun:  true,
		Scanned: append([]string(nil), ids...),
	}
	if total, free, err := volumeUsage(h.Home); err != nil {
		h.warn("volume usage: %v", err)
	} else {
		rep.Volume = &Volume{Path: h.Home, TotalBytes: total, FreeBytes: free}
	}
	selected := map[string]bool{}
	for _, id := range ids {
		selected[id] = true
	}
	for _, def := range categoryTable() {
		if !selected[def.ID] {
			continue
		}
		cat := h.collectCategory(def)
		cat.WillRemove = willRemove[def.ID]
		if len(cat.Items) == 0 && cat.Detail == "" && len(cat.Commands) == 0 {
			continue
		}
		rep.Categories = append(rep.Categories, cat)
		rep.TotalBytes += cat.Bytes
		if def.Clean {
			rep.CleanBytes += cat.Bytes
		}
	}
	rep.Warnings = append([]string(nil), h.Warnings...)
	return rep
}

func (h *Host) collectCategory(def categoryDef) CategoryResult {
	cat := CategoryResult{
		ID:             def.ID,
		Name:           def.Name,
		Help:           def.Help,
		InDefaultClean: def.Clean,
	}
	var items []Item
	switch def.ID {
	case "caches":
		items = h.addDirectChildren(nil, "caches", h.rel("Library/Caches"), 0, func(name string) bool {
			return !sensitiveName(name) && name != ".DS_Store" && !packageCacheNameClaimed(name)
		})
	case "logs":
		items = h.addDirectChildren(nil, "logs", h.rel("Library/Logs"), 0, func(name string) bool {
			return name != "DiagnosticReports" && name != ".DS_Store" && !sensitiveName(name)
		})
	case "diagnostics":
		items = h.addDirectChildren(nil, "diagnostics", h.rel("Library/Logs/DiagnosticReports"), 0, func(name string) bool {
			return name != ".DS_Store"
		})
	case "temp":
		items = h.collectTemp()
	case "downloads":
		items = h.addDirectChildren(nil, "downloads", h.rel("Downloads"), partialDownloadMinAge, partialDownloadName)
	case "mail":
		for _, parent := range mailContentParents(h.Home) {
			items = h.addDirectChildren(items, "mail", parent, 0, func(name string) bool {
				return !sensitiveName(name)
			})
		}
	case "ios-updates":
		for _, parent := range absParents(h.Home, iosUpdateParents()) {
			items = h.addDirectChildren(items, "ios-updates", parent, 0, func(name string) bool {
				return !sensitiveName(name)
			})
		}
	case "xcode":
		for _, parent := range absParents(h.Home, xcodeParents()) {
			items = h.addDirectChildren(items, "xcode", parent, 0, func(name string) bool {
				return !sensitiveName(name) && name != ".DS_Store"
			})
		}
		if h.lookPath("xcrun") {
			cat.Commands = append(cat.Commands, "simctl-delete-unavailable")
		}
	case "browsers":
		items = h.collectBrowsers()
	case "packages":
		items = h.collectFixed(packagePairs(), "packages")
	case "trash":
		items = h.addDirectChildren(nil, "trash", h.trashDir(), 0, func(name string) bool {
			return name != ".DS_Store"
		})
	case "broken-agents":
		items = h.collectBrokenAgents()
	case "broken-prefs":
		items = h.collectBrokenPrefs()
	case "homebrew":
		cat.Detail = h.brewDryRun()
		if strings.TrimSpace(cat.Detail) != "" {
			cat.Commands = append(cat.Commands, "brew-cleanup")
		}
	}
	sortItems(items)
	parentErrors := map[string]error{}
	for _, item := range items {
		parent := parentDir(item.path())
		err, checked := parentErrors[parent]
		if !checked {
			err = requireUnlinkedDirectory(parent)
			parentErrors[parent] = err
			if err != nil {
				h.warn("%s: %v", parent, err)
			}
		}
		if err == nil {
			item.Path = item.path()
			cat.Items = append(cat.Items, item)
			cat.Bytes += item.Size
		}
	}
	return cat
}

func (h *Host) collectFixed(pairs []relPair, category string) []Item {
	var items []Item
	for _, pair := range pairs {
		if !pathElementOK(pair.Name) {
			continue
		}
		parent := h.rel(pair.Parent)
		path := joinUnder(parent, pair.Name)
		info, err := os.Lstat(path)
		if err != nil {
			if !os.IsNotExist(err) {
				h.warn("%s: %v", path, err)
			}
			continue
		}
		size, err := entrySize(path, info)
		if err != nil {
			if errors.Is(err, errSymlink) {
				h.warn("skipped symlink %s", path)
				continue
			}
			h.warn("%s: %v", path, err)
			continue
		}
		if info.IsDir() && size == 0 {
			continue
		}
		items = append(items, Item{Category: category, Parent: parent, Name: pair.Name, Size: size})
	}
	return items
}

func (h *Host) collectTemp() []Item {
	temp := cleanPath(h.TempDir)
	if temp == "" || !userTempDirectoryAllowed(temp, h.Home) {
		if h.TempDir != "" {
			h.warn("skipping temp directory %s", h.TempDir)
		}
		return nil
	}
	cutoff := h.now().Add(-tempMinAge)
	var items []Item
	err := walkFiles(temp, func(path string, info os.FileInfo) {
		if info.ModTime().After(cutoff) {
			return
		}
		rel, ok := relativeUnder(temp, path)
		if !ok {
			return
		}
		items = append(items, Item{
			Category:  "temp",
			Parent:    temp,
			RelPath:   rel,
			Size:      info.Size(),
			CheckedAt: cutoff,
		})
	})
	if err != nil && !os.IsNotExist(err) {
		h.warn("%s: %v", temp, err)
	}
	return items
}

func (h *Host) collectBrowsers() []Item {
	var items []Item
	for _, rule := range browserRules() {
		root := h.rel(rule.Root)
		if rule.Profiles {
			entries, err := os.ReadDir(root)
			if err != nil {
				if !os.IsNotExist(err) {
					h.warn("%s: %v", root, err)
				}
				continue
			}
			for _, e := range entries {
				if !profileAllowed(rule.ProfileKind, e.Name()) {
					continue
				}
				profile := joinUnder(root, e.Name())
				items = h.addNamedChildren(items, "browsers", profile, rule.Names)
				if rule.ServiceWorker {
					items = h.addNamedChildren(items, "browsers", joinUnder(profile, "Service Worker"), []string{"CacheStorage"})
				}
			}
			continue
		}
		items = h.addNamedChildren(items, "browsers", root, rule.Names)
		if rule.ServiceWorker {
			items = h.addNamedChildren(items, "browsers", joinUnder(root, "Service Worker"), []string{"CacheStorage"})
		}
	}
	items = append(items, h.collectFixed(browserFixedPairs(), "browsers")...)
	return items
}

func (h *Host) addNamedChildren(items []Item, category, parent string, names []string) []Item {
	for _, name := range names {
		if !pathElementOK(name) {
			continue
		}
		path := joinUnder(parent, name)
		info, err := os.Lstat(path)
		if err != nil {
			if !os.IsNotExist(err) {
				h.warn("%s: %v", path, err)
			}
			continue
		}
		size, err := entrySize(path, info)
		if err != nil {
			if errors.Is(err, errSymlink) {
				h.warn("skipped symlink %s", path)
				continue
			}
			h.warn("%s: %v", path, err)
			continue
		}
		if info.IsDir() && size == 0 {
			continue
		}
		it := Item{Category: category, Parent: parent, Name: name, Size: size}
		if !itemAllowed(h, it) {
			continue
		}
		items = append(items, it)
	}
	return items
}

func (h *Host) lookPath(name string) bool {
	if h.Runner == nil {
		return false
	}
	_, err := h.Runner.LookPath(name)
	return err == nil
}

func (h *Host) brewDryRun() string {
	if h.Runner == nil {
		return ""
	}
	if _, err := h.Runner.LookPath("brew"); err != nil {
		if !errors.Is(err, exec.ErrNotFound) && !os.IsNotExist(err) {
			h.warn("brew: %v", err)
		}
		return ""
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	out, err := h.Runner.Run(ctx, "brew", "cleanup", "--dry-run")
	if err != nil {
		h.warn("brew cleanup --dry-run: %v", err)
		return ""
	}
	return strings.TrimSpace(out)
}

func sortItems(items []Item) {
	sort.Slice(items, func(i, j int) bool {
		return lessItem(items[i], items[j])
	})
}

func lessItem(a, b Item) bool {
	if a.Size != b.Size {
		return a.Size > b.Size
	}
	return a.path() < b.path()
}
