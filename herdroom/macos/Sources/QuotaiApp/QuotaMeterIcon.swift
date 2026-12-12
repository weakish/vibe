import AppKit
import QuotaiCore

@MainActor
func quotaMeterIcon(_ meters: [QuotaMeter]) -> NSImage {
    if meters.isEmpty,
       let placeholder = NSImage(systemSymbolName: "chart.bar", accessibilityDescription: "Herdroom") {
        return placeholder
    }

    let size = NSSize(width: 24, height: 18)
    let image = NSImage(size: size, flipped: false) { _ in
        let width: CGFloat = 4
        let spacing: CGFloat = 3
        let height: CGFloat = 16
        let step = width + spacing
        let start = ((size.width - (step * CGFloat(meters.count) - spacing)) / 2).rounded(.down)
        for (index, meter) in meters.enumerated() {
            let x = start + step * CGFloat(index)
            let track = NSRect(x: x, y: 1, width: width, height: height)
            NSColor.labelColor.withAlphaComponent(0.25).setFill()
            NSBezierPath(roundedRect: track, xRadius: 1, yRadius: 1).fill()

            if let used = meter.weeklyUsed {
                guard used > 0 else { continue }
                color(for: meter.shortWindowColor).setFill()
                let fill = NSRect(x: x, y: track.minY, width: width, height: height * used)
                NSBezierPath(roundedRect: fill, xRadius: 1, yRadius: 1).fill()
            } else {
                NSColor.labelColor.setFill()
                NSBezierPath(rect: NSRect(x: x + 1, y: track.midY.rounded(.down), width: 2, height: 1)).fill()
            }
        }
        return true
    }
    image.cacheMode = .never
    return image
}

private func color(for window: QuotaMeter.ShortWindowColor) -> NSColor {
    switch window {
    case .neutral: return NSColor.secondaryLabelColor
    case .cool: return NSColor.systemBlue
    case .amber: return NSColor.systemOrange
    case .warm: return NSColor.systemRed
    }
}
