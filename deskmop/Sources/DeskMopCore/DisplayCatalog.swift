import Foundation

public struct DisplayMode: Equatable, Sendable, Codable {
    public var width: Int
    public var height: Int
    public var pixelWidth: Int
    public var pixelHeight: Int
    public var refreshRate: Double

    public init(
        width: Int,
        height: Int,
        pixelWidth: Int,
        pixelHeight: Int,
        refreshRate: Double
    ) {
        self.width = width
        self.height = height
        self.pixelWidth = pixelWidth
        self.pixelHeight = pixelHeight
        self.refreshRate = refreshRate
    }

    /// 1 for a 1x framebuffer, 2 when the pixel buffer is Retina-scaled.
    public var scale: Int {
        guard width > 0 else {
            return 1
        }
        return max(1, Int((Double(pixelWidth) / Double(width)).rounded()))
    }

    public var refreshLabel: String? {
        guard refreshRate >= 1 else {
            return nil
        }
        return "\(Int(refreshRate.rounded())) Hz"
    }

    public func samePointScale(as other: DisplayMode) -> Bool {
        width == other.width && height == other.height && scale == other.scale
    }

    public func matches(_ other: DisplayMode) -> Bool {
        width == other.width
            && height == other.height
            && pixelWidth == other.pixelWidth
            && pixelHeight == other.pixelHeight
            && abs(refreshRate - other.refreshRate) < 0.5
    }
}

public struct CatalogTile: Equatable, Sendable, Identifiable {
    public var id: String
    public var mode: DisplayMode
    public var isCurrent: Bool
    public var isCommonCapture: Bool
    public var thumbnailWidth: Double
    public var thumbnailHeight: Double

    public init(
        id: String,
        mode: DisplayMode,
        isCurrent: Bool,
        isCommonCapture: Bool,
        thumbnailWidth: Double,
        thumbnailHeight: Double
    ) {
        self.id = id
        self.mode = mode
        self.isCurrent = isCurrent
        self.isCommonCapture = isCommonCapture
        self.thumbnailWidth = thumbnailWidth
        self.thumbnailHeight = thumbnailHeight
    }
}

public enum DisplayCatalog {
    /// Point sizes people frame screenshots and recordings around.
    public static func isCommonCapture(width: Int, height: Int) -> Bool {
        commonCaptureSizes.contains("\(width)x\(height)")
    }

    public static func thumbnailSize(
        width: Int,
        height: Int,
        maxWidth: Double,
        maxHeight: Double
    ) -> (width: Double, height: Double) {
        guard width > 0, height > 0, maxWidth > 0, maxHeight > 0 else {
            return (0, 0)
        }
        let aspect = Double(width) / Double(height)
        var tileWidth = maxWidth
        var tileHeight = tileWidth / aspect
        if tileHeight > maxHeight {
            tileHeight = maxHeight
            tileWidth = tileHeight * aspect
        }
        return (tileWidth, tileHeight)
    }

    /// One tile per point size and scale. Keeps the highest refresh rate.
    /// Drops modes smaller than 640×400. Marks the tile that matches `current`.
    public static func tiles(
        modes: [DisplayMode],
        current: DisplayMode?,
        thumbnailMaxWidth: Double = 96,
        thumbnailMaxHeight: Double = 64
    ) -> [CatalogTile] {
        struct Group {
            var best: DisplayMode
            var isCurrent: Bool
        }

        var groups: [String: Group] = [:]
        for mode in modes where mode.width >= 640 && mode.height >= 400 {
            let key = "\(mode.width)x\(mode.height)@\(mode.scale)"
            let isCurrent = current?.samePointScale(as: mode) ?? false
            if var existing = groups[key] {
                if mode.refreshRate > existing.best.refreshRate {
                    existing.best = mode
                }
                existing.isCurrent = existing.isCurrent || isCurrent
                groups[key] = existing
            } else {
                groups[key] = Group(best: mode, isCurrent: isCurrent)
            }
        }

        return groups.values.map { group in
            let thumb = thumbnailSize(
                width: group.best.width,
                height: group.best.height,
                maxWidth: thumbnailMaxWidth,
                maxHeight: thumbnailMaxHeight
            )
            return CatalogTile(
                id: "\(group.best.width)x\(group.best.height)@\(group.best.scale)",
                mode: group.best,
                isCurrent: group.isCurrent,
                isCommonCapture: isCommonCapture(width: group.best.width, height: group.best.height),
                thumbnailWidth: thumb.width,
                thumbnailHeight: thumb.height
            )
        }
        .sorted { lhs, rhs in
            if lhs.mode.width != rhs.mode.width {
                return lhs.mode.width > rhs.mode.width
            }
            if lhs.mode.height != rhs.mode.height {
                return lhs.mode.height > rhs.mode.height
            }
            if lhs.mode.scale != rhs.mode.scale {
                return lhs.mode.scale > rhs.mode.scale
            }
            return lhs.id < rhs.id
        }
    }

    /// Mode with the same point and pixel size, closest refresh rate.
    public static func bestMatch(in modes: [DisplayMode], for target: DisplayMode) -> DisplayMode? {
        let candidates = modes.filter {
            $0.width == target.width
                && $0.height == target.height
                && $0.pixelWidth == target.pixelWidth
                && $0.pixelHeight == target.pixelHeight
        }
        return candidates.min { lhs, rhs in
            abs(lhs.refreshRate - target.refreshRate) < abs(rhs.refreshRate - target.refreshRate)
        }
    }

    private static let commonCaptureSizes: Set<String> = [
        "1280x720",
        "1280x800",
        "1440x900",
        "1512x982",
        "1600x900",
        "1680x1050",
        "1728x1117",
        "1920x1080",
        "1920x1200",
        "2560x1440",
        "2560x1600",
        "2880x1800",
        "3024x1964",
        "3456x2234",
    ]
}
