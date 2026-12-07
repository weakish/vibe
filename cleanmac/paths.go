package main

import (
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

func requireUnlinkedDirectory(path string) error {
	absolute, err := filepath.Abs(path)
	if err != nil {
		return err
	}
	resolved, err := filepath.EvalSymlinks(absolute)
	if err != nil {
		return err
	}
	// macOS exposes the system temporary directories through these aliases.
	if runtime.GOOS == "darwin" && (withinPath(absolute, "/var") || withinPath(absolute, "/tmp")) {
		absolute = "/private" + absolute
	}
	if resolved != absolute {
		return fmt.Errorf("refusing directory %s through a symlink", path)
	}
	info, err := os.Stat(resolved)
	if err != nil {
		return err
	}
	if !info.IsDir() {
		return fmt.Errorf("%s is not a directory", path)
	}
	return nil
}

func joinRel(home, rel string) string {
	parts := strings.Split(rel, "/")
	all := make([]string, 0, 1+len(parts))
	all = append(all, home)
	for _, p := range parts {
		if p == "" {
			continue
		}
		all = append(all, p)
	}
	return filepath.Join(all...)
}

func joinUnder(parent, name string) string {
	if name == "" {
		return filepath.Clean(parent)
	}
	return filepath.Join(parent, name)
}

func pathElementOK(name string) bool {
	if name == "" || name == "." || name == ".." {
		return false
	}
	if strings.ContainsAny(name, `/\\`) {
		return false
	}
	for _, r := range name {
		if r < 0x20 || r == 0x7f {
			return false
		}
	}
	return true
}

func relativeUnder(root, path string) (string, bool) {
	rel, err := filepath.Rel(filepath.Clean(root), filepath.Clean(path))
	if err != nil || rel == "." {
		return "", false
	}
	if rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return "", false
	}
	for _, p := range strings.Split(rel, string(filepath.Separator)) {
		if !pathElementOK(p) {
			return "", false
		}
	}
	return rel, true
}

func sensitiveName(name string) bool {
	n := strings.ToLower(name)
	for _, s := range []string{"keychain", "password", "cookie", "creditcard", "secret"} {
		if strings.Contains(n, s) {
			return true
		}
	}
	return false
}

func isCriticalPath(path, home string) bool {
	c := filepath.Clean(path)
	critical := []string{
		"/", "/System", "/usr", "/bin", "/sbin", "/etc", "/var", "/private",
		"/Library", "/Applications", "/Users", "/Volumes", "/dev", "/opt",
		"/private/var", "/private/etc", "/home", "/tmp",
		filepath.Clean(home),
		filepath.Join(home, "Library"),
		filepath.Join(home, "Library", "Application Support"),
		filepath.Join(home, "Documents"),
		filepath.Join(home, "Desktop"),
		filepath.Join(home, "Pictures"),
		filepath.Join(home, "Movies"),
		filepath.Join(home, "Music"),
		filepath.Join(home, "Downloads"),
		filepath.Join(home, "Library", "Preferences"),
		filepath.Join(home, "Library", "Caches"),
		filepath.Join(home, "Library", "Logs"),
		filepath.Join(home, "Library", "Containers"),
		filepath.Join(home, "Library", "Group Containers"),
		filepath.Join(home, "Library", "LaunchAgents"),
	}
	for _, p := range critical {
		if c == filepath.Clean(p) {
			return true
		}
	}
	return false
}

func validateHomeDirectory(home string) error {
	if home == "" {
		return usageErr("home is empty")
	}
	c := filepath.Clean(home)
	switch c {
	case "/", "/Users", "/home", "/var", "/private", "/System", "/Library", "/Applications", "/tmp":
		return usageErr("refusing home " + c)
	}
	info, err := os.Stat(c)
	if err != nil {
		return err
	}
	if !info.IsDir() {
		return usageErr("home is not a directory")
	}
	return nil
}

// userTempDirectoryAllowed is the per-user temp directory, not /tmp.
// macOS uses /var/folders/<xx>/<yy>/T. A directory under home named tmp,
// temp, or T is accepted so tests and unusual setups stay explicit.
func userTempDirectoryAllowed(temp, home string) bool {
	c := filepath.Clean(temp)
	if c == "" || c == home || isCriticalPath(c, home) {
		return false
	}
	base := filepath.Base(c)
	if rel, ok := relativeUnder(home, c); ok && rel != "" {
		return base == "tmp" || base == "temp" || base == "T"
	}
	sep := string(filepath.Separator)
	if filepath.Base(c) != "T" {
		return false
	}
	if !strings.Contains(c, sep+"folders"+sep) {
		return false
	}
	parts := strings.Split(c, sep)
	return len(parts) >= 5
}

func specificAppName(name string) bool {
	if !pathElementOK(name) {
		return false
	}
	n := strings.ToLower(strings.TrimSpace(name))
	if len([]rune(n)) < 3 || sensitiveName(n) {
		return false
	}
	switch n {
	case "cache", "caches", "logs", "log", "helper", "helpers", "agent",
		"service", "updater", "update", "plugin", "plugins", "extension",
		"extensions", "library", "system", "default", "shared", "common",
		"support", "data", "user", "users", "app", "application", "apple",
		"documents", "desktop", "pictures", "movies", "music", "downloads",
		"trash", "applications":
		return false
	}
	return true
}
