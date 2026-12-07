# BX

An independent macOS sandbox launcher. A launcher starts an app you already
have — an editor, a terminal command, a coding agent — inside the sandbox
macOS provides (`sandbox-exec`). The app keeps its own settings. It can work
in the folders you choose. Credentials, SSH keys, mail, and other projects
are blocked. This is not the Setapp app, and it is not affiliated with that
app's author.

Requires macOS 14 or later. The app is macOS-only. `swift test` builds and
tests `BXCore` on other systems.

## Build

```sh
cd bx
swift test
```

On a Mac:

```sh
./scripts/bundle-app.sh
open dist/BX.app
```

`swift run` also opens the window. Settings → Install bx command symlinks
that binary to `/usr/local/bin/bx`, or to `~/bin/bx` when the first path is
not writable. An existing real file at that path is left alone.

State is `~/Library/Application Support/BX/state.json` (mode `0600`).
Rules are `~/.bxignore` for every launcher and
`~/.bx/launchers/<id>/bxignore` for one launcher. A project `.bxignore`
can only narrow what that project may do.

## Use

The window lists launchers on the left. **New Launcher…** (⌘N) asks for an
app or a command, the work folders, and a name. **Launch** starts the
selected launcher. The menu-bar item lists the same launchers.

A command opens in Terminal, iTerm2, or Ghostty. The terminal window is not
sandboxed. The command inside it is. Electron apps get `--no-sandbox`,
because Chromium's sandbox does not sit inside this one.

The **Files** tab is the home folder. Right-click a row to allow it, make it
read-only, or block it, for this launcher or for all of them. **Environment**
shows which variables are passed through. Names that look like tokens,
secrets, passwords, or API keys are held back. A known coding agent still
receives its own API key.

```sh
bx list
bx dry <alias>
bx dry <alias> --rules
bx dry <alias> --env
bx run <alias> [folder] [-- arguments]
bx create-launcher <bundle-id-or-command> [folder]
bx <alias> [folder]
```

If the app is already running outside a launcher, start it again only after
quitting that copy. Otherwise the new window joins the unsandboxed process.
Apps that already carry Apple's App Sandbox are refused. A directory that
contains `.bxprotect`, or a `.bxignore` of `/` or `.`, cannot be the project
folder.

## What this clone leaves out

Licensing, a Dock stack of launcher apps, localization, a parsed denial log,
and a warning when the frontmost app is unprotected. Denial recording is not
collected. Network "This Mac only" is a seatbelt rule for localhost, not a
firewall. `open` is blocked when "Open files and links in other apps" is
off; other ways of handing work to an outside app are not. The profile is a
snapshot of the folders that exist at launch.
