import Foundation
import UserNotifications

func postPageNotification(
    identifier: String,
    title: String,
    body: String,
    tab: UUID,
    origin: String,
    note: String,
    completion: @escaping (Bool) -> Void
) {
    guard Bundle.main.bundleIdentifier != nil else {
        DispatchQueue.main.async { completion(false) }
        return
    }
    let center = UNUserNotificationCenter.current()
    let content = UNMutableNotificationContent()
    content.title = title
    content.body = body
    content.userInfo = ["tab": tab.uuidString, "origin": origin, "note": note]
    let request = UNNotificationRequest(identifier: identifier, content: content, trigger: nil)
    center.getNotificationSettings { settings in
        switch settings.authorizationStatus {
        case .authorized, .provisional:
            center.add(request) { error in
                DispatchQueue.main.async { completion(error == nil) }
            }
        case .notDetermined:
            center.requestAuthorization(options: [.alert, .sound]) { granted, _ in
                guard granted else {
                    DispatchQueue.main.async { completion(false) }
                    return
                }
                center.add(request) { error in
                    DispatchQueue.main.async { completion(error == nil) }
                }
            }
        case .denied:
            DispatchQueue.main.async { completion(false) }
        @unknown default:
            DispatchQueue.main.async { completion(false) }
        }
    }
}
