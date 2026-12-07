import Foundation

public let notificationMessageHandler = "menubarxNotification"

public enum WebNotificationPermission: String, Codable, Equatable, Sendable {
    case `default`
    case granted
    case denied
}

public enum WebNotificationCommand: Equatable, Sendable {
    case request
    case show(title: String, body: String, tag: String, note: String)
}

public enum WebNotificationDelivery: Equatable, Sendable {
    case deliver(title: String, body: String, tag: String, note: String)
    case denied
    case insecure
    case blank
}

public func notificationOrigin(of address: String) -> String? {
    guard let url = URL(string: address), let scheme = url.scheme, let host = url.host else {
        return nil
    }
    return notificationOrigin(scheme: scheme, host: host, port: url.port ?? 0)
}

public func notificationOrigin(scheme: String, host: String, port: Int) -> String? {
    let scheme = scheme.lowercased()
    let host = host.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
    guard !host.isEmpty else { return nil }
    let loopback = host == "localhost" || host == "127.0.0.1" || host == "::1"
    guard scheme == "https" || (scheme == "http" && loopback) else { return nil }
    let displayHost = host.contains(":") ? "[\(host)]" : host
    let standardPort = (scheme == "https" && (port == 0 || port == 443))
        || (scheme == "http" && (port == 0 || port == 80))
    if standardPort {
        return "\(scheme)://\(displayHost)"
    }
    return "\(scheme)://\(displayHost):\(port)"
}

public func parseWebNotificationCommand(_ fields: [String: String]) -> WebNotificationCommand? {
    switch fields["kind"] {
    case "request":
        return .request
    case "show":
        return .show(
            title: fields["title"] ?? "",
            body: fields["body"] ?? "",
            tag: fields["tag"] ?? "",
            note: fields["note"] ?? ""
        )
    default:
        return nil
    }
}

public func storedNotificationPermission(
    _ permissions: [String: WebNotificationPermission],
    origin: String?
) -> WebNotificationPermission {
    guard let origin else { return .denied }
    return permissions[origin] ?? .default
}

public func decidedNotificationPermission(
    current: WebNotificationPermission,
    allow: Bool
) -> WebNotificationPermission {
    switch current {
    case .granted, .denied:
        return current
    case .default:
        return allow ? .granted : .denied
    }
}

public func webNotificationDelivery(
    origin: String?,
    permission: WebNotificationPermission,
    title: String,
    body: String,
    tag: String,
    note: String
) -> WebNotificationDelivery {
    guard origin != nil else { return .insecure }
    guard permission == .granted else { return .denied }
    let trimmedTitle = boundedNotificationText(title, limit: 120)
    guard !trimmedTitle.isEmpty else { return .blank }
    return .deliver(
        title: trimmedTitle,
        body: boundedNotificationText(body, limit: 500),
        tag: boundedNotificationText(tag, limit: 64),
        note: boundedNotificationText(note, limit: 64)
    )
}

public func notificationIdentifier(origin: String, tag: String) -> String {
    if !tag.isEmpty {
        return "tag:\(origin)\n\(tag)"
    }
    return "note:\(origin)\n\(UUID().uuidString)"
}

public func notificationPermissionJSON(_ permissions: [String: WebNotificationPermission]) -> String {
    let raw = Dictionary(uniqueKeysWithValues: permissions.map { ($0.key, $0.value.rawValue) })
    guard JSONSerialization.isValidJSONObject(raw),
          let data = try? JSONSerialization.data(withJSONObject: raw, options: [.sortedKeys, .withoutEscapingSlashes]),
          let text = String(data: data, encoding: .utf8) else {
        return "{}"
    }
    return text
}

public func notificationBridgeScript(permissions: [String: WebNotificationPermission]) -> String {
    let encoded = notificationPermissionJSON(permissions)
    let handler = jsonStringLiteral(notificationMessageHandler)
    return """
    (() => {
      if (!globalThis.isSecureContext || globalThis.origin === "null") return;
      const pageOrigin = globalThis.origin;
      let permission = (\(encoded))[pageOrigin] || "default";
      const handlerName = \(handler);
      function currentPermission() {
        return permission;
      }
      function messageHandler() {
        const webkit = window.webkit;
        if (!webkit || !webkit.messageHandlers) return null;
        return webkit.messageHandlers[handlerName] || null;
      }
      const notes = new Map();
      async function deliver(item, note = "") {
        const handler = messageHandler();
        if (!handler) throw new Error("Notification delivery unavailable");
        const reply = await handler.postMessage({
          kind: "show",
          title: item.title,
          body: item.body,
          tag: item.tag,
          note
        });
        if (!reply?.ok) throw new Error("Notification failed");
      }
      function notificationFields(title, options) {
        if (currentPermission() !== "granted") {
          throw new TypeError("Failed to construct 'Notification': permission is not granted");
        }
        return {
          title: String(title == null ? "" : title),
          body: options && options.body != null ? String(options.body) : "",
          tag: options && options.tag != null ? String(options.tag) : ""
        };
      }
      function NotificationBridge(title, options) {
        if (!(this instanceof NotificationBridge)) return new NotificationBridge(title, options);
        const fields = notificationFields(title, options);
        const note = crypto.randomUUID();
        this.title = fields.title;
        this.body = fields.body;
        this.tag = fields.tag;
        this.onclick = null;
        this.onshow = null;
        this.onerror = null;
        this.onclose = null;
        notes.set(note, this);
        deliver(fields, note).then(() => {
          if (typeof this.onshow === "function") this.onshow();
        }, () => {
          notes.delete(note);
          if (typeof this.onerror === "function") this.onerror();
        });
      }
      Object.defineProperty(NotificationBridge, "permission", { get: currentPermission });
      NotificationBridge.requestPermission = function(callback) {
        const finish = value => {
          permission = value;
          if (typeof callback === "function") callback(permission);
          return permission;
        };
        const handler = messageHandler();
        if (!handler) return Promise.resolve(finish(currentPermission()));
        return handler.postMessage({ kind: "request" }).then(reply => finish((reply && reply.permission) || "denied"));
      };
      NotificationBridge.maxActions = 0;
      window.Notification = NotificationBridge;
      const prototype = globalThis.ServiceWorkerRegistration && ServiceWorkerRegistration.prototype;
      if (prototype) {
        prototype.showNotification = async function(title, options) {
          await deliver(notificationFields(title, options));
        };
      }
      globalThis.menubarXSetNotificationPermission = (key, value) => {
        if (key === pageOrigin) permission = value;
      };
      globalThis.menubarXNotificationClicked = note => {
        const item = notes.get(note);
        notes.delete(note);
        if (item && typeof item.onclick === "function") item.onclick();
      };
    })();
    """
}

public func jsonStringLiteral(_ value: String) -> String {
    guard let data = try? JSONEncoder().encode(value),
          let text = String(data: data, encoding: .utf8) else {
        return "\"\""
    }
    return text
}

private func boundedNotificationText(_ text: String, limit: Int) -> String {
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.count <= limit { return trimmed }
    return String(trimmed.prefix(limit))
}
