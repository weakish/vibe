import AppKit
import MenubarXCore

final class TileButton: NSButton {
    var bookmarkID: UUID?
    var onRemove: ((UUID) -> Void)?

    override func rightMouseDown(with event: NSEvent) {
        guard let bookmarkID else { return }
        let menu = NSMenu()
        let item = menu.addItem(withTitle: "Remove Bookmark", action: #selector(removeBookmark(_:)), keyEquivalent: "")
        item.target = self
        NSMenu.popUpContextMenu(menu, with: event, for: self)
    }

    @objc private func removeBookmark(_ sender: Any?) {
        guard let bookmarkID else { return }
        onRemove?(bookmarkID)
    }
}

final class HomeView: NSView {
    var onSubmit: ((String) -> Void)?
    var onOpen: ((String) -> Void)?
    var onRemoveBookmark: ((UUID) -> Void)?

    private let scroll = NSScrollView()
    private let document = FlippedView()
    private let search = NSSearchField()
    private var bookmarks: [Bookmark] = []
    private var builtColumns = 0
    private var needsRebuild = true

    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        search.placeholderString = "Search or enter an address"
        search.target = self
        search.action = #selector(submit(_:))
        search.sendsSearchStringImmediately = false
        scroll.drawsBackground = false
        scroll.hasVerticalScroller = true
        scroll.autohidesScrollers = true
        scroll.documentView = document
        scroll.translatesAutoresizingMaskIntoConstraints = false
        addSubview(scroll)
        NSLayoutConstraint.activate([
            scroll.topAnchor.constraint(equalTo: topAnchor),
            scroll.leadingAnchor.constraint(equalTo: leadingAnchor),
            scroll.trailingAnchor.constraint(equalTo: trailingAnchor),
            scroll.bottomAnchor.constraint(equalTo: bottomAnchor),
        ])
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        nil
    }

    func reload(bookmarks: [Bookmark]) {
        self.bookmarks = bookmarks
        needsRebuild = true
        needsLayout = true
    }

    override func layout() {
        super.layout()
        let columns = max(2, Int((bounds.width - 24) / 96))
        if needsRebuild || columns != builtColumns {
            builtColumns = columns
            needsRebuild = false
            rebuild(columns: columns, width: bounds.width)
        }
    }

    @objc private func submit(_ sender: Any?) {
        onSubmit?(search.stringValue)
    }

    private func rebuild(columns: Int, width: CGFloat) {
        document.subviews.forEach { $0.removeFromSuperview() }
        let contentWidth = max(width, 280)
        var y: CGFloat = 16
        search.frame = NSRect(x: 16, y: y, width: contentWidth - 32, height: 28)
        document.addSubview(search)
        y += 44
        y = addHeader("Web apps", y: y)
        y = addTiles(catalogTiles(), columns: columns, width: contentWidth, y: y)
        if !bookmarks.isEmpty {
            y += 8
            y = addHeader("Bookmarks", y: y)
            y = addTiles(bookmarkTiles(), columns: columns, width: contentWidth, y: y)
        }
        document.frame = NSRect(x: 0, y: 0, width: contentWidth, height: y + 16)
    }

    private func addHeader(_ title: String, y: CGFloat) -> CGFloat {
        let label = NSTextField(labelWithString: title)
        label.font = .systemFont(ofSize: 13, weight: .semibold)
        label.textColor = .secondaryLabelColor
        label.frame = NSRect(x: 16, y: y, width: 240, height: 18)
        document.addSubview(label)
        return y + 26
    }

    private func addTiles(_ tiles: [NSView], columns: Int, width: CGFloat, y: CGFloat) -> CGFloat {
        let tile = CGSize(width: 88, height: 68)
        let gap: CGFloat = 8
        let used = CGFloat(columns) * tile.width + CGFloat(columns - 1) * gap
        var x = max(16, (width - used) / 2)
        var rowY = y
        for (index, tileView) in tiles.enumerated() {
            if index > 0, index % columns == 0 {
                x = max(16, (width - used) / 2)
                rowY += tile.height + gap
            }
            tileView.frame = NSRect(x: x, y: rowY, width: tile.width, height: tile.height)
            document.addSubview(tileView)
            x += tile.width + gap
        }
        return tiles.isEmpty ? rowY : rowY + tile.height
    }

    private func catalogTiles() -> [NSView] {
        Catalog.apps.map { app in
            let button = tile(title: app.name, symbol: app.symbol)
            button.target = self
            button.action = #selector(openCatalog(_:))
            button.identifier = NSUserInterfaceItemIdentifier(app.url)
            return button
        }
    }

    private func bookmarkTiles() -> [NSView] {
        bookmarks.map { bookmark in
            let button = tile(title: bookmark.title, symbol: "bookmark")
            button.bookmarkID = bookmark.id
            button.onRemove = { [weak self] id in self?.onRemoveBookmark?(id) }
            button.target = self
            button.action = #selector(openBookmark(_:))
            return button
        }
    }

    private func tile(title: String, symbol: String) -> TileButton {
        let button = TileButton()
        button.title = title
        button.image = symbolImage(symbol, description: title) ?? symbolImage("globe", description: title)
        button.imagePosition = .imageAbove
        button.imageScaling = .scaleProportionallyDown
        button.bezelStyle = .shadowlessSquare
        button.isBordered = false
        button.font = .systemFont(ofSize: 11)
        button.lineBreakMode = .byTruncatingTail
        return button
    }

    @objc private func openCatalog(_ sender: NSButton) {
        guard let url = sender.identifier?.rawValue else { return }
        onOpen?(url)
    }

    @objc private func openBookmark(_ sender: TileButton) {
        guard let id = sender.bookmarkID, let bookmark = bookmarks.first(where: { $0.id == id }) else { return }
        onOpen?(bookmark.url)
    }
}

final class FlippedView: NSView {
    override var isFlipped: Bool { true }
}
