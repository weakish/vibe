public struct BarItem: Equatable, Sendable {
    public var id: String
    public var x: Double
    public var width: Double

    public init(id: String, x: Double, width: Double) {
        self.id = id
        self.x = x
        self.width = width
    }
}

public struct PackedBarItem: Equatable, Sendable {
    public var id: String
    public var x: Double
    public var hidden: Bool

    public init(id: String, x: Double, hidden: Bool) {
        self.id = id
        self.x = x
        self.hidden = hidden
    }
}

public enum MenuBarPacker {
    /// Packs visible items flush against the original trailing edge (the right
    /// side of the status cluster) and sends hidden items to `offscreenX`.
    /// Relative order is kept. When nothing is hidden, positions stay put so
    /// intentional gaps are left alone.
    public static func pack(
        items: [BarItem],
        hidden: Set<String>,
        offscreenX: Double = -10_000
    ) -> [PackedBarItem] {
        let ordered = items.sorted { lhs, rhs in
            if lhs.x != rhs.x {
                return lhs.x < rhs.x
            }
            return lhs.id < rhs.id
        }
        let hiding = ordered.contains { hidden.contains($0.id) }
        guard hiding else {
            return ordered.map { PackedBarItem(id: $0.id, x: $0.x, hidden: false) }
        }

        let visible = ordered.filter { !hidden.contains($0.id) && $0.width > 0 }
        let trailing = ordered.map { $0.x + max($0.width, 0) }.max() ?? 0
        let totalWidth = visible.reduce(0) { $0 + $1.width }
        var cursor = trailing - totalWidth
        var origins: [String: Double] = [:]
        for item in visible {
            origins[item.id] = cursor
            cursor += item.width
        }

        return ordered.map { item in
            if hidden.contains(item.id) {
                return PackedBarItem(id: item.id, x: offscreenX, hidden: true)
            }
            return PackedBarItem(id: item.id, x: origins[item.id] ?? item.x, hidden: false)
        }
    }
}
