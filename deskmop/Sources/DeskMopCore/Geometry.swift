import Foundation

/// A rectangle in one coordinate space. AppKit frames use a bottom-left origin
/// and y up. CoreGraphics frames use a top-left origin and y down.
public struct DeskRect: Equatable, Sendable, Codable, Hashable {
    public var x: Double
    public var y: Double
    public var width: Double
    public var height: Double

    public init(x: Double, y: Double, width: Double, height: Double) {
        self.x = x
        self.y = y
        self.width = width
        self.height = height
    }

    public var maxX: Double { x + width }
    public var maxY: Double { y + height }
}

public enum ScreenCoordinates {
    /// Flips a rect between AppKit and CoreGraphics global space.
    /// `primaryHeight` is the height of the display whose AppKit origin is (0, 0).
    /// The conversion is its own inverse.
    public static func flipY(rect: DeskRect, primaryHeight: Double) -> DeskRect {
        DeskRect(
            x: rect.x,
            y: primaryHeight - (rect.y + rect.height),
            width: rect.width,
            height: rect.height
        )
    }
}

public enum MenuBarStrip {
    /// AppKit rect of the menu bar. A zero height means the bar is not taking space.
    public static func rect(screen: DeskRect, visible: DeskRect) -> DeskRect {
        let height = max(0, screen.maxY - visible.maxY)
        return DeskRect(x: screen.x, y: visible.maxY, width: screen.width, height: height)
    }
}

public enum AspectFill {
    /// Rect that covers `canvas`, preserves the image aspect, and is centered.
    /// It may extend outside the canvas. The view clips.
    public static func destination(
        imageWidth: Double,
        imageHeight: Double,
        canvas: DeskRect
    ) -> DeskRect {
        guard imageWidth > 0, imageHeight > 0, canvas.width > 0, canvas.height > 0 else {
            return canvas
        }
        let imageAspect = imageWidth / imageHeight
        let canvasAspect = canvas.width / canvas.height
        if imageAspect > canvasAspect {
            let height = canvas.height
            let width = height * imageAspect
            return DeskRect(
                x: canvas.x - (width - canvas.width) / 2,
                y: canvas.y,
                width: width,
                height: height
            )
        }
        let width = canvas.width
        let height = width / imageAspect
        return DeskRect(
            x: canvas.x,
            y: canvas.y - (height - canvas.height) / 2,
            width: width,
            height: height
        )
    }

    /// `destination` expressed in the coordinate space of a view that shows only
    /// `strip` of `canvas`. Both rects share the canvas space.
    public static func drawRect(
        imageWidth: Double,
        imageHeight: Double,
        canvas: DeskRect,
        strip: DeskRect
    ) -> DeskRect {
        let filled = destination(imageWidth: imageWidth, imageHeight: imageHeight, canvas: canvas)
        return DeskRect(
            x: filled.x - strip.x,
            y: filled.y - strip.y,
            width: filled.width,
            height: filled.height
        )
    }
}

public enum WindowSlot: Equatable, Sendable {
    case fill
    case leftHalf
    case rightHalf
    case topHalf
    case bottomHalf
    case topLeft
    case topRight
    case bottomLeft
    case bottomRight
    case centered(width: Double, height: Double)
    case hide
}

public enum WindowSlots {
    /// `visible` and `screen` are AppKit rects (origin bottom-left, y up).
    /// Halves and quarters tile `visible`. Hide sits off the left of `screen`.
    public static func frame(for slot: WindowSlot, visible: DeskRect, screen: DeskRect) -> DeskRect {
        switch slot {
        case .fill:
            return visible
        case .leftHalf:
            let (width, _) = split(visible.width)
            return DeskRect(x: visible.x, y: visible.y, width: width, height: visible.height)
        case .rightHalf:
            let (left, right) = split(visible.width)
            return DeskRect(x: visible.x + left, y: visible.y, width: right, height: visible.height)
        case .bottomHalf:
            let (height, _) = split(visible.height)
            return DeskRect(x: visible.x, y: visible.y, width: visible.width, height: height)
        case .topHalf:
            let (bottom, top) = split(visible.height)
            return DeskRect(x: visible.x, y: visible.y + bottom, width: visible.width, height: top)
        case .bottomLeft:
            return quarter(.bottomLeft, visible: visible)
        case .bottomRight:
            return quarter(.bottomRight, visible: visible)
        case .topLeft:
            return quarter(.topLeft, visible: visible)
        case .topRight:
            return quarter(.topRight, visible: visible)
        case .centered(let width, let height):
            let fittedWidth = min(max(width, 1), max(visible.width, 1))
            let fittedHeight = min(max(height, 1), max(visible.height, 1))
            return DeskRect(
                x: visible.x + (visible.width - fittedWidth) / 2,
                y: visible.y + (visible.height - fittedHeight) / 2,
                width: fittedWidth,
                height: fittedHeight
            )
        case .hide:
            return DeskRect(x: screen.x - 16_000, y: screen.y, width: 1, height: 1)
        }
    }

    private enum Corner {
        case topLeft
        case topRight
        case bottomLeft
        case bottomRight
    }

    private static func quarter(_ corner: Corner, visible: DeskRect) -> DeskRect {
        let (left, right) = split(visible.width)
        let (bottom, top) = split(visible.height)
        switch corner {
        case .bottomLeft:
            return DeskRect(x: visible.x, y: visible.y, width: left, height: bottom)
        case .bottomRight:
            return DeskRect(x: visible.x + left, y: visible.y, width: right, height: bottom)
        case .topLeft:
            return DeskRect(x: visible.x, y: visible.y + bottom, width: left, height: top)
        case .topRight:
            return DeskRect(x: visible.x + left, y: visible.y + bottom, width: right, height: top)
        }
    }

    private static func split(_ length: Double) -> (Double, Double) {
        let first = (length / 2).rounded(.down)
        return (first, length - first)
    }
}
