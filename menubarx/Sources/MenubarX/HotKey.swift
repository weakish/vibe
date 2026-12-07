import Carbon
import Foundation

/// Global shortcut via Carbon `RegisterEventHotKey`. This path does not need
/// Accessibility permission; the menu-bar app still works if registration fails.
final class HotKey {
    var onFire: () -> Void
    private var hotKey: EventHotKeyRef?
    private var handler: EventHandlerRef?
    private let box: HotKeyBox

    init?(keyCode: UInt32, modifiers: UInt32, onFire: @escaping () -> Void) {
        self.onFire = onFire
        box = HotKeyBox()
        hotKey = nil
        handler = nil
        box.owner = self

        var handlerRef: EventHandlerRef?
        var hotKeyRef: EventHotKeyRef?
        let spec = [
            EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed)),
        ]
        let pointer = UnsafeMutableRawPointer(Unmanaged.passUnretained(box).toOpaque())
        let installed = InstallEventHandler(
            GetEventDispatcherTarget(),
            hotKeyEventHandler,
            1,
            spec,
            pointer,
            &handlerRef
        )
        guard installed == noErr else { return nil }

        let identity = EventHotKeyID(signature: FourCharCode(0x4D425258), id: 1)
        let registered = RegisterEventHotKey(
            keyCode,
            modifiers,
            identity,
            GetEventDispatcherTarget(),
            0,
            &hotKeyRef
        )
        guard registered == noErr else {
            if let handlerRef {
                RemoveEventHandler(handlerRef)
            }
            return nil
        }
        handler = handlerRef
        hotKey = hotKeyRef
    }

    deinit {
        if let hotKey {
            UnregisterEventHotKey(hotKey)
        }
        if let handler {
            RemoveEventHandler(handler)
        }
    }

    static func optionX(onFire: @escaping () -> Void) -> HotKey? {
        HotKey(keyCode: UInt32(kVK_ANSI_X), modifiers: UInt32(optionKey), onFire: onFire)
    }
}

private final class HotKeyBox {
    weak var owner: HotKey?
}

private func hotKeyEventHandler(
    _: EventHandlerCallRef?,
    _: EventRef?,
    userData: UnsafeMutableRawPointer?
) -> OSStatus {
    guard let userData else { return OSStatus(eventNotHandledErr) }
    Unmanaged<HotKeyBox>.fromOpaque(userData).takeUnretainedValue().owner?.onFire()
    return noErr
}
