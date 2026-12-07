# AnyTrans

An independent macOS app for moving files between a Mac library and an iPhone
or iPad backup. Connect a folder of device files, or open a Finder backup, then
copy by category, keep incremental backups, and make ringtones. This is not
the Setapp app, and it is not affiliated with that app's author.

Requires macOS 14 or later. The window is a Mac app. File transfer, backup,
and Finder-backup reading live in `AnyTransCore`, which builds and tests on
Linux.

## Build

```sh
cd anytrans
swift test
./scripts/package-app.sh
open dist/AnyTrans.app
```

On Linux, `swift test` builds and tests `AnyTransCore`. The app target
requires macOS. State is stored in
`~/Library/Application Support/AnyTrans/state.json` (mode `0600`). Backups
default to `Backups` next to that file.

## Use

Add a folder that holds photos, music, contacts, and the other categories, or
add a Finder backup (`Info.plist` and `Manifest.db`). Scan Devices also looks
through mounted volumes and `~/Library/Application Support/MobileSync/Backup`.

Transfer copies the selected categories into another library, sorted into
Photos, Videos, Music, Contacts, Messages, Books, Files, Ringtones, and
VoiceMemos. Identical files are skipped. A different file with the same name
is renamed, skipped, or replaced.

Back Up stores file contents by SHA-256, so a later backup only writes bytes
that changed. Restore copies a snapshot back into a folder. A schedule runs
hourly, daily, or weekly while the app is open.

A Finder backup can be extracted by category. Text messages come out of
`sms.db` as `Messages/messages.csv`. The old Address Book database comes out
as `Contacts/addressbook.vcf`. Installed app names are written to
`Apps/applications.json`. Encrypted backups are refused.

Tools converts HEIC, HEIF, and JXL photos with `sips` (or ImageMagick's
`magick` when `sips` is absent). Make Ringtone trims audio to at most 30
seconds and writes an `.m4r` with AVFoundation.

## What this clone leaves out

Live USB pairing, iCloud sign-in, App Store installs, WhatsApp and Viber
decryption, screen mirroring, and YouTube or Vimeo downloads. Encrypted
Finder backups are detected and not decoded. Scheduled backups run only while
the app is open. Android transfer is a different app.
