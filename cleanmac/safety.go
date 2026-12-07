package main

import (
	"fmt"
	"path/filepath"
	"strings"
)

func cleanPath(path string) string {
	return filepath.Clean(path)
}

func parentDir(path string) string {
	return filepath.Dir(path)
}

func baseName(path string) string {
	return filepath.Base(path)
}

// itemAllowed is the removal boundary. The path that will be removed is
// rebuilt from the category, parent, and name; a mismatched item is refused.
func itemAllowed(h *Host, it Item) bool {
	if h == nil || h.Home == "" {
		return false
	}
	home := cleanPath(h.Home)
	if it.RelPath != "" {
		return tempItemAllowed(h, it)
	}
	if !pathElementOK(it.Name) {
		return false
	}
	parent := cleanPath(it.Parent)
	path := cleanPath(joinUnder(parent, it.Name))
	if path != cleanPath(it.path()) || isCriticalPath(path, home) {
		return false
	}
	if parent == path {
		return false
	}
	switch it.Category {
	case "caches":
		return parent == cleanPath(joinRel(home, "Library/Caches")) &&
			!sensitiveName(it.Name) && it.Name != ".DS_Store" && !packageCacheNameClaimed(it.Name)
	case "logs":
		return parent == cleanPath(joinRel(home, "Library/Logs")) &&
			it.Name != "DiagnosticReports" && it.Name != ".DS_Store" && !sensitiveName(it.Name)
	case "diagnostics":
		return parent == cleanPath(joinRel(home, "Library/Logs/DiagnosticReports")) && it.Name != ".DS_Store"
	case "downloads":
		return parent == cleanPath(joinRel(home, "Downloads")) && partialDownloadName(it.Name)
	case "mail":
		return pairAllowed(home, mailContentParents(home), parent, it.Name)
	case "ios-updates":
		return pairAllowed(home, absParents(home, iosUpdateParents()), parent, it.Name)
	case "xcode":
		return pairAllowed(home, absParents(home, xcodeParents()), parent, it.Name)
	case "packages":
		return fixedPairAllowed(home, packagePairs(), parent, it.Name)
	case "browsers":
		return browserPairAllowed(home, parent, it.Name)
	case "trash":
		return parent == cleanPath(h.trashDir())
	case "broken-agents":
		return parent == cleanPath(joinRel(home, "Library/LaunchAgents")) && strings.HasSuffix(it.Name, ".plist")
	case "broken-prefs":
		return brokenPrefNameAllowed(home, parent, it.Name)
	case "uninstall":
		return uninstallItemAllowed(h, it)
	default:
		return false
	}
}

func absParents(home string, rels []string) []string {
	out := make([]string, 0, len(rels))
	for _, rel := range rels {
		out = append(out, cleanPath(joinRel(home, rel)))
	}
	return out
}

func mailContentParents(home string) []string {
	// Children of these directories are the items. The directory itself stays.
	return absParents(home, []string{
		"Library/Containers/com.apple.mail/Data/Library/Mail Downloads",
		"Library/Mail Downloads",
	})
}

func pairAllowed(home string, parents []string, parent, name string) bool {
	if !pathElementOK(name) || sensitiveName(name) {
		return false
	}
	for _, p := range parents {
		if parent == p {
			return true
		}
	}
	return false
}

func fixedPairAllowed(home string, pairs []relPair, parent, name string) bool {
	for _, pair := range pairs {
		if !pathElementOK(pair.Name) || pair.Name != name {
			continue
		}
		if parent == cleanPath(joinRel(home, pair.Parent)) {
			return true
		}
	}
	return false
}

func brokenPrefNameAllowed(home, parent, name string) bool {
	if !strings.HasSuffix(name, ".plist") || sensitiveName(name) {
		return false
	}
	prefs := cleanPath(joinRel(home, "Library/Preferences"))
	byHost := cleanPath(joinRel(home, "Library/Preferences/ByHost"))
	if parent == prefs {
		id := strings.TrimSuffix(name, ".plist")
		return bundleIDShape(id) && !strings.HasPrefix(id, "com.apple.")
	}
	if parent == byHost {
		id := bundleIDFromByHost(name)
		return bundleIDShape(id) && !strings.HasPrefix(id, "com.apple.")
	}
	return false
}

func bundleIDShape(id string) bool {
	if !pathElementOK(id) || !strings.Contains(id, ".") {
		return false
	}
	for _, part := range strings.Split(id, ".") {
		if part == "" || strings.ContainsAny(part, " \t") {
			return false
		}
	}
	return true
}

func bundleIDFromByHost(name string) string {
	base := strings.TrimSuffix(name, ".plist")
	// com.example.app.8F2A1C3E-....plist or com.example.app.<hex>
	i := strings.LastIndex(base, ".")
	if i <= 0 {
		return ""
	}
	suffix := base[i+1:]
	if !looksLikeHostSuffix(suffix) {
		return ""
	}
	return base[:i]
}

func looksLikeHostSuffix(s string) bool {
	if len(s) < 8 {
		return false
	}
	for _, r := range s {
		switch {
		case r >= '0' && r <= '9', r >= 'a' && r <= 'f', r >= 'A' && r <= 'F', r == '-':
		default:
			return false
		}
	}
	return true
}

func tempItemAllowed(h *Host, it Item) bool {
	if it.Category != "temp" || it.Name != "" || it.RelPath == "" {
		return false
	}
	temp := cleanPath(h.TempDir)
	if !userTempDirectoryAllowed(temp, h.Home) {
		return false
	}
	if cleanPath(it.Parent) != temp {
		return false
	}
	rel, ok := relativeUnder(temp, cleanPath(it.path()))
	if !ok || rel != it.RelPath {
		return false
	}
	return true
}

func uninstallItemAllowed(h *Host, it Item) bool {
	if strings.HasPrefix(it.BundleID, "com.apple.") || !bundleIDShape(it.BundleID) {
		return false
	}
	path := cleanPath(it.path())
	if withinPath(path, "/System") {
		return false
	}
	switch it.Kind {
	case "app":
		return appBundleAllowed(h, it)
	case "leftover":
		return leftoverAllowed(h, it)
	default:
		return false
	}
}

func withinPath(path, root string) bool {
	path = cleanPath(path)
	root = cleanPath(root)
	if path == root {
		return true
	}
	rel, err := filepath.Rel(root, path)
	if err != nil {
		return false
	}
	return rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}

func appBundleAllowed(h *Host, it Item) bool {
	if !strings.HasSuffix(it.Name, ".app") {
		return false
	}
	parent := cleanPath(it.Parent)
	for _, root := range h.appRoots() {
		root = cleanPath(root)
		if (root != "/Applications" && isCriticalPath(root, h.Home)) || withinPath(root, "/System") {
			continue
		}
		if parent == root || (parentDir(parent) == root && !strings.HasSuffix(baseName(parent), ".app")) {
			return true
		}
	}
	return false
}

func (h *Host) appRoots() []string {
	if len(h.AppRoots) > 0 {
		return h.AppRoots
	}
	return []string{
		"/Applications",
		"/Applications/Utilities",
		joinRel(h.Home, "Applications"),
		"/System/Applications",
		"/System/Applications/Utilities",
	}
}

func leftoverAllowed(h *Host, it Item) bool {
	home := cleanPath(h.Home)
	parent := cleanPath(it.Parent)
	name := it.Name
	id := it.BundleID
	exact := map[string]string{
		"Library/Caches":                  id,
		"Library/Containers":              id,
		"Library/Application Scripts":     id,
		"Library/WebKit":                  id,
		"Library/HTTPStorages":            id,
		"Library/Preferences":             id + ".plist",
		"Library/LaunchAgents":            id + ".plist",
		"Library/Saved Application State": id + ".savedState",
	}
	for rel, want := range exact {
		if parent == cleanPath(joinRel(home, rel)) && name == want && pathElementOK(name) {
			return true
		}
	}
	if parent == cleanPath(joinRel(home, "Library/Preferences/ByHost")) {
		return strings.HasPrefix(name, id+".") && strings.HasSuffix(name, ".plist") &&
			bundleIDFromByHost(name) == id
	}
	if parent == cleanPath(joinRel(home, "Library/Group Containers")) {
		if name == id {
			return true
		}
		suffix := "." + id
		if !strings.HasSuffix(name, suffix) {
			return false
		}
		prefix := strings.TrimSuffix(name, suffix)
		return prefix != "" && pathElementOK(prefix)
	}
	support := cleanPath(joinRel(home, "Library/Application Support"))
	logs := cleanPath(joinRel(home, "Library/Logs"))
	if parent == support || parent == logs {
		if name == id {
			return true
		}
		return it.MatchName != "" && name == it.MatchName && specificAppName(it.MatchName)
	}
	return false
}

func rootBlocked(euid int, allow bool) bool {
	return euid == 0 && !allow
}

func foreignOSBlocked(goos string, allow, apply bool) bool {
	return apply && goos != "darwin" && !allow
}

func refuseApplyContext(goos string, euid int, apply, allowForeign, allowRoot bool) error {
	if !apply {
		return nil
	}
	if rootBlocked(euid, allowRoot) {
		return fmt.Errorf("refusing to modify files as root (pass --allow-root to override)")
	}
	if foreignOSBlocked(goos, allowForeign, apply) {
		return fmt.Errorf("refusing to modify files on %s (pass --allow-foreign-os to override)", goos)
	}
	return nil
}
