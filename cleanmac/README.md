# cleanmac

Command-line cleaner for macOS. It covers the same jobs as CleanMyMac: system junk, large files, app uninstall, login items, extensions, maintenance, and update checks. It is not affiliated with MacPaw.

Removal is a dry run unless you pass `--apply`. Files are moved to `~/.Trash`, except emptying the Trash, which deletes them. Review categories are scanned and left in place until you name them.

## Build

```sh
cd cleanmac
go test ./...
go build -o cleanmac .
```

On Apple Silicon from another OS:

```sh
GOOS=darwin GOARCH=arm64 go build -o cleanmac .
```

## Commands

```sh
cleanmac scan
cleanmac clean --apply
cleanmac clean --apply trash xcode
cleanmac large --min 100MB --older 30d
cleanmac apps
cleanmac uninstall --apply "Example"
cleanmac login-items
cleanmac extensions
cleanmac maintenance launch-services --apply
cleanmac updates
```

`scan` reports every category. `clean` with no names removes only the default set: user caches, logs, diagnostic reports, user temp files older than 24 hours, partial downloads older than 24 hours, Mail downloads, iOS software updates, browser caches, and package-manager caches.

These stay out of that set until you name them:

| Category | What it removes |
| --- | --- |
| `trash` | What is already in the Trash. This is permanent. |
| `xcode` | DerivedData, Simulator caches, and unavailable simulators. Archives and DeviceSupport stay. |
| `homebrew` | `brew cleanup` |
| `broken-agents` | User LaunchAgents whose program is missing |
| `broken-prefs` | Preference files whose bundle id has no installed app |

`large` only reports files. It does not remove them.

`uninstall` matches one app by name, bundle id, or path, then moves the bundle and bundle-id leftovers (containers, group containers, preferences, support folders named for that app) to the Trash. System apps and `com.apple.*` bundles are refused.

## Safety

Before a path is removed, cleanmac rebuilds it from the category rules and refuses anything else. It skips symlinks in junk categories, skips cache names that look like keychains or passwords, and does not follow a scan root that resolves to `/` or `/System`. `--apply` is refused as root and on non-macOS unless you pass `--allow-root` or `--allow-foreign-os`.

Browser cleanup removes cache directories such as `Cache`, `Code Cache`, and `cache2`. It does not remove `Cookies`, `History`, or the profile folder.

Sizes use decimal units: `1 MB` is 1000 KB.
