package main

import "strings"

type categoryDef struct {
	ID    string
	Name  string
	Help  string
	Clean bool
}

func categoryTable() []categoryDef {
	return []categoryDef{
		{"caches", "User caches", "Per-app folders in ~/Library/Caches", true},
		{"logs", "User logs", "Folders and files in ~/Library/Logs", true},
		{"diagnostics", "Diagnostic reports", "Crash and spin reports", true},
		{"temp", "Temporary files", "Files in the user temp directory older than 24h", true},
		{"downloads", "Partial downloads", "Incomplete downloads in ~/Downloads older than 24h", true},
		{"mail", "Mail downloads", "Saved Mail attachment downloads", true},
		{"ios-updates", "iOS updates", "Downloaded device software updates", true},
		{"browsers", "Browser caches", "Browser and chat-app cache folders outside ~/Library/Caches", true},
		{"packages", "Package caches", "pip, npm, Go, Gradle, Cargo, Homebrew, and similar caches", true},
		{"trash", "Trash", "Files already in the Trash (removing them is permanent)", false},
		{"xcode", "Xcode junk", "DerivedData, Simulator caches, and unavailable simulators", false},
		{"broken-agents", "Broken login agents", "User LaunchAgents whose program is missing", false},
		{"broken-prefs", "Broken preferences", "Preference files for bundle IDs with no installed app", false},
		{"homebrew", "Homebrew", "brew cleanup (old versions and the download cache)", false},
	}
}

func categoryByID(id string) (categoryDef, bool) {
	for _, c := range categoryTable() {
		if c.ID == id {
			return c, true
		}
	}
	return categoryDef{}, false
}

func allCategoryIDs() []string {
	out := make([]string, 0, 14)
	for _, c := range categoryTable() {
		out = append(out, c.ID)
	}
	return out
}

func defaultCleanIDs() []string {
	var out []string
	for _, c := range categoryTable() {
		if c.Clean {
			out = append(out, c.ID)
		}
	}
	return out
}

func normalizeCategoryIDs(args []string) ([]string, error) {
	if len(args) == 0 {
		return nil, usageErr("name at least one category")
	}
	seen := map[string]bool{}
	var out []string
	for _, a := range args {
		id := strings.ToLower(a)
		if _, ok := categoryByID(id); !ok {
			return nil, usageErr("unknown category " + a)
		}
		if seen[id] {
			continue
		}
		seen[id] = true
		out = append(out, id)
	}
	return out, nil
}

type relPair struct {
	Parent string
	Name   string
}

func packagePairs() []relPair {
	return []relPair{
		{".npm", "_cacache"},
		{".gradle", "caches"},
		{".cargo/registry", "cache"},
		{".cache", "pip"},
		{"Library/Caches", "pip"},
		{"Library/Caches", "pipenv"},
		{"Library/Caches", "yarn"},
		{"Library/Caches", "pnpm"},
		{"Library/Caches", "Homebrew"},
		{"Library/Caches", "go-build"},
		{"Library/Caches", "go-mod"},
		{"Library/Caches", "org.swift.swiftpm"},
		{"Library/Caches", "deno"},
		{"Library/Caches", "composer"},
		{"Library/Caches", "electron"},
		{"Library/Caches", "bun"},
		{"Library/Caches", "typescript"},
		{"Library/Caches", "node-gyp"},
	}
}

func packageCacheNameClaimed(name string) bool {
	for _, p := range packagePairs() {
		if p.Parent == "Library/Caches" && p.Name == name {
			return true
		}
	}
	return false
}

func iosUpdateParents() []string {
	return []string{
		"Library/iTunes/iPhone Software Updates",
		"Library/iTunes/iPad Software Updates",
		"Library/iTunes/Apple TV Software Updates",
	}
}

func xcodeParents() []string {
	return []string{
		"Library/Developer/Xcode/DerivedData",
		"Library/Developer/CoreSimulator/Caches",
		"Library/Developer/Xcode/iOS Device Logs",
	}
}

type browserRule struct {
	Root          string
	Profiles      bool
	ProfileKind   string // "chromium" or "any"
	Names         []string
	ServiceWorker bool
}

func browserRules() []browserRule {
	cacheNames := []string{"Cache", "Code Cache", "GPUCache", "ShaderCache"}
	editorNames := []string{"Cache", "Code Cache", "GPUCache", "CachedExtensionVSIXs"}
	chromium := func(root string) browserRule {
		return browserRule{Root: root, Profiles: true, ProfileKind: "chromium", Names: cacheNames, ServiceWorker: true}
	}
	return []browserRule{
		chromium("Library/Application Support/Google/Chrome"),
		chromium("Library/Application Support/Google/Chrome Canary"),
		chromium("Library/Application Support/Chromium"),
		chromium("Library/Application Support/BraveSoftware/Brave-Browser"),
		chromium("Library/Application Support/Microsoft Edge"),
		chromium("Library/Application Support/Microsoft Edge Canary"),
		chromium("Library/Application Support/Arc/User Data"),
		chromium("Library/Application Support/Vivaldi"),
		chromium("Library/Application Support/Opera"),
		chromium("Library/Application Support/com.operasoftware.Opera"),
		chromium("Library/Application Support/Orion"),
		{Root: "Library/Application Support/Firefox/Profiles", Profiles: true, ProfileKind: "any", Names: []string{"cache2", "startupCache"}},
		{Root: "Library/Application Support/Firefox Nightly/Profiles", Profiles: true, ProfileKind: "any", Names: []string{"cache2", "startupCache"}},
		{Root: "Library/Application Support/Firefox Developer Edition/Profiles", Profiles: true, ProfileKind: "any", Names: []string{"cache2", "startupCache"}},
		{Root: "Library/Application Support/Slack", Names: cacheNames, ServiceWorker: true},
		{Root: "Library/Application Support/discord", Names: cacheNames, ServiceWorker: true},
		{Root: "Library/Application Support/Code", Names: editorNames, ServiceWorker: true},
		{Root: "Library/Application Support/Code - Insiders", Names: editorNames, ServiceWorker: true},
		{Root: "Library/Application Support/Cursor", Names: editorNames, ServiceWorker: true},
	}
}

func browserFixedPairs() []relPair {
	return []relPair{
		{"Library/Containers/com.apple.Safari/Data/Library", "Caches"},
	}
}

func chromiumProfile(name string) bool {
	if !pathElementOK(name) {
		return false
	}
	switch name {
	case "Default", "Guest Profile", "System Profile":
		return true
	}
	rest, ok := strings.CutPrefix(name, "Profile ")
	if !ok || rest == "" {
		return false
	}
	for _, r := range rest {
		if r < '0' || r > '9' {
			return false
		}
	}
	return true
}

func nameIn(list []string, name string) bool {
	for _, n := range list {
		if n == name {
			return true
		}
	}
	return false
}

func browserPairAllowed(home, parent, name string) bool {
	if !pathElementOK(name) {
		return false
	}
	parent = cleanPath(parent)
	for _, rule := range browserRules() {
		root := cleanPath(joinRel(home, rule.Root))
		if rule.Profiles {
			profile := baseName(parent)
			if cleanPath(parentDir(parent)) == root && profileAllowed(rule.ProfileKind, profile) && nameIn(rule.Names, name) {
				return true
			}
			if rule.ServiceWorker && name == "CacheStorage" && baseName(parent) == "Service Worker" {
				profile = baseName(parentDir(parent))
				if cleanPath(parentDir(parentDir(parent))) == root && profileAllowed(rule.ProfileKind, profile) {
					return true
				}
			}
			continue
		}
		if parent == root && nameIn(rule.Names, name) {
			return true
		}
		if rule.ServiceWorker && parent == cleanPath(joinUnder(root, "Service Worker")) && name == "CacheStorage" {
			return true
		}
	}
	for _, pair := range browserFixedPairs() {
		if parent == cleanPath(joinRel(home, pair.Parent)) && name == pair.Name && pathElementOK(pair.Name) {
			return true
		}
	}
	return false
}

func profileAllowed(kind, name string) bool {
	switch kind {
	case "chromium":
		return chromiumProfile(name)
	case "any":
		return pathElementOK(name) && !sensitiveName(name)
	default:
		return false
	}
}

func partialDownloadName(name string) bool {
	n := strings.ToLower(name)
	for _, suf := range []string{".crdownload", ".download", ".part", ".partial", ".opdownload"} {
		if strings.HasSuffix(n, suf) {
			return true
		}
	}
	return false
}
