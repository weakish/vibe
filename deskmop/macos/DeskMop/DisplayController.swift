import AppKit
import CoreGraphics
import DeskMopCore

@MainActor
enum DisplayController {
    static func currentMode(of screen: NSScreen) -> DisplayMode? {
        guard let id = ScreenMatch.displayID(of: screen),
              let mode = CGDisplayCopyDisplayMode(id) else {
            return nil
        }
        return spec(mode)
    }

    static func saved(for screen: NSScreen) -> SavedDisplay? {
        guard let mode = currentMode(of: screen),
              let identity = ScreenMatch.identity(of: screen) else {
            return nil
        }
        return SavedDisplay(
            vendor: identity.vendor,
            model: identity.model,
            serial: identity.serial,
            frame: ScreenMatch.desk(screen.frame),
            mode: mode,
            displayUUID: ScreenMatch.uuid(of: screen)
        )
    }

    static func tiles(thumbnailMaxWidth: Double, thumbnailMaxHeight: Double) -> [CatalogTile] {
        guard let screen = ScreenMatch.primary, let id = ScreenMatch.displayID(of: screen) else {
            return []
        }
        return DisplayCatalog.tiles(
            modes: available(id).map(spec),
            current: currentMode(of: screen),
            thumbnailMaxWidth: thumbnailMaxWidth,
            thumbnailMaxHeight: thumbnailMaxHeight
        )
    }

    static func apply(_ mode: DisplayMode, to screen: NSScreen) throws {
        guard let id = ScreenMatch.displayID(of: screen) else {
            throw StageError.noDisplay
        }
        let modes = available(id)
        guard let match = modes.first(where: { spec($0).matches(mode) })
            ?? modes.first(where: { spec($0).samePointScale(as: mode) }) else {
            throw StageError.modeUnavailable(mode)
        }
        if let current = CGDisplayCopyDisplayMode(id), spec(current).matches(spec(match)) {
            return
        }
        // forSession reverts at logout if the process dies before restoring.
        var config: CGDisplayConfigRef?
        let began = CGBeginDisplayConfiguration(&config)
        guard began == .success, let config else {
            throw StageError.display(began)
        }
        let configured = CGConfigureDisplayWithDisplayMode(config, id, match, nil)
        guard configured == .success else {
            CGCancelDisplayConfiguration(config)
            throw StageError.display(configured)
        }
        let completed = CGCompleteDisplayConfiguration(config, .forSession)
        guard completed == .success else {
            throw StageError.display(completed)
        }
    }

    static func restore(_ saved: SavedDisplay) throws {
        guard let screen = screen(for: saved) else {
            throw StageError.noDisplay
        }
        guard let id = ScreenMatch.displayID(of: screen) else {
            throw StageError.noDisplay
        }
        guard let match = DisplayCatalog.bestMatch(in: available(id).map(spec), for: saved.mode) else {
            throw StageError.modeUnavailable(saved.mode)
        }
        try apply(match, to: screen)
    }

    static func screen(for saved: SavedDisplay) -> NSScreen? {
        ScreenMatch.screen(
            vendor: saved.vendor,
            model: saved.model,
            serial: saved.serial,
            frame: saved.frame,
            displayUUID: saved.displayUUID
        )
    }

    private static func available(_ id: CGDirectDisplayID) -> [CGDisplayMode] {
        let options = [kCGDisplayShowDuplicateLowResolutionModes: true] as CFDictionary
        let modes = CGDisplayCopyAllDisplayModes(id, options) as? [CGDisplayMode] ?? []
        return modes.filter { $0.isUsableForDesktopGUI() }
    }

    private static func spec(_ mode: CGDisplayMode) -> DisplayMode {
        DisplayMode(
            width: mode.width,
            height: mode.height,
            pixelWidth: mode.pixelWidth,
            pixelHeight: mode.pixelHeight,
            refreshRate: mode.refreshRate
        )
    }
}
