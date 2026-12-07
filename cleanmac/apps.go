package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// App is an application bundle discovered on disk.
type App struct {
	Name       string `json:"name"`
	BundleID   string `json:"bundle_id,omitempty"`
	BundleName string `json:"bundle_name,omitempty"`
	Path       string `json:"path"`
	Bytes      int64  `json:"bytes"`
	System     bool   `json:"system"`
	Executable string `json:"-"`
}

func (h *Host) discoverApps() []App {
	seen := map[string]bool{}
	var apps []App
	for _, root := range h.appRoots() {
		h.scanAppDir(root, 0, seen, &apps)
	}
	sortApps(apps)
	return apps
}

func (h *Host) scanAppDir(dir string, depth int, seen map[string]bool, apps *[]App) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		if !os.IsNotExist(err) {
			h.warn("%s: %v", dir, err)
		}
		return
	}
	for _, e := range entries {
		name := e.Name()
		if !pathElementOK(name) {
			continue
		}
		path := joinUnder(dir, name)
		if strings.HasSuffix(name, ".app") {
			key := cleanPath(path)
			if seen[key] {
				continue
			}
			seen[key] = true
			*apps = append(*apps, h.loadApp(path))
			continue
		}
		if depth == 0 && e.IsDir() {
			h.scanAppDir(path, 1, seen, apps)
		}
	}
}

func (h *Host) loadApp(path string) App {
	app := App{Path: path, Name: strings.TrimSuffix(filepath.Base(path), ".app")}
	info, err := os.Lstat(path)
	if err != nil {
		h.warn("%s: %v", path, err)
		return app
	}
	if info.Mode()&os.ModeSymlink != 0 {
		h.warn("skipped symlink %s", path)
		return app
	}
	size, err := directorySize(path)
	if err != nil {
		h.warn("%s: %v", path, err)
	}
	app.Bytes = size
	vals, err := readPlistFile(filepath.Join(path, "Contents", "Info.plist"), h.Runner)
	if err != nil {
		h.warn("%s: %v", path, err)
		return app
	}
	app.BundleID = vals["CFBundleIdentifier"].String
	app.BundleName = vals["CFBundleName"].String
	app.Executable = vals["CFBundleExecutable"].String
	app.System = strings.HasPrefix(app.BundleID, "com.apple.") || withinPath(path, "/System")
	return app
}

func sortApps(apps []App) {
	for i := 1; i < len(apps); i++ {
		j := i
		for j > 0 && (apps[j].Bytes > apps[j-1].Bytes || (apps[j].Bytes == apps[j-1].Bytes && apps[j].Path < apps[j-1].Path)) {
			apps[j], apps[j-1] = apps[j-1], apps[j]
			j--
		}
	}
}

func (h *Host) installedBundleIDs() (map[string]bool, error) {
	if h.idsSet {
		return h.ids, h.idsErr
	}
	apps := h.discoverApps()
	if len(apps) == 0 {
		h.idsSet = true
		h.idsErr = fmt.Errorf("no applications found")
		return nil, h.idsErr
	}
	ids := map[string]bool{}
	for _, app := range apps {
		if app.BundleID == "" {
			h.idsSet = true
			h.idsErr = fmt.Errorf("could not read Info.plist for %s", app.Path)
			return nil, h.idsErr
		}
		ids[app.BundleID] = true
	}
	h.ids = ids
	h.idsSet = true
	return ids, nil
}

func (h *Host) planUninstall(query string) ([]Item, error) {
	query = strings.TrimSpace(query)
	if query == "" {
		return nil, usageErr("usage: cleanmac uninstall <app>")
	}
	matches := matchApps(h.discoverApps(), query)
	if len(matches) == 0 {
		return nil, fmt.Errorf("no application matches %q", query)
	}
	if len(matches) > 1 {
		var b strings.Builder
		for _, a := range matches {
			fmt.Fprintf(&b, "\n  %s  %s", a.BundleID, a.Path)
		}
		return nil, fmt.Errorf("multiple applications match %q:%s", query, b.String())
	}
	app := matches[0]
	if err := requireUnlinkedDirectory(app.Path); err != nil {
		return nil, err
	}
	if app.System || strings.HasPrefix(app.BundleID, "com.apple.") || withinPath(app.Path, "/System") {
		return nil, fmt.Errorf("refusing to uninstall %s", app.Path)
	}
	if !bundleIDShape(app.BundleID) {
		return nil, fmt.Errorf("could not read a bundle id for %s", app.Path)
	}
	appItem := Item{
		Category: "uninstall",
		Kind:     "app",
		BundleID: app.BundleID,
		Parent:   filepath.Dir(app.Path),
		Name:     filepath.Base(app.Path),
		Size:     app.Bytes,
		AppPath:  app.Path,
	}
	appItem.Path = appItem.path()
	if !itemAllowed(h, appItem) {
		return nil, fmt.Errorf("refusing %s", app.Path)
	}
	items := []Item{appItem}
	for _, extra := range h.leftoverItems(app) {
		if !itemAllowed(h, extra) {
			continue
		}
		if err := requireUnlinkedDirectory(extra.Parent); err != nil {
			return nil, err
		}
		extra.Path = extra.path()
		items = append(items, extra)
	}
	return items, nil
}

func matchApps(apps []App, query string) []App {
	if strings.ContainsAny(query, `/\`) {
		want := cleanPath(query)
		var out []App
		for _, app := range apps {
			if cleanPath(app.Path) == want {
				out = append(out, app)
			}
		}
		return out
	}
	var out []App
	for _, app := range apps {
		if app.BundleID == query || strings.EqualFold(app.Name, query) || strings.EqualFold(app.BundleName, query) {
			out = append(out, app)
		}
	}
	return out
}

type leftoverCand struct {
	parent string
	name   string
	match  string
}

func (h *Host) leftoverItems(app App) []Item {
	id := app.BundleID
	var cands []leftoverCand
	addID := func(rel, name string) {
		cands = append(cands, leftoverCand{parent: h.rel(rel), name: name})
	}
	addID("Library/Caches", id)
	addID("Library/Logs", id)
	addID("Library/Containers", id)
	addID("Library/Application Scripts", id)
	addID("Library/WebKit", id)
	addID("Library/HTTPStorages", id)
	addID("Library/Application Support", id)
	addID("Library/Preferences", id+".plist")
	addID("Library/LaunchAgents", id+".plist")
	addID("Library/Saved Application State", id+".savedState")
	for _, name := range []string{app.BundleName, app.Executable} {
		if !specificAppName(name) || name == id {
			continue
		}
		cands = append(cands, leftoverCand{parent: h.rel("Library/Application Support"), name: name, match: name})
		cands = append(cands, leftoverCand{parent: h.rel("Library/Logs"), name: name, match: name})
	}
	cands = append(cands, h.groupContainerCandidates(id)...)
	cands = append(cands, h.byHostCandidates(id)...)

	seen := map[string]bool{}
	var items []Item
	for _, c := range cands {
		if !pathElementOK(c.name) {
			continue
		}
		path := joinUnder(c.parent, c.name)
		if seen[path] {
			continue
		}
		seen[path] = true
		info, err := os.Lstat(path)
		if err != nil {
			continue
		}
		if info.Mode()&os.ModeSymlink != 0 {
			h.warn("skipped symlink %s", path)
			continue
		}
		size, err := entrySize(path, info)
		if err != nil {
			h.warn("%s: %v", path, err)
			continue
		}
		items = append(items, Item{
			Category:  "uninstall",
			Kind:      "leftover",
			BundleID:  id,
			Parent:    c.parent,
			Name:      c.name,
			MatchName: c.match,
			AppPath:   app.Path,
			Size:      size,
		})
	}
	return items
}

func (h *Host) groupContainerCandidates(id string) []leftoverCand {
	parent := h.rel("Library/Group Containers")
	entries, err := os.ReadDir(parent)
	if err != nil {
		return nil
	}
	var out []leftoverCand
	suffix := "." + id
	for _, e := range entries {
		name := e.Name()
		if name == id || (strings.HasSuffix(name, suffix) && pathElementOK(strings.TrimSuffix(name, suffix))) {
			out = append(out, leftoverCand{parent: parent, name: name})
		}
	}
	return out
}

func (h *Host) byHostCandidates(id string) []leftoverCand {
	parent := h.rel("Library/Preferences/ByHost")
	entries, err := os.ReadDir(parent)
	if err != nil {
		return nil
	}
	var out []leftoverCand
	prefix := id + "."
	for _, e := range entries {
		name := e.Name()
		if strings.HasPrefix(name, prefix) && strings.HasSuffix(name, ".plist") && bundleIDFromByHost(name) == id {
			out = append(out, leftoverCand{parent: parent, name: name})
		}
	}
	return out
}

func (h *Host) confirmUninstall(it Item) error {
	appPath := it.AppPath
	if it.Kind == "app" {
		appPath = it.path()
	}
	if appPath == "" {
		return fmt.Errorf("uninstall item is missing its app")
	}
	if err := requireUnlinkedDirectory(appPath); err != nil {
		return err
	}
	vals, err := readPlistFile(filepath.Join(appPath, "Contents", "Info.plist"), h.Runner)
	if err != nil {
		return fmt.Errorf("%s: %w", appPath, err)
	}
	id := vals["CFBundleIdentifier"].String
	if id != it.BundleID || strings.HasPrefix(id, "com.apple.") || !bundleIDShape(id) {
		return fmt.Errorf("refusing %s: bundle id is %q", it.path(), id)
	}
	if it.Kind == "leftover" && it.MatchName != "" {
		if it.MatchName != vals["CFBundleName"].String && it.MatchName != vals["CFBundleExecutable"].String {
			return fmt.Errorf("refusing leftover %s", it.path())
		}
		if !specificAppName(it.MatchName) {
			return fmt.Errorf("refusing leftover %s", it.path())
		}
	}
	return nil
}

func (h *Host) collectBrokenPrefs() []Item {
	ids, err := h.installedBundleIDs()
	if err != nil {
		h.warn("broken preferences: %v", err)
		return nil
	}
	var items []Item
	items = h.brokenPrefsIn(items, h.rel("Library/Preferences"), ids)
	items = h.brokenPrefsIn(items, h.rel("Library/Preferences/ByHost"), ids)
	return items
}

func (h *Host) brokenPrefsIn(items []Item, parent string, ids map[string]bool) []Item {
	entries, err := os.ReadDir(parent)
	if err != nil {
		if !os.IsNotExist(err) {
			h.warn("%s: %v", parent, err)
		}
		return items
	}
	for _, e := range entries {
		name := e.Name()
		if !brokenPrefNameAllowed(h.Home, parent, name) {
			continue
		}
		id := strings.TrimSuffix(name, ".plist")
		if parent == cleanPath(h.rel("Library/Preferences/ByHost")) {
			id = bundleIDFromByHost(name)
		}
		if ids[id] {
			continue
		}
		path := joinUnder(parent, name)
		info, err := os.Lstat(path)
		if err != nil || !info.Mode().IsRegular() {
			continue
		}
		items = append(items, Item{
			Category: "broken-prefs",
			Parent:   parent,
			Name:     name,
			Size:     info.Size(),
			Note:     "no app with bundle id " + id,
		})
	}
	return items
}

func (h *Host) prefStillBroken(name, parent string) bool {
	ids, err := h.installedBundleIDs()
	if err != nil {
		return false
	}
	id := strings.TrimSuffix(name, ".plist")
	if cleanPath(parent) == cleanPath(h.rel("Library/Preferences/ByHost")) {
		id = bundleIDFromByHost(name)
	}
	if !bundleIDShape(id) || strings.HasPrefix(id, "com.apple.") {
		return false
	}
	return !ids[id]
}
