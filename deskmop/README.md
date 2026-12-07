# DeskMop

Independent macOS menu-bar app that stages a desktop for a screenshot or recording, then puts it back. Not the Setapp app.

Turn the stage on and the recipe in the panel is applied. Turn it off, quit, or relaunch after a crash, and the previous desktop comes back.

- Desktop icons are covered, not deleted. A click on the empty desktop focuses the Finder.
- The background can stay, become a solid color, or use separate light and dark pictures.
- The menu bar can be covered with that background up to the top edge of the screen. While that cover is up, the Dock icon is shown so the stage can be turned off.
- Command-drag the menu-bar icon, then turn on “Pack items before the icon”. Items toward the middle of the screen pack away and the rest close up.
- Checked menu-bar items are covered with the staged background. When Accessibility can move them, they pack instead.
- The main display can switch to another mode for the login session. Off restores the mode from before the stage.
- Open windows can fill the visible frame, take a half or a quarter, center at a size, or hide. Placements made while the stage is on are undone when it turns off.

The recipe is saved. What the stage changed is written to `~/Library/Application Support/DeskMop/stage-journal.json` before the desktop is touched.

## Build

Logic tests run on any OS with Swift 6:

```sh
cd deskmop
swift test
```

The app builds on macOS 13 or later:

```sh
./scripts/bundle-app.sh
open DeskMop.app
```

Left-click the menu-bar icon for the panel. Right-click for On, Off, and Quit. Launch at login uses the bundled app.

## Permissions

Window placement asks for Accessibility. The app is not sandboxed, so it can change the display mode and other apps’ windows. Packing menu-bar items uses the system’s own status-item layout. Moving an individual item uses Accessibility and, when that does not stick, a cover.

## Limits

Resolution changes apply to the main display. A menu-bar cover can also sit on top of a full-screen app. Dynamic wallpapers are drawn from the desktop picture file, which may not match the frame currently on screen.
