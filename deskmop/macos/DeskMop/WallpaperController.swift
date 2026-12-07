import AppKit
import DeskMopCore

@MainActor
enum WallpaperController {
    static func capture(_ screen: NSScreen) -> SavedWallpaper? {
        guard let url = NSWorkspace.shared.desktopImageURL(for: screen),
              let identity = ScreenMatch.identity(of: screen) else {
            return nil
        }
        let options = NSWorkspace.shared.desktopImageOptions(for: screen)
        return SavedWallpaper(
            vendor: identity.vendor,
            model: identity.model,
            serial: identity.serial,
            frame: ScreenMatch.desk(screen.frame),
            path: url.path,
            scalingRaw: integer(options?[.imageScaling]),
            clips: boolean(options?[.allowClipping]),
            displayUUID: ScreenMatch.uuid(of: screen)
        )
    }

    static func apply(_ resolved: ResolvedBackground, to screens: [NSScreen], directory: URL) throws {
        switch resolved {
        case .desktop:
            return
        case .color(let rgb):
            let url = directory.appendingPathComponent("staged-color-\(rgb.hex).png")
            try writeSolid(rgb, to: url)
            for screen in screens {
                try set(url, scaling: .scaleAxesIndependently, on: screen)
            }
            removeStaleSolidImages(in: directory, keeping: url.lastPathComponent)
        case .picture(let path):
            guard FileManager.default.fileExists(atPath: path) else {
                throw StageError.pictureMissing(path)
            }
            let url = URL(fileURLWithPath: path)
            for screen in screens {
                try set(url, scaling: .scaleProportionallyUpOrDown, on: screen)
            }
        }
    }

    static func restore(_ saved: SavedWallpaper) throws {
        guard FileManager.default.fileExists(atPath: saved.path) else {
            throw StageError.wallpaper("The original wallpaper is missing: \(saved.path)")
        }
        guard let screen = screen(for: saved) else {
            throw StageError.noDisplay
        }
        var options: [NSWorkspace.DesktopImageOptionKey: Any] = [:]
        if let scaling = saved.scalingRaw {
            options[.imageScaling] = scaling
        }
        if let clips = saved.clips {
            options[.allowClipping] = clips
        }
        try NSWorkspace.shared.setDesktopImageURL(URL(fileURLWithPath: saved.path), for: screen, options: options)
    }

    static func screen(for saved: SavedWallpaper) -> NSScreen? {
        ScreenMatch.screen(
            vendor: saved.vendor,
            model: saved.model,
            serial: saved.serial,
            frame: saved.frame,
            displayUUID: saved.displayUUID
        )
    }

    private static func set(_ url: URL, scaling: NSImageScaling, on screen: NSScreen) throws {
        let options: [NSWorkspace.DesktopImageOptionKey: Any] = [
            .imageScaling: scaling.rawValue,
            .allowClipping: true,
        ]
        do {
            try NSWorkspace.shared.setDesktopImageURL(url, for: screen, options: options)
        } catch {
            throw StageError.wallpaper(error.localizedDescription)
        }
    }

    private static func writeSolid(_ rgb: RGB, to url: URL) throws {
        guard let rep = NSBitmapImageRep(
            bitmapDataPlanes: nil,
            pixelsWide: 32,
            pixelsHigh: 32,
            bitsPerSample: 8,
            samplesPerPixel: 4,
            hasAlpha: true,
            isPlanar: false,
            colorSpaceName: .deviceRGB,
            bytesPerRow: 0,
            bitsPerPixel: 0
        ) else {
            throw StageError.wallpaper("Could not encode the color.")
        }
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
        NSColor(srgbRed: rgb.r, green: rgb.g, blue: rgb.b, alpha: 1).setFill()
        NSRect(x: 0, y: 0, width: 32, height: 32).fill()
        NSGraphicsContext.restoreGraphicsState()
        guard let png = rep.representation(using: .png, properties: [:]) else {
            throw StageError.wallpaper("Could not encode the color.")
        }
        do {
            try png.write(to: url, options: .atomic)
        } catch {
            throw StageError.wallpaper(error.localizedDescription)
        }
    }

    private static func removeStaleSolidImages(in directory: URL, keeping currentName: String) {
        guard let entries = try? FileManager.default.contentsOfDirectory(
            at: directory,
            includingPropertiesForKeys: nil
        ) else {
            return
        }
        for entry in entries {
            let name = entry.lastPathComponent
            if name.hasPrefix("staged-color"), name.hasSuffix(".png"), name != currentName {
                try? FileManager.default.removeItem(at: entry)
            }
        }
    }
}
