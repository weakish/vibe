import Foundation

public struct WebApp: Equatable, Sendable {
    public var name: String
    public var url: String
    public var symbol: String

    public init(name: String, url: String, symbol: String) {
        self.name = name
        self.url = url
        self.symbol = symbol
    }
}

public enum Catalog {
    public static let apps: [WebApp] = [
        WebApp(name: "Google", url: "https://www.google.com", symbol: "magnifyingglass"),
        WebApp(name: "Gmail", url: "https://mail.google.com", symbol: "envelope"),
        WebApp(name: "Calendar", url: "https://calendar.google.com", symbol: "calendar"),
        WebApp(name: "ChatGPT", url: "https://chatgpt.com", symbol: "bubble.left.and.text.bubble.right"),
        WebApp(name: "Claude", url: "https://claude.ai", symbol: "sparkles"),
        WebApp(name: "YouTube", url: "https://www.youtube.com", symbol: "play.rectangle"),
        WebApp(name: "Music", url: "https://music.youtube.com", symbol: "music.note"),
        WebApp(name: "Maps", url: "https://maps.google.com", symbol: "map"),
        WebApp(name: "Translate", url: "https://translate.google.com", symbol: "character.bubble"),
        WebApp(name: "GitHub", url: "https://github.com", symbol: "chevron.left.forwardslash.chevron.right"),
        WebApp(name: "Notion", url: "https://www.notion.so", symbol: "doc.text"),
        WebApp(name: "Docs", url: "https://docs.google.com", symbol: "doc.richtext"),
        WebApp(name: "Slack", url: "https://app.slack.com", symbol: "number"),
        WebApp(name: "Discord", url: "https://discord.com/app", symbol: "bubble.left.and.bubble.right"),
        WebApp(name: "X", url: "https://x.com", symbol: "at"),
        WebApp(name: "Reddit", url: "https://www.reddit.com", symbol: "bubble.right"),
        WebApp(name: "Wikipedia", url: "https://www.wikipedia.org", symbol: "book"),
        WebApp(name: "Figma", url: "https://www.figma.com", symbol: "square.on.square"),
        WebApp(name: "Spotify", url: "https://open.spotify.com", symbol: "music.note.list"),
        WebApp(name: "Linear", url: "https://linear.app", symbol: "checklist"),
    ]
}
