import AppKit

private let appDelegate = AppDelegate()

let application = NSApplication.shared
application.setActivationPolicy(.accessory)
application.delegate = appDelegate
application.run()
