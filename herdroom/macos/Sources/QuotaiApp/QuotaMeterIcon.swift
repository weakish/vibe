import AppKit
import QuotaiCore

@MainActor
func quotaMeterIcon(_ meters: [QuotaMeter], now: Date = Date()) -> NSImage {
    if meters.isEmpty,
       let placeholder = NSImage(systemSymbolName: "chart.bar", accessibilityDescription: "Herdroom") {
        return placeholder
    }

    let size = NSSize(width: 24, height: 18)
    let image = NSImage(size: size, flipped: false) { _ in
        let slotWidth: CGFloat = CGFloat(QuotaMeter.maxBarWidth)
        let spacing: CGFloat = 3
        let height: CGFloat = 16
        let step = slotWidth + spacing
        let start = ((size.width - (step * CGFloat(meters.count) - spacing)) / 2).rounded(.down)
        for (index, meter) in meters.enumerated() {
            let barWidth = CGFloat(meter.barWidth)
            let x = start + step * CGFloat(index) + ((slotWidth - barWidth) / 2 * 2).rounded() / 2
            let radius = min(1, barWidth / 2)
            let track = NSRect(x: x, y: 1, width: barWidth, height: height)
            let peak = meter.isPeak(at: now)
            let trackPath = peak
                ? pointedBarPath(in: track)
                : NSBezierPath(roundedRect: track, xRadius: radius, yRadius: radius)
            NSColor.labelColor.withAlphaComponent(0.25).setFill()
            trackPath.fill()

            if let used = meter.weeklyUsed {
                guard used > 0 else { continue }
                color(for: meter.shortWindowColor).setFill()
                let fill = NSRect(x: x, y: track.minY, width: barWidth, height: height * used)
                if peak {
                    NSGraphicsContext.saveGraphicsState()
                    trackPath.addClip()
                    NSBezierPath(rect: fill).fill()
                    NSGraphicsContext.restoreGraphicsState()
                } else {
                    NSBezierPath(roundedRect: fill, xRadius: radius, yRadius: radius).fill()
                }
            } else {
                NSColor.labelColor.setFill()
                let dashWidth = min(2, barWidth)
                let dashX = x + ((barWidth - dashWidth) / 2 * 2).rounded() / 2
                let dash = NSRect(x: dashX, y: track.midY.rounded(.down), width: dashWidth, height: 1)
                if peak {
                    NSGraphicsContext.saveGraphicsState()
                    trackPath.addClip()
                    NSBezierPath(rect: dash).fill()
                    NSGraphicsContext.restoreGraphicsState()
                } else {
                    NSBezierPath(rect: dash).fill()
                }
            }
        }
        return true
    }
    image.cacheMode = .never
    return image
}

private func pointedBarPath(in rect: NSRect) -> NSBezierPath {
    let shoulderY = rect.minY + rect.height * (2.0 / 3.0)
    let path = NSBezierPath()
    path.move(to: NSPoint(x: rect.minX, y: rect.minY))
    path.line(to: NSPoint(x: rect.maxX, y: rect.minY))
    path.line(to: NSPoint(x: rect.maxX, y: shoulderY))
    path.line(to: NSPoint(x: rect.midX, y: rect.maxY))
    path.line(to: NSPoint(x: rect.minX, y: shoulderY))
    path.close()
    return path
}

private func color(for window: QuotaMeter.ShortWindowColor) -> NSColor {
    switch window {
    case .neutral: return NSColor.labelColor
    case .cool: return NSColor.systemBlue
    case .amber: return NSColor.systemOrange
    case .warm: return NSColor.systemRed
    }
}
