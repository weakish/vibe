package main

import (
	"bytes"
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func writeFile(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

func ageFile(t *testing.T, path string, when time.Time) {
	t.Helper()
	if err := os.Chtimes(path, when, when); err != nil {
		t.Fatal(err)
	}
}

func examplePlist(id, name string) string {
	return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>CFBundleIdentifier</key>
	<string>` + id + `</string>
	<key>CFBundleName</key>
	<string>` + name + `</string>
	<key>CFBundleExecutable</key>
	<string>` + name + `</string>
	<key>CFBundleURLTypes</key>
	<array>
		<dict>
			<key>CFBundleIdentifier</key>
			<string>com.example.Nested</string>
		</dict>
	</array>
</dict>
</plist>
`
}

func fixture(t *testing.T) *Host {
	t.Helper()
	home := t.TempDir()
	now := time.Now()
	old := now.Add(-48 * time.Hour)
	h := &Host{
		Home:     home,
		TempDir:  filepath.Join(home, "tmp"),
		Now:      now,
		AppRoots: []string{filepath.Join(home, "Applications")},
	}
	writeFile(t, filepath.Join(home, "Library/Caches/com.example.Foo/data.bin"), strings.Repeat("a", 1000))
	writeFile(t, filepath.Join(home, "Library/Caches/MyKeychain/secret"), strings.Repeat("k", 1000))
	writeFile(t, filepath.Join(home, "Library/Caches/pip/wheel"), strings.Repeat("p", 800))
	writeFile(t, filepath.Join(home, "Library/Logs/App/app.log"), "log")
	writeFile(t, filepath.Join(home, "Library/Logs/DiagnosticReports/crash.ips"), "crash")
	writeFile(t, filepath.Join(home, "Downloads/partial.crdownload"), "partial")
	writeFile(t, filepath.Join(home, "Downloads/active.crdownload"), "active")
	writeFile(t, filepath.Join(home, "Downloads/keep.mp4"), "video")
	ageFile(t, filepath.Join(home, "Downloads/partial.crdownload"), old)
	writeFile(t, filepath.Join(home, "Library/Application Support/Google/Chrome/Default/Cache/data"), "cache")
	writeFile(t, filepath.Join(home, "Library/Application Support/Google/Chrome/Default/Code Cache/js"), "code")
	writeFile(t, filepath.Join(home, "Library/Application Support/Google/Chrome/Default/Cookies"), "cookies")
	writeFile(t, filepath.Join(home, "Library/Application Support/Google/Chrome/Default/History"), "history")
	writeFile(t, filepath.Join(home, "Library/Containers/com.apple.mail/Data/Library/Mail Downloads/pic.jpg"), "mail")
	writeFile(t, filepath.Join(home, "Library/iTunes/iPhone Software Updates/iPhone.ipsw"), "ipsw")
	writeFile(t, filepath.Join(home, "Library/Developer/Xcode/DerivedData/Proj/x"), "derived")
	writeFile(t, filepath.Join(home, "Library/Developer/Xcode/Archives/Mine.xcarchive/x"), "archive")
	writeFile(t, filepath.Join(home, ".Trash/junk.txt"), "trash")
	writeFile(t, filepath.Join(home, "tmp/old.tmp"), "oldtemp")
	writeFile(t, filepath.Join(home, "tmp/new.tmp"), "newtemp")
	ageFile(t, filepath.Join(home, "tmp/old.tmp"), old)
	writeFile(t, filepath.Join(home, ".npm/_cacache/index"), "npm")
	writeFile(t, filepath.Join(home, "Documents/big.bin"), strings.Repeat("d", 5000))
	writeFile(t, filepath.Join(home, "Documents/small.txt"), "s")
	writeFile(t, filepath.Join(home, "Library/Caches/huge-in-library.bin"), strings.Repeat("L", 5000))
	if err := os.Symlink(filepath.Join(home, "Documents"), filepath.Join(home, "Library/Caches/link")); err != nil {
		t.Fatal(err)
	}
	outside := t.TempDir()
	writeFile(t, filepath.Join(outside, "secret"), "secret")
	if err := os.Symlink(filepath.Join(outside, "secret"), filepath.Join(home, "Library/Caches/com.example.Foo/escape")); err != nil {
		t.Fatal(err)
	}

	app := filepath.Join(home, "Applications/Example.app")
	writeFile(t, filepath.Join(app, "Contents/Info.plist"), examplePlist("com.example.Example", "Example"))
	writeFile(t, filepath.Join(app, "Contents/MacOS/Example"), "bin")
	writeFile(t, filepath.Join(home, "Applications/Sample.app/Contents/Info.plist"), examplePlist("com.example.Sample", "Example"))
	writeFile(t, filepath.Join(home, "Applications/Safari.app/Contents/Info.plist"), examplePlist("com.apple.Safari", "Safari"))
	writeFile(t, filepath.Join(home, "Library/Application Support/Example/settings"), "settings")
	writeFile(t, filepath.Join(home, "Library/Application Support/Unrelated/settings"), "keep")
	writeFile(t, filepath.Join(home, "Library/Containers/com.example.Example/Data/file"), "container")
	writeFile(t, filepath.Join(home, "Library/Group Containers/TEAM.com.example.Example/x"), "group")
	writeFile(t, filepath.Join(home, "Library/Group Containers/TEAM.com.other.App/x"), "other")
	writeFile(t, filepath.Join(home, "Library/Preferences/com.example.Example.plist"), "pref")
	writeFile(t, filepath.Join(home, "Library/Preferences/com.example.Gone.plist"), "gone")
	writeFile(t, filepath.Join(home, "Library/Preferences/com.apple.finder.plist"), "finder")
	writeFile(t, filepath.Join(home, "Library/Preferences/ByHost/com.example.Gone.AABBCCDDEEFF0011.plist"), "byhost")
	missing := `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
	<key>Label</key><string>com.example.gone</string>
	<key>ProgramArguments</key>
	<array><string>/Applications/Gone.app/Contents/MacOS/Gone</string></array>
</dict></plist>`
	writeFile(t, filepath.Join(home, "Library/LaunchAgents/com.example.missing.plist"), missing)
	working := `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
	<key>Program</key><string>` + filepath.Join(app, "Contents/MacOS/Example") + `</string>
</dict></plist>`
	writeFile(t, filepath.Join(home, "Library/LaunchAgents/com.example.Example.plist"), working)
	writeFile(t, filepath.Join(home, "Documents/Proj/node_modules/pkg/index.js"), strings.Repeat("n", 3000))
	writeFile(t, filepath.Join(home, "Documents/Apps/Big.app/Contents/huge"), strings.Repeat("b", 4000))
	return h
}

func categoryPaths(rep Report, id string) []string {
	for _, cat := range rep.Categories {
		if cat.ID == id {
			var out []string
			for _, it := range cat.Items {
				out = append(out, it.path())
			}
			return out
		}
	}
	return nil
}

func containsPath(paths []string, path string) bool {
	for _, p := range paths {
		if p == path {
			return true
		}
	}
	return false
}

func TestScanSortsJunkAndSkipsProtectedData(t *testing.T) {
	h := fixture(t)
	rep := h.scan(allCategoryIDs(), nil)
	home := h.Home
	caches := categoryPaths(rep, "caches")
	if !containsPath(caches, filepath.Join(home, "Library/Caches/com.example.Foo")) {
		t.Fatalf("caches = %v", caches)
	}
	if containsPath(caches, filepath.Join(home, "Library/Caches/MyKeychain")) {
		t.Fatal("keychain cache was included")
	}
	if containsPath(caches, filepath.Join(home, "Library/Caches/pip")) {
		t.Fatal("pip cache was filed under caches")
	}
	if containsPath(caches, filepath.Join(home, "Library/Caches/link")) {
		t.Fatal("symlink cache was included")
	}
	pkgs := categoryPaths(rep, "packages")
	if !containsPath(pkgs, filepath.Join(home, "Library/Caches/pip")) || !containsPath(pkgs, filepath.Join(home, ".npm/_cacache")) {
		t.Fatalf("packages = %v", pkgs)
	}
	logs := categoryPaths(rep, "logs")
	if !containsPath(logs, filepath.Join(home, "Library/Logs/App")) {
		t.Fatalf("logs = %v", logs)
	}
	if containsPath(logs, filepath.Join(home, "Library/Logs/DiagnosticReports")) {
		t.Fatal("diagnostics were filed under logs")
	}
	diags := categoryPaths(rep, "diagnostics")
	if !containsPath(diags, filepath.Join(home, "Library/Logs/DiagnosticReports/crash.ips")) {
		t.Fatalf("diagnostics = %v", diags)
	}
	downloads := categoryPaths(rep, "downloads")
	if !containsPath(downloads, filepath.Join(home, "Downloads/partial.crdownload")) {
		t.Fatalf("downloads = %v", downloads)
	}
	if containsPath(downloads, filepath.Join(home, "Downloads/active.crdownload")) || containsPath(downloads, filepath.Join(home, "Downloads/keep.mp4")) {
		t.Fatalf("downloads included a live file: %v", downloads)
	}
	browsers := categoryPaths(rep, "browsers")
	if !containsPath(browsers, filepath.Join(home, "Library/Application Support/Google/Chrome/Default/Cache")) {
		t.Fatalf("browsers = %v", browsers)
	}
	if !containsPath(browsers, filepath.Join(home, "Library/Application Support/Google/Chrome/Default/Code Cache")) {
		t.Fatalf("browsers = %v", browsers)
	}
	for _, p := range browsers {
		if strings.Contains(p, "Cookies") || strings.Contains(p, "History") || strings.HasSuffix(p, "/Default") {
			t.Fatalf("browser plan included %s", p)
		}
	}
	temp := categoryPaths(rep, "temp")
	if !containsPath(temp, filepath.Join(home, "tmp/old.tmp")) || containsPath(temp, filepath.Join(home, "tmp/new.tmp")) {
		t.Fatalf("temp = %v", temp)
	}
	xcode := categoryPaths(rep, "xcode")
	if !containsPath(xcode, filepath.Join(home, "Library/Developer/Xcode/DerivedData/Proj")) {
		t.Fatalf("xcode = %v", xcode)
	}
	if containsPath(xcode, filepath.Join(home, "Library/Developer/Xcode/Archives/Mine.xcarchive")) {
		t.Fatal("archives were included")
	}
	prefs := categoryPaths(rep, "broken-prefs")
	if !containsPath(prefs, filepath.Join(home, "Library/Preferences/com.example.Gone.plist")) {
		t.Fatalf("broken prefs = %v", prefs)
	}
	if containsPath(prefs, filepath.Join(home, "Library/Preferences/com.example.Example.plist")) || containsPath(prefs, filepath.Join(home, "Library/Preferences/com.apple.finder.plist")) {
		t.Fatalf("broken prefs included a live or Apple preference: %v", prefs)
	}
	agents := categoryPaths(rep, "broken-agents")
	if !containsPath(agents, filepath.Join(home, "Library/LaunchAgents/com.example.missing.plist")) {
		t.Fatalf("agents = %v", agents)
	}
	if containsPath(agents, filepath.Join(home, "Library/LaunchAgents/com.example.Example.plist")) {
		t.Fatal("working launch agent was marked broken")
	}
	if rep.CleanBytes == 0 || rep.TotalBytes < rep.CleanBytes {
		t.Fatalf("bytes total=%d clean=%d", rep.TotalBytes, rep.CleanBytes)
	}
}

func TestApplyDefaultCleanLeavesReviewData(t *testing.T) {
	h := fixture(t)
	home := h.Home
	outside := readLink(t, filepath.Join(home, "Library/Caches/com.example.Foo/escape"))
	will := map[string]bool{}
	for _, id := range defaultCleanIDs() {
		will[id] = true
	}
	rep := h.scan(defaultCleanIDs(), will)
	var items []Item
	for _, cat := range rep.Categories {
		items = append(items, cat.Items...)
	}
	if _, err := h.applyItems(items, nil); err != nil {
		t.Fatal(err)
	}
	gone := []string{
		filepath.Join(home, "Library/Caches/com.example.Foo"),
		filepath.Join(home, "Library/Logs/App"),
		filepath.Join(home, "Library/Logs/DiagnosticReports/crash.ips"),
		filepath.Join(home, "Downloads/partial.crdownload"),
		filepath.Join(home, "Library/Application Support/Google/Chrome/Default/Cache"),
		filepath.Join(home, "Library/Caches/pip"),
		filepath.Join(home, ".npm/_cacache"),
		filepath.Join(home, "tmp/old.tmp"),
		filepath.Join(home, "Library/Containers/com.apple.mail/Data/Library/Mail Downloads/pic.jpg"),
		filepath.Join(home, "Library/iTunes/iPhone Software Updates/iPhone.ipsw"),
	}
	for _, path := range gone {
		if _, err := os.Lstat(path); !os.IsNotExist(err) {
			t.Fatalf("%s still exists (%v)", path, err)
		}
	}
	kept := []string{
		filepath.Join(home, "Library/Caches/MyKeychain/secret"),
		filepath.Join(home, "Library/Application Support/Google/Chrome/Default/Cookies"),
		filepath.Join(home, "Library/Application Support/Google/Chrome/Default/History"),
		filepath.Join(home, "Downloads/keep.mp4"),
		filepath.Join(home, "Downloads/active.crdownload"),
		filepath.Join(home, "Documents/big.bin"),
		filepath.Join(home, ".Trash/junk.txt"),
		filepath.Join(home, "Library/Developer/Xcode/DerivedData/Proj/x"),
		filepath.Join(home, "Library/Developer/Xcode/Archives/Mine.xcarchive/x"),
		filepath.Join(home, "Library/Preferences/com.example.Gone.plist"),
		filepath.Join(home, "tmp/new.tmp"),
		outside,
	}
	for _, path := range kept {
		if _, err := os.Lstat(path); err != nil {
			t.Fatalf("removed %s: %v", path, err)
		}
	}
	trashed := filepath.Join(home, ".Trash/com.example.Foo")
	if _, err := os.Lstat(trashed); err != nil {
		t.Fatalf("cache was not moved to trash: %v", err)
	}
}

func TestCleanRefusesLinkedDirectories(t *testing.T) {
	h := &Host{Home: t.TempDir()}
	caches := h.rel("Library/Caches")
	other := t.TempDir()
	writeFile(t, filepath.Join(other, "entry"), "keep")
	if err := os.MkdirAll(filepath.Dir(caches), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(other, caches); err != nil {
		t.Fatal(err)
	}
	rep := h.scan([]string{"caches"}, nil)
	if len(rep.Categories) != 0 || len(rep.Warnings) == 0 {
		t.Fatalf("linked cache directory was not reported as skipped: %+v", rep)
	}
	item := Item{Category: "caches", Parent: caches, Name: "entry"}
	if err := h.removeItem(item); err == nil {
		t.Fatal("removed an item through a linked cache directory")
	}
	if err := os.Remove(caches); err != nil {
		t.Fatal(err)
	}
	writeFile(t, item.path(), "cache")
	if err := os.Symlink(other, h.trashDir()); err != nil {
		t.Fatal(err)
	}
	if err := h.removeItem(item); err == nil {
		t.Fatal("allowed a linked Trash directory")
	}
	if _, err := os.Stat(item.path()); err != nil {
		t.Fatal(err)
	}
}

func readLink(t *testing.T, path string) string {
	t.Helper()
	target, err := os.Readlink(path)
	if err != nil {
		t.Fatal(err)
	}
	return target
}

func TestEmptyTrashAndXcodeAreOptIn(t *testing.T) {
	h := fixture(t)
	home := h.Home
	rep := h.scan([]string{"trash", "xcode"}, map[string]bool{"trash": true, "xcode": true})
	var items []Item
	for _, cat := range rep.Categories {
		items = append(items, cat.Items...)
	}
	if _, err := h.applyItems(items, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Lstat(filepath.Join(home, ".Trash/junk.txt")); !os.IsNotExist(err) {
		t.Fatal("trash item was not deleted")
	}
	if _, err := os.Lstat(filepath.Join(home, "Library/Developer/Xcode/DerivedData/Proj")); !os.IsNotExist(err) {
		t.Fatal("derived data was not moved")
	}
	if _, err := os.Lstat(filepath.Join(home, "Library/Developer/Xcode/Archives/Mine.xcarchive/x")); err != nil {
		t.Fatal(err)
	}
}

func TestUninstallMovesBundleAndBundleIDLeftovers(t *testing.T) {
	h := fixture(t)
	home := h.Home
	if _, err := h.planUninstall("Safari"); err == nil {
		t.Fatal("uninstalled a system app")
	}
	if _, err := h.planUninstall("Example"); err == nil {
		t.Fatal("expected two apps named Example")
	}
	items, err := h.planUninstall("com.example.Example")
	if err != nil {
		t.Fatal(err)
	}
	var sawApp, sawSupport, sawGroup, sawUnrelated bool
	for _, it := range items {
		switch it.path() {
		case filepath.Join(home, "Applications/Example.app"):
			sawApp = true
		case filepath.Join(home, "Library/Application Support/Example"):
			sawSupport = true
		case filepath.Join(home, "Library/Group Containers/TEAM.com.example.Example"):
			sawGroup = true
		case filepath.Join(home, "Library/Application Support/Unrelated"):
			sawUnrelated = true
		case filepath.Join(home, "Library/Group Containers/TEAM.com.other.App"):
			t.Fatal("unrelated group container was planned")
		}
	}
	if !sawApp || !sawSupport || !sawGroup || sawUnrelated {
		t.Fatalf("plan app=%v support=%v group=%v unrelated=%v items=%v", sawApp, sawSupport, sawGroup, sawUnrelated, items)
	}
	if _, err := h.applyItems(items, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Lstat(filepath.Join(home, "Applications/Example.app")); !os.IsNotExist(err) {
		t.Fatal("app still installed")
	}
	if _, err := os.Lstat(filepath.Join(home, "Library/Application Support/Unrelated/settings")); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Lstat(filepath.Join(home, "Applications/Sample.app")); err != nil {
		t.Fatal(err)
	}
}

func TestItemAllowedRefusesRebuiltPaths(t *testing.T) {
	h := fixture(t)
	bad := []Item{
		{Category: "browsers", Parent: filepath.Join(h.Home, "Documents"), Name: "Cache"},
		{Category: "caches", Parent: h.Home, Name: "Documents"},
		{Category: "caches", Parent: filepath.Join(h.Home, "Library/Caches"), Name: "../Documents"},
		{Category: "uninstall", Kind: "app", BundleID: "com.apple.Safari", Parent: "/Applications", Name: "Safari.app"},
		{Category: "uninstall", Kind: "leftover", BundleID: "com.example.Example", Parent: filepath.Join(h.Home, "Documents"), Name: "Example", MatchName: "Example"},
		{Category: "trash", Parent: h.Home, Name: "Documents"},
		{Category: "temp", Parent: "/tmp", RelPath: "x"},
	}
	for _, it := range bad {
		if itemAllowed(h, it) {
			t.Fatalf("allowed %#v", it)
		}
	}
	good := Item{Category: "caches", Parent: filepath.Join(h.Home, "Library/Caches"), Name: "com.example.Foo"}
	if !itemAllowed(h, good) {
		t.Fatal("cache child was refused")
	}
}

func TestPlistUsesTopLevelBundleID(t *testing.T) {
	h := fixture(t)
	vals, err := readPlistFile(filepath.Join(h.Home, "Applications/Example.app/Contents/Info.plist"), nil)
	if err != nil {
		t.Fatal(err)
	}
	if vals["CFBundleIdentifier"].String != "com.example.Example" {
		t.Fatalf("bundle id %q", vals["CFBundleIdentifier"].String)
	}
	missing, note, err := h.agentProgramMissing(filepath.Join(h.Home, "Library/LaunchAgents/com.example.missing.plist"))
	if err != nil || !missing || !strings.Contains(note, "Gone") {
		t.Fatalf("missing=%v note=%q err=%v", missing, note, err)
	}
}

func TestUninstallFindsAppInApplicationsSubfolder(t *testing.T) {
	home := t.TempDir()
	root := filepath.Join(home, "Applications")
	h := &Host{Home: home, AppRoots: []string{root}}
	app := filepath.Join(root, "Vendor", "Example.app")
	writeFile(t, filepath.Join(app, "Contents", "Info.plist"), examplePlist("com.example.Example", "Example"))
	items, err := h.planUninstall("com.example.Example")
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 1 || items[0].Path != app {
		t.Fatalf("unexpected uninstall plan: %+v", items)
	}
	if _, err := h.applyItems(items, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(h.trashDir(), "Example.app")); err != nil {
		t.Fatal(err)
	}
}

func TestLargeFilesSkipLibraryAndCollapseBundles(t *testing.T) {
	h := fixture(t)
	alias := filepath.Join(t.TempDir(), "home")
	if err := os.Symlink(h.Home, alias); err != nil {
		t.Fatal(err)
	}
	h.Home = alias
	rep, err := h.scanLarge([]string{alias, filepath.Join(alias, "Documents")}, 2000, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	var sawDoc, sawNode, sawApp, sawLibrary bool
	seen := map[string]bool{}
	for _, f := range rep.Files {
		if seen[f.Path] {
			t.Fatalf("listed %s twice", f.Path)
		}
		seen[f.Path] = true
		if strings.Contains(f.Path, "big.bin") {
			sawDoc = true
		}
		if strings.HasSuffix(f.Path, "node_modules") {
			sawNode = true
		}
		if strings.Contains(f.Path, "node_modules/pkg") {
			t.Fatal("walked inside node_modules")
		}
		if strings.HasSuffix(f.Path, "Big.app") {
			sawApp = true
		}
		if strings.Contains(f.Path, "huge-in-library") || strings.Contains(f.Path, "/Library/") {
			sawLibrary = true
		}
	}
	if !sawDoc || !sawNode || !sawApp || sawLibrary {
		t.Fatalf("doc=%v node=%v app=%v library=%v files=%v", sawDoc, sawNode, sawApp, sawLibrary, rep.Files)
	}
	if _, err := h.scanLarge([]string{"/"}, 1, 0, 1); err == nil {
		t.Fatal("scanned /")
	}
	link := filepath.Join(h.Home, "link-root")
	if err := os.Symlink("/", link); err != nil {
		t.Fatal(err)
	}
	if _, err := h.scanLarge([]string{link}, 1, 0, 1); err == nil {
		t.Fatal("followed a symlink to /")
	}
}

func TestByteAndAgeParsing(t *testing.T) {
	n, err := parseByteSize("1.5MB")
	if err != nil || n != 1_500_000 {
		t.Fatalf("n=%d err=%v", n, err)
	}
	if formatByteSize(1_500_000) != "1.5 MB" {
		t.Fatal(formatByteSize(1_500_000))
	}
	if formatByteSize(1000) != "1 KB" {
		t.Fatal(formatByteSize(1000))
	}
	d, err := parseAge("2d")
	if err != nil || d != 48*time.Hour {
		t.Fatalf("d=%s err=%v", d, err)
	}
	if _, err := parseByteSize("-1"); err == nil {
		t.Fatal("accepted a negative size")
	}
	if n, err := parseByteSize("9223372036854775807B"); err != nil || n != math.MaxInt64 {
		t.Fatalf("maximum byte size: %d, %v", n, err)
	}
	if _, err := parseByteSize("9223372036854775808"); err == nil {
		t.Fatal("accepted a size above int64")
	}
	if _, err := parseAge("NaNd"); err == nil {
		t.Fatal("accepted NaN age")
	}
	if _, err := parseAge("Infd"); err == nil {
		t.Fatal("accepted Inf age")
	}
	if _, err := parseAge("106751.99116730064d"); err == nil {
		t.Fatal("accepted an age at the overflow boundary")
	}
}

func TestCLIScanIsDryRunAndApplyIsOptIn(t *testing.T) {
	h := fixture(t)
	cache := filepath.Join(h.Home, "Library/Caches/com.example.Foo/data.bin")
	var out, errb bytes.Buffer
	if code := run([]string{"--home", h.Home, "--json", "scan", "caches"}, &out, &errb); code != 0 {
		t.Fatalf("scan code %d %s", code, errb.String())
	}
	var rep Report
	if err := json.Unmarshal(out.Bytes(), &rep); err != nil {
		t.Fatal(err)
	}
	if !rep.DryRun || len(rep.Categories) != 1 || rep.Categories[0].ID != "caches" {
		t.Fatalf("report %+v", rep)
	}
	if _, err := os.Lstat(cache); err != nil {
		t.Fatal(err)
	}
	if runtime.GOOS != "darwin" {
		out.Reset()
		errb.Reset()
		if code := run([]string{"--home", h.Home, "--apply", "--allow-root", "clean", "caches"}, &out, &errb); code != 1 {
			t.Fatalf("code %d out %s err %s", code, out.String(), errb.String())
		}
		if !strings.Contains(errb.String(), "--allow-foreign-os") {
			t.Fatal(errb.String())
		}
		if _, err := os.Lstat(cache); err != nil {
			t.Fatal(err)
		}
	}
	out.Reset()
	errb.Reset()
	if code := run([]string{"--home", h.Home, "--apply", "--allow-root", "--allow-foreign-os", "clean", "caches"}, &out, &errb); code != 0 {
		t.Fatalf("code %d %s %s", code, out.String(), errb.String())
	}
	if _, err := os.Lstat(cache); !os.IsNotExist(err) {
		t.Fatalf("cache still present: %v", err)
	}
	if _, err := os.Lstat(filepath.Join(h.Home, "Documents/big.bin")); err != nil {
		t.Fatal(err)
	}
}

func TestCLIUsageAndReadOnlyCommands(t *testing.T) {
	if code := run(nil, ioDiscard(), ioDiscard()); code != 2 {
		t.Fatal(code)
	}
	var out, errb bytes.Buffer
	if code := run([]string{"help"}, &out, &errb); code != 0 || !strings.Contains(out.String(), "cleanmac clean") {
		t.Fatalf("help code %d %s", code, out.String())
	}
	out.Reset()
	if code := run([]string{"version"}, &out, &errb); code != 0 || !strings.Contains(out.String(), version) {
		t.Fatal(out.String())
	}
	out.Reset()
	if code := run([]string{"scan", "--apply"}, &out, &errb); code != 2 {
		t.Fatalf("code %d %s", code, errb.String())
	}
	h := fixture(t)
	out.Reset()
	errb.Reset()
	if code := run([]string{"--home", h.Home, "large", "--min", "2KB", "--limit", "10", h.Home}, &out, &errb); code != 0 {
		t.Fatalf("large %d %s", code, errb.String())
	}
	if !strings.Contains(out.String(), "big.bin") || !strings.Contains(out.String(), "Nothing was removed") {
		t.Fatal(out.String())
	}
	out.Reset()
	if code := run([]string{"--home", h.Home, "maintenance"}, &out, &errb); code != 0 || !strings.Contains(out.String(), "lsregister") {
		t.Fatalf("maintenance %d %s", code, out.String())
	}
	out.Reset()
	errb.Reset()
	if code := run([]string{"--home", h.Home, "uninstall", "com.example.Sample"}, &out, &errb); code != 0 {
		t.Fatalf("uninstall %d %s %s", code, out.String(), errb.String())
	}
	if !strings.Contains(out.String(), "Sample.app") || !strings.Contains(out.String(), "Dry run") {
		t.Fatal(out.String())
	}
	if _, err := os.Lstat(filepath.Join(h.Home, "Applications/Sample.app")); err != nil {
		t.Fatal(err)
	}
	if rootBlocked(0, false) != true || rootBlocked(0, true) || foreignOSBlocked("linux", false, true) != true {
		t.Fatal("guard helpers")
	}
}

func ioDiscard() *bytes.Buffer { return &bytes.Buffer{} }

func TestBrowserPairRejectsProfileRoot(t *testing.T) {
	home := "/Users/ada"
	root := filepath.Join(home, "Library/Application Support/Google/Chrome")
	if !browserPairAllowed(home, filepath.Join(root, "Default"), "Cache") {
		t.Fatal("Default/Cache refused")
	}
	if browserPairAllowed(home, root, "Default") || browserPairAllowed(home, filepath.Join(root, "Default"), "Cookies") {
		t.Fatal("profile or cookies accepted")
	}
	if !browserPairAllowed(home, filepath.Join(root, "Profile 2", "Service Worker"), "CacheStorage") {
		t.Fatal("service worker cache refused")
	}
	if browserPairAllowed(home, filepath.Join(root, "Profile evil", "Service Worker"), "CacheStorage") {
		t.Fatal("odd profile accepted")
	}
}

func TestCommandTableRejectsUnknownID(t *testing.T) {
	if _, err := commandArgv("rm-rf"); err == nil {
		t.Fatal("unknown command was accepted")
	}
	argv, err := commandArgv("dns-flush")
	if err != nil || len(argv) != 2 || argv[0] != "dscacheutil" {
		t.Fatalf("%v %v", argv, err)
	}
}
