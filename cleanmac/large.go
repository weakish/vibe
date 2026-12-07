package main

import (
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// LargeFile is one file or collapsed directory at or above the size threshold.
type LargeFile struct {
	Path     string    `json:"path"`
	Bytes    int64     `json:"bytes"`
	Modified time.Time `json:"modified"`
}

// LargeReport is the result of a large-file scan. The scan does not delete.
type LargeReport struct {
	MinBytes int64       `json:"min_bytes"`
	Older    string      `json:"older,omitempty"`
	Roots    []string    `json:"roots"`
	Files    []LargeFile `json:"files"`
	Bytes    int64       `json:"bytes"`
	Warnings []string    `json:"warnings,omitempty"`
}

func (h *Host) scanLarge(roots []string, min int64, older time.Duration, limit int) (LargeReport, error) {
	rep := LargeReport{MinBytes: min, Roots: roots}
	home, err := filepath.Abs(h.Home)
	if err != nil {
		return LargeReport{}, err
	}
	home, err = filepath.EvalSymlinks(home)
	if err != nil {
		return LargeReport{}, err
	}
	if older > 0 {
		rep.Older = older.String()
	}
	cutoff := time.Time{}
	if older > 0 {
		cutoff = h.now().Add(-older)
	}
	seen := map[string]bool{}
	for _, root := range roots {
		absolute, err := filepath.Abs(root)
		if err != nil {
			return LargeReport{}, err
		}
		if err := validateLargeRoot(absolute); err != nil {
			return LargeReport{}, err
		}
		resolved, err := filepath.EvalSymlinks(absolute)
		if err != nil {
			return LargeReport{}, err
		}
		if err := validateLargeRoot(resolved); err != nil {
			return LargeReport{}, fmt.Errorf("%s: %w", root, err)
		}
		dev, ok := deviceID(resolved)
		if !ok {
			return LargeReport{}, fmt.Errorf("%s: cannot read device", resolved)
		}
		files, err := h.largeUnder(resolved, home, dev, min, cutoff)
		if err != nil {
			return LargeReport{}, err
		}
		for _, file := range files {
			if !seen[file.Path] {
				rep.Files = append(rep.Files, file)
				seen[file.Path] = true
			}
		}
	}
	sort.Slice(rep.Files, func(i, j int) bool {
		if rep.Files[i].Bytes != rep.Files[j].Bytes {
			return rep.Files[i].Bytes > rep.Files[j].Bytes
		}
		return rep.Files[i].Path < rep.Files[j].Path
	})
	if limit > 0 && len(rep.Files) > limit {
		rep.Files = rep.Files[:limit]
	}
	for _, f := range rep.Files {
		rep.Bytes += f.Bytes
	}
	rep.Warnings = append([]string(nil), h.Warnings...)
	return rep, nil
}

func validateLargeRoot(path string) error {
	c := cleanPath(path)
	switch c {
	case "/", "/System", "/usr", "/bin", "/sbin", "/etc", "/var", "/private",
		"/Library", "/Users", "/Volumes", "/dev", "/opt", "/home", "/tmp",
		"/private/var", "/private/etc":
		return fmt.Errorf("refusing to scan %s", c)
	}
	return nil
}

func (h *Host) largeUnder(root, home string, dev uint64, min int64, cutoff time.Time) ([]LargeFile, error) {
	var files []LargeFile
	err := filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			if errorsIsPermission(err) {
				h.warn("%s: %v", path, err)
				return nil
			}
			return err
		}
		if d.Type()&os.ModeSymlink != 0 {
			if path != root {
				return nil
			}
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		if path != root {
			if childDev, ok := deviceID(path); ok && childDev != dev {
				if info.IsDir() {
					return fs.SkipDir
				}
				return nil
			}
		}
		if info.IsDir() {
			if skipAsOneUnit(path) {
				size, err := directorySize(path)
				if err != nil {
					h.warn("%s: %v", path, err)
					return fs.SkipDir
				}
				h.addLarge(&files, path, size, info.ModTime(), min, cutoff)
				return fs.SkipDir
			}
			if path != root && shouldSkipLargeDir(path, home) {
				return fs.SkipDir
			}
			return nil
		}
		if !info.Mode().IsRegular() {
			return nil
		}
		h.addLarge(&files, path, info.Size(), info.ModTime(), min, cutoff)
		return nil
	})
	return files, err
}

func (h *Host) addLarge(files *[]LargeFile, path string, size int64, mod time.Time, min int64, cutoff time.Time) {
	if size < min {
		return
	}
	if !cutoff.IsZero() && mod.After(cutoff) {
		return
	}
	*files = append(*files, LargeFile{Path: path, Bytes: size, Modified: mod})
}

func shouldSkipLargeDir(path, home string) bool {
	base := filepath.Base(path)
	if base == "Library" && cleanPath(filepath.Dir(path)) == cleanPath(home) {
		return true
	}
	return base == ".Trash"
}

func skipAsOneUnit(path string) bool {
	base := filepath.Base(path)
	if base == "node_modules" || base == ".git" {
		return true
	}
	for _, suf := range []string{".app", ".photoslibrary", ".musiclibrary", ".bundle", ".framework"} {
		if strings.HasSuffix(strings.ToLower(base), suf) {
			return true
		}
	}
	return false
}

func errorsIsPermission(err error) bool {
	return os.IsPermission(err)
}

func defaultLargeRoots(home string) []string {
	var roots []string
	for _, name := range []string{"Downloads", "Desktop", "Documents", "Movies"} {
		path := joinUnder(home, name)
		if info, err := os.Stat(path); err == nil && info.IsDir() {
			roots = append(roots, path)
		}
	}
	return roots
}
