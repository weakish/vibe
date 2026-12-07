package main

import (
	"os"
	"path/filepath"
	"strings"
)

func (h *Host) collectBrokenAgents() []Item {
	parent := h.rel("Library/LaunchAgents")
	entries, err := os.ReadDir(parent)
	if err != nil {
		if !os.IsNotExist(err) {
			h.warn("%s: %v", parent, err)
		}
		return nil
	}
	var items []Item
	for _, e := range entries {
		name := e.Name()
		if !strings.HasSuffix(name, ".plist") || !pathElementOK(name) {
			continue
		}
		path := joinUnder(parent, name)
		missing, note, err := h.agentProgramMissing(path)
		if err != nil {
			h.warn("%s: %v", path, err)
			continue
		}
		if !missing {
			continue
		}
		info, err := os.Lstat(path)
		if err != nil || !info.Mode().IsRegular() {
			continue
		}
		items = append(items, Item{
			Category: "broken-agents",
			Parent:   parent,
			Name:     name,
			Size:     info.Size(),
			Note:     note,
		})
	}
	return items
}

func (h *Host) agentProgramMissing(path string) (bool, string, error) {
	vals, err := readPlistFile(path, h.Runner)
	if err != nil {
		return false, "", err
	}
	prog := vals["Program"].String
	if prog == "" && vals["ProgramArguments"].IsArr && len(vals["ProgramArguments"].Array) > 0 {
		prog = vals["ProgramArguments"].Array[0]
	}
	if prog == "" || !filepath.IsAbs(prog) {
		return false, "", nil
	}
	if filepath.Base(prog) == "env" {
		return false, "", nil
	}
	if _, err := os.Lstat(prog); err != nil {
		if os.IsNotExist(err) {
			return true, "missing " + prog, nil
		}
		return false, "", err
	}
	return false, "", nil
}

func (h *Host) listLaunchAgents() []launchAgent {
	parent := h.rel("Library/LaunchAgents")
	entries, err := os.ReadDir(parent)
	if err != nil {
		if !os.IsNotExist(err) {
			h.warn("%s: %v", parent, err)
		}
		return nil
	}
	var out []launchAgent
	for _, e := range entries {
		name := e.Name()
		if !strings.HasSuffix(name, ".plist") || !pathElementOK(name) {
			continue
		}
		path := joinUnder(parent, name)
		agent := launchAgent{Path: path}
		missing, note, err := h.agentProgramMissing(path)
		if err != nil {
			agent.Note = err.Error()
		} else if missing {
			agent.Broken = true
			agent.Note = note
		} else if note != "" {
			agent.Note = note
		} else {
			vals, err := readPlistFile(path, h.Runner)
			if err == nil {
				prog := vals["Program"].String
				if prog == "" && len(vals["ProgramArguments"].Array) > 0 {
					prog = vals["ProgramArguments"].Array[0]
				}
				agent.Program = prog
			}
		}
		if agent.Broken {
			agent.Program = strings.TrimPrefix(agent.Note, "missing ")
		}
		out = append(out, agent)
	}
	return out
}

type launchAgent struct {
	Path    string `json:"path"`
	Program string `json:"program,omitempty"`
	Broken  bool   `json:"broken"`
	Note    string `json:"note,omitempty"`
}
