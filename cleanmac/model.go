package main

import (
	"context"
	"time"
)

// Item is one planned removal. Parent and Name (or RelPath) are checked
// again against the category rules before anything is moved.
type Item struct {
	Category  string    `json:"category"`
	Parent    string    `json:"-"`
	Name      string    `json:"-"`
	RelPath   string    `json:"-"`
	Path      string    `json:"path"`
	Size      int64     `json:"bytes"`
	Note      string    `json:"note,omitempty"`
	CheckedAt time.Time `json:"-"`
	BundleID  string    `json:"bundle_id,omitempty"`
	Kind      string    `json:"kind,omitempty"`
	MatchName string    `json:"-"`
	AppPath   string    `json:"-"`
}

func (it Item) path() string {
	if it.RelPath != "" {
		return joinUnder(it.Parent, it.RelPath)
	}
	return joinUnder(it.Parent, it.Name)
}

func (it Item) action() string {
	if it.Category == "trash" {
		return "delete"
	}
	return "trash"
}

// CategoryResult is the scan output for one category.
type CategoryResult struct {
	ID             string   `json:"id"`
	Name           string   `json:"name"`
	Help           string   `json:"help,omitempty"`
	InDefaultClean bool     `json:"in_default_clean"`
	WillRemove     bool     `json:"will_remove"`
	Bytes          int64    `json:"bytes"`
	Items          []Item   `json:"items"`
	Detail         string   `json:"detail,omitempty"`
	Commands       []string `json:"commands,omitempty"`
}

// Report is a scan or clean plan.
type Report struct {
	DryRun     bool             `json:"dry_run"`
	TotalBytes int64            `json:"total_bytes"`
	CleanBytes int64            `json:"default_clean_bytes"`
	Volume     *Volume          `json:"volume,omitempty"`
	Scanned    []string         `json:"scanned"`
	Categories []CategoryResult `json:"categories"`
	Warnings   []string         `json:"warnings,omitempty"`
}

// Volume is free space on the home volume.
type Volume struct {
	Path       string `json:"path"`
	TotalBytes int64  `json:"total_bytes"`
	FreeBytes  int64  `json:"free_bytes"`
}

// Runner runs a fixed external command. Scan code never passes argv from disk.
type Runner interface {
	LookPath(name string) (string, error)
	Run(ctx context.Context, name string, args ...string) (string, error)
}

// Host is the machine a scan reads. Tests set Home, TempDir, Now, and AppRoots.
type Host struct {
	Home     string
	TempDir  string
	Now      time.Time
	Runner   Runner
	AppRoots []string

	Warnings []string

	ids    map[string]bool
	idsErr error
	idsSet bool
}

func (h *Host) now() time.Time {
	if h.Now.IsZero() {
		return time.Now()
	}
	return h.Now
}

func (h *Host) trashDir() string {
	return joinUnder(h.Home, ".Trash")
}

func (h *Host) warn(format string, args ...any) {
	h.Warnings = append(h.Warnings, sprintf(format, args...))
}

func (h *Host) rel(rel string) string {
	return joinRel(h.Home, rel)
}
