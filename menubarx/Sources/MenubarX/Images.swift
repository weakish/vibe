import AppKit
import MenubarXCore

func statusBarImage(for tab: Tab, favicon: NSImage?) -> NSImage {
    let glyph = statusGlyph(iconText: tab.iconText, title: tab.title, address: tab.address)
    let image: NSImage
    switch glyph {
    case .symbol(let name):
        image = symbolImage(name, description: tab.title) ?? letterImage("M")
    case .text(let text):
        image = textImage(String(text.prefix(2)))
    case .letter(let letter):
        image = favicon.map(menuBarImage) ?? letterImage(letter)
    }
    guard tab.hasUnseenChange else { return image }
    return badged(image)
}

func menuBarImage(_ image: NSImage) -> NSImage {
    let size = NSSize(width: 18, height: 18)
    let out = NSImage(size: size, flipped: false) { rect in
        NSGraphicsContext.current?.imageInterpolation = .high
        image.draw(in: rect.insetBy(dx: 1, dy: 1), from: .zero, operation: .sourceOver, fraction: 1)
        return true
    }
    out.isTemplate = false
    return out
}

func letterImage(_ letter: String) -> NSImage {
    let size = NSSize(width: 18, height: 18)
    let out = NSImage(size: size, flipped: false) { rect in
        NSColor.controlAccentColor.setFill()
        NSBezierPath(roundedRect: rect.insetBy(dx: 1, dy: 1), xRadius: 4, yRadius: 4).fill()
        drawCentered(letter, in: rect, font: .systemFont(ofSize: 11, weight: .semibold), color: .white)
        return true
    }
    out.isTemplate = false
    return out
}

func textImage(_ text: String) -> NSImage {
    let size = NSSize(width: 18, height: 18)
    let out = NSImage(size: size, flipped: false) { rect in
        drawCentered(text, in: rect, font: .systemFont(ofSize: 13), color: .labelColor)
        return true
    }
    out.isTemplate = false
    return out
}

func badged(_ image: NSImage) -> NSImage {
    let size = image.size == .zero ? NSSize(width: 18, height: 18) : image.size
    let out = NSImage(size: size, flipped: false) { rect in
        image.draw(in: rect, from: .zero, operation: .sourceOver, fraction: 1)
        let dot = NSRect(x: rect.maxX - 7, y: rect.maxY - 7, width: 6, height: 6)
        NSColor.white.setFill()
        NSBezierPath(ovalIn: dot.insetBy(dx: -1, dy: -1)).fill()
        NSColor.systemRed.setFill()
        NSBezierPath(ovalIn: dot).fill()
        return true
    }
    out.isTemplate = false
    return out
}

private func drawCentered(_ text: String, in rect: NSRect, font: NSFont, color: NSColor) {
    let style = NSMutableParagraphStyle()
    style.alignment = .center
    let attributes: [NSAttributedString.Key: Any] = [
        .font: font,
        .paragraphStyle: style,
        .foregroundColor: color,
    ]
    let bounds = (text as NSString).size(withAttributes: attributes)
    let y = rect.minY + (rect.height - bounds.height) / 2
    (text as NSString).draw(
        in: NSRect(x: rect.minX, y: y, width: rect.width, height: bounds.height),
        withAttributes: attributes
    )
}

final class FaviconLoader: NSObject {
    private var task: URLSessionDataTask?
    private var generation = 0

    deinit {
        task?.cancel()
    }

    func cancel() {
        task?.cancel()
        task = nil
        generation += 1
    }

    func load(page: URL, hint: String?, session: URLSession, completion: @escaping (NSImage?) -> Void) {
        cancel()
        fetch(faviconCandidates(page: page, hint: hint), ticket: generation, session: session, completion: completion)
    }

    private func fetch(_ urls: [URL], ticket: Int, session: URLSession, completion: @escaping (NSImage?) -> Void) {
        guard let url = urls.first else {
            DispatchQueue.main.async {
                guard self.generation == ticket else { return }
                completion(nil)
            }
            return
        }
        var request = URLRequest(url: url)
        request.timeoutInterval = 8
        task = session.dataTask(with: request) { [weak self] data, response, error in
            if (error as? URLError)?.code == .cancelled { return }
            let status = (response as? HTTPURLResponse)?.statusCode ?? 200
            if let data, status < 400, let image = NSImage(data: data), image.size.width > 0 {
                DispatchQueue.main.async {
                    guard let self, self.generation == ticket else { return }
                    completion(menuBarImage(image))
                }
                return
            }
            DispatchQueue.main.async {
                guard let self, self.generation == ticket else { return }
                self.fetch(Array(urls.dropFirst()), ticket: ticket, session: session, completion: completion)
            }
        }
        task?.resume()
    }
}
