package main

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"syscall"
	"time"
)

func directorySize(root string) (int64, error) {
	var total int64
	err := filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			if path != root && errors.Is(err, os.ErrPermission) {
				return nil
			}
			return err
		}
		if d.Type()&os.ModeSymlink != 0 {
			return nil
		}
		if !d.Type().IsRegular() {
			return nil
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		total += info.Size()
		return nil
	})
	return total, err
}

func entrySize(path string, info os.FileInfo) (int64, error) {
	if info.Mode()&os.ModeSymlink != 0 {
		return 0, errSymlink
	}
	if !info.IsDir() {
		return info.Size(), nil
	}
	return directorySize(path)
}

var errSymlink = errors.New("symlink")
var errSkip = errors.New("skip")

const (
	tempMinAge            = 24 * time.Hour
	partialDownloadMinAge = 24 * time.Hour
)

func (h *Host) addDirectChildren(items []Item, category, parent string, age time.Duration, keep func(name string) bool) []Item {
	entries, err := os.ReadDir(parent)
	if err != nil {
		if !os.IsNotExist(err) {
			h.warn("%s: %v", parent, err)
		}
		return items
	}
	var cutoff time.Time
	if age > 0 {
		cutoff = h.now().Add(-age)
	}
	for _, e := range entries {
		name := e.Name()
		if !pathElementOK(name) || (keep != nil && !keep(name)) {
			continue
		}
		path := joinUnder(parent, name)
		info, err := os.Lstat(path)
		if err != nil {
			h.warn("%s: %v", path, err)
			continue
		}
		if !cutoff.IsZero() && info.ModTime().After(cutoff) {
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
		items = append(items, Item{
			Category:  category,
			Parent:    parent,
			Name:      name,
			Size:      size,
			CheckedAt: cutoff,
		})
	}
	return items
}

func walkFiles(root string, visit func(path string, info os.FileInfo)) error {
	return filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			if path != root && errors.Is(err, os.ErrPermission) {
				return nil
			}
			return err
		}
		if path == root {
			return nil
		}
		if d.Type()&os.ModeSymlink != 0 {
			if d.Type().IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		if d.IsDir() {
			return nil
		}
		if !d.Type().IsRegular() {
			return nil
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		visit(path, info)
		return nil
	})
}

func deviceID(path string) (uint64, bool) {
	info, err := os.Lstat(path)
	if err != nil {
		return 0, false
	}
	st, ok := info.Sys().(*syscall.Stat_t)
	if !ok {
		return 0, false
	}
	return uint64(st.Dev), true
}
