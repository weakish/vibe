# MenubarX

An independent macOS menu-bar browser. Each open page is its own status
item. Click the item and the page opens in a panel under the icon. This is
not the Setapp app, and it is not affiliated with that app's author.

Requires macOS 14 or later.

## Build

```sh
cd menubarx
swift test
./scripts/package-app.sh
open dist/MenubarX.app
```

On Linux, `swift test` builds and tests `MenubarXCore`. The app target
requires macOS.
`swift run` also works; the process still stays out of the Dock. Launch at
login needs the packaged `.app`.

State is stored in `~/Library/Application Support/MenubarX/state.json`
(mode `0600`). A second launch exits if one is already running.

## Use

The first status item opens a launcher: search, or pick a site. The icon
then becomes that site's favicon. Right-click an icon for the window size,
user agent, refresh interval, bookmarks, pin, detach, and quit.

Choosing a device size also selects the matching user agent (iPhone, iPad,
Android, Kindle, or desktop Safari). Resize the window to keep a custom
size. Pin keeps the panel up when you click outside it. Detach makes a
normal window and remembers where you left it. Option-X toggles the last
window from anywhere.

Shortcuts while a page window is key:

| Shortcut | Action |
| --- | --- |
| ⌘N | New tab |
| ⌘W, ⌘H | Hide the window |
| ⌘⇧W | Close the tab |
| ⌘⇧B | Show or hide the address bar |
| ⌘L | Focus the address bar |
| ⌘⇧P | Pin |
| ⌘⇧D | Detach |
| ⌘⇧H | Home |
| ⌘⇧O | Open in the default browser |
| ⌘R | Reload |
| ⌘⇧R | Reload without cache |
| ⌘+, ⌘-, ⌘0 | Zoom |
| ⌘` | Next tab |
| Escape | Hide the window |

The address bar hides after you leave the launcher. ⌘L brings it back.
Hidden pages keep running, so audio continues, until Settings enables
"Unload the page when the window closes".
The Mute menu item silences HTML audio and video elements while they play.

Bartender, Ice, and Hidden Bar park a hidden icon off every display.
Turn on "Open the window at the pointer when Bartender parks the icon"
and the window opens where you clicked. An icon that is still on a
display, including one a manager moved into its own bar, still opens
under that icon.

A secure page (https, or http on localhost) can ask to show notifications.
MenubarX asks once per site. An allowed page posts a system notification
with `new Notification` or `registration.showNotification`, including
while the window is hidden. Clicking the notification opens that page.
A remote push after the page is unloaded is not delivered.

## What this clone leaves out

iCloud sync, a full filter-list ad blocker, remote push after a page is
unloaded, a download manager beyond saving files, and localization. Ad
blocking is a short list of third-party ad hosts compiled into a WebKit
content rule list. Page CSS and JavaScript are per tab and run in that page.
Proxy settings accept HTTP and SOCKS5. The proxy password is stored in the
state file.
