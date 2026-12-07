import AppKit
import DeskMopCore
import SwiftUI
import UniformTypeIdentifiers

@MainActor
struct PanelView: View {
    @ObservedObject var model: AppModel
    @State private var customWidth = "1280"
    @State private var customHeight = "720"
    @State private var customWindowID: UInt32?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: model.config.interfaceSize == .large ? 18 : 14) {
                header
                if let error = model.lastError {
                    Text(error)
                        .font(.callout)
                        .foregroundStyle(.red)
                        .fixedSize(horizontal: false, vertical: true)
                }
                desktopSection
                menuSection
                displaySection
                windowSection
                settingsSection
            }
            .padding(16)
            .padding(.top, 8)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .frame(width: width)
        .dynamicTypeSize(model.config.interfaceSize == .large ? .xxLarge : .large)
    }

    private var width: CGFloat {
        model.config.interfaceSize == .large ? 460 : 380
    }

    private var header: some View {
        HStack {
            Text("DeskMop")
                .font(.title2)
            Spacer()
            Toggle(model.staged ? "Staged" : "Off", isOn: Binding(
                get: { model.staged },
                set: { on in
                    if on {
                        model.turnOn()
                    } else {
                        model.turnOff()
                    }
                }
            ))
            .toggleStyle(.switch)
        }
    }

    private var desktopSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            sectionTitle("Desktop")
            Toggle("Hide icons", isOn: binding(\.hideIcons))
            Picker("Background", selection: Binding(
                get: { backgroundKind },
                set: { setKind($0) }
            )) {
                Text("Desktop").tag(BackgroundKind.desktop)
                Text("Color").tag(BackgroundKind.color)
                Text("Picture").tag(BackgroundKind.picture)
            }
            .pickerStyle(.segmented)
            if backgroundKind == .color {
                ColorPicker("Color", selection: Binding(
                    get: { pickerColor },
                    set: { setColor($0) }
                ))
            }
            if backgroundKind == .picture {
                pictureRow(title: "Light", path: picturePath(dark: false)) {
                    choosePicture(dark: false)
                }
                pictureRow(title: "Dark", path: picturePath(dark: true)) {
                    choosePicture(dark: true)
                }
                Text("The picture follows the appearance. One picture is used for both when the other is empty.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private var menuSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            sectionTitle("Menu bar")
            Toggle("Hide menu bar", isOn: binding(\.hideMenuBar))
            Text("The bar is covered with the staged background, up to the top of the screen. The Dock icon stays available so you can turn the stage off.")
                .font(.caption)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            Toggle("Pack items before the icon", isOn: binding(\.tuckBeforeIcon))
            Text("Command-drag the DeskMop icon. Items toward the middle of the screen pack away. Items toward the screen edge stay, with no gap.")
                .font(.caption)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            if model.menuItems.isEmpty {
                Text("No menu bar items found.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            } else {
                ForEach(model.menuItems) { item in
                    Toggle(item.owner, isOn: Binding(
                        get: { model.config.hiddenMenuItemIDs.contains(item.id) },
                        set: { model.setMenuItem(item.id, hidden: $0) }
                    ))
                }
                Text("Checked items are covered with the staged background. If Accessibility can move them, they pack instead.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private var displaySection: some View {
        VStack(alignment: .leading, spacing: 8) {
            sectionTitle("Main display")
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(alignment: .bottom, spacing: 8) {
                    ForEach(model.tiles) { tile in
                        tileButton(tile)
                    }
                }
                .padding(.vertical, 4)
            }
            Button(model.staged ? "Restore resolution" : "Don't change resolution") {
                model.select(mode: nil)
            }
            .disabled(model.config.mode == nil)
        }
    }

    private var windowSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                sectionTitle("Windows")
                Spacer()
                Button("Refresh") {
                    model.refreshSystem()
                }
            }
            if !model.accessibilityTrusted {
                Button("Allow Accessibility") {
                    WindowArranger.prompt()
                    model.refreshSystem()
                }
            }
            if model.windows.isEmpty {
                Text("No windows on this space.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            ForEach(model.windows) { window in
                VStack(alignment: .leading, spacing: 4) {
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(window.title)
                                .lineLimit(1)
                            Text(window.owner)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                        }
                        Spacer()
                        Menu("Place") {
                            Button("Fill") { model.place(window, slot: .fill) }
                            Button("Left half") { model.place(window, slot: .leftHalf) }
                            Button("Right half") { model.place(window, slot: .rightHalf) }
                            Button("Top half") { model.place(window, slot: .topHalf) }
                            Button("Bottom half") { model.place(window, slot: .bottomHalf) }
                            Divider()
                            Button("Top left") { model.place(window, slot: .topLeft) }
                            Button("Top right") { model.place(window, slot: .topRight) }
                            Button("Bottom left") { model.place(window, slot: .bottomLeft) }
                            Button("Bottom right") { model.place(window, slot: .bottomRight) }
                            Divider()
                            Button("Custom size") { customWindowID = window.windowID }
                            Button("Hide") { model.place(window, slot: .hide) }
                        }
                        .fixedSize()
                    }
                    if customWindowID == window.windowID {
                        HStack {
                            TextField("Width", text: $customWidth)
                            TextField("Height", text: $customHeight)
                            Button("Center") {
                                let width = Double(customWidth) ?? 1280
                                let height = Double(customHeight) ?? 720
                                model.place(window, slot: .centered(width: width, height: height))
                            }
                        }
                    }
                }
            }
            Text(model.staged
                ? "Placements are undone when the stage turns off."
                : "Placements while off stay where you put them.")
                .font(.caption)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private var settingsSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            sectionTitle("Settings")
            Picker("Interface size", selection: Binding(
                get: { model.config.interfaceSize },
                set: { size in model.update { $0.interfaceSize = size } }
            )) {
                Text("Regular").tag(InterfaceSize.regular)
                Text("Large").tag(InterfaceSize.large)
            }
            .pickerStyle(.segmented)
            Toggle("Show in Dock", isOn: binding(\.showDockIcon))
            Toggle("Launch at login", isOn: binding(\.launchAtLogin))
            Button("Quit") {
                NSApp.terminate(nil)
            }
        }
    }

    private func sectionTitle(_ title: String) -> some View {
        Text(title)
            .font(.headline)
    }

    private func tileButton(_ tile: CatalogTile) -> some View {
        let selected = model.config.mode?.samePointScale(as: tile.mode) ?? false
        return Button {
            model.select(mode: tile.mode)
        } label: {
            VStack(spacing: 4) {
                RoundedRectangle(cornerRadius: 3)
                    .strokeBorder(lineWidth: 1)
                    .frame(width: tile.thumbnailWidth, height: tile.thumbnailHeight)
                Text("\(tile.mode.width)×\(tile.mode.height)")
                    .font(.caption)
                Text(tileCaption(tile))
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }
            .padding(6)
            .background(selected ? Color.accentColor.opacity(0.18) : Color.clear, in: RoundedRectangle(cornerRadius: 8))
            .overlay(
                RoundedRectangle(cornerRadius: 8)
                    .stroke(selected || tile.isCurrent ? Color.accentColor : Color.secondary.opacity(0.35), lineWidth: 1)
            )
        }
        .buttonStyle(.plain)
        .help(tile.isCommonCapture ? "Common capture size" : "Display mode")
    }

    private func tileCaption(_ tile: CatalogTile) -> String {
        var parts: [String] = []
        if tile.mode.scale > 1 {
            parts.append("HiDPI")
        }
        if let refresh = tile.mode.refreshLabel {
            parts.append(refresh)
        }
        if tile.isCurrent {
            parts.append("Now")
        }
        if tile.isCommonCapture {
            parts.append("Common")
        }
        return parts.joined(separator: " · ")
    }

    private func pictureRow(title: String, path: String?, choose: @escaping () -> Void) -> some View {
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                Text(path.map { URL(fileURLWithPath: $0).lastPathComponent } ?? "None")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
            Spacer()
            Button("Choose", action: choose)
        }
    }

    private func binding(_ keyPath: WritableKeyPath<StageConfig, Bool>) -> Binding<Bool> {
        Binding(
            get: { model.config[keyPath: keyPath] },
            set: { value in model.update { $0[keyPath: keyPath] = value } }
        )
    }

    private var backgroundKind: BackgroundKind {
        switch model.config.background {
        case .desktop:
            return .desktop
        case .color:
            return .color
        case .pictures:
            return .picture
        }
    }

    private func setKind(_ kind: BackgroundKind) {
        model.update { config in
            switch kind {
            case .desktop:
                config.background = .desktop
            case .color:
                if case .color = config.background {
                    return
                }
                config.background = .color("F5F5F7")
            case .picture:
                if case .pictures = config.background {
                    return
                }
                config.background = .pictures(light: nil, dark: nil)
            }
        }
    }

    private var pickerColor: Color {
        let rgb = RGB.parse(colorHex) ?? RGB(r: 0.96, g: 0.96, b: 0.97)
        return Color(red: rgb.r, green: rgb.g, blue: rgb.b)
    }

    private var colorHex: String {
        if case .color(let hex) = model.config.background {
            return hex
        }
        return "F5F5F7"
    }

    private func setColor(_ color: Color) {
        let ns = NSColor(color).usingColorSpace(.sRGB)
        let hex = RGB(
            r: Double(ns?.redComponent ?? 0.96),
            g: Double(ns?.greenComponent ?? 0.96),
            b: Double(ns?.blueComponent ?? 0.97)
        ).hex
        model.update { $0.background = .color(hex) }
    }

    private func picturePath(dark: Bool) -> String? {
        guard case .pictures(let light, let darkPath) = model.config.background else {
            return nil
        }
        return dark ? darkPath : light
    }

    private func choosePicture(dark: Bool) {
        let panel = NSOpenPanel()
        panel.allowedContentTypes = [.image]
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = false
        panel.prompt = "Choose"
        guard panel.runModal() == .OK, let url = panel.url else {
            return
        }
        model.update { config in
            let existingLight: String?
            let existingDark: String?
            if case .pictures(let light, let darkPath) = config.background {
                existingLight = light
                existingDark = darkPath
            } else {
                existingLight = nil
                existingDark = nil
            }
            config.background = .pictures(
                light: dark ? existingLight : url.path,
                dark: dark ? url.path : existingDark
            )
        }
    }
}

private enum BackgroundKind: Hashable {
    case desktop
    case color
    case picture
}
