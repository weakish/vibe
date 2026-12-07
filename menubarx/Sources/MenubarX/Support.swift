import AppKit
import Darwin
import Foundation
import MenubarXCore
import Network
import WebKit

enum InstanceLock {
    private static var descriptor: Int32 = -1

    static func acquire(url: URL) throws -> Bool {
        let fd = open(url.path, O_CREAT | O_RDWR, 0o600)
        guard fd >= 0 else { throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno)) }
        guard flock(fd, LOCK_EX | LOCK_NB) == 0 else {
            let failure = errno
            close(fd)
            if failure == EWOULDBLOCK { return false }
            throw NSError(domain: NSPOSIXErrorDomain, code: Int(failure))
        }
        descriptor = fd
        return true
    }
}

func proxyConfigurations(for settings: ProxySettings) -> [ProxyConfiguration] {
    guard let proxy = settings.validated(),
          let port = NWEndpoint.Port(rawValue: UInt16(proxy.port)) else {
        return []
    }
    let endpoint = NWEndpoint.hostPort(host: NWEndpoint.Host(proxy.host), port: port)
    var configuration: ProxyConfiguration
    switch proxy.kind {
    case .socks5:
        configuration = ProxyConfiguration(socksv5Proxy: endpoint)
    case .http:
        configuration = ProxyConfiguration(httpCONNECTProxy: endpoint, tlsOptions: nil)
    case .off:
        return []
    }
    if !proxy.username.isEmpty {
        configuration.applyCredential(username: proxy.username, password: proxy.password)
    }
    return [configuration]
}

func box(_ rect: NSRect) -> Box {
    Box(x: rect.origin.x, y: rect.origin.y, width: rect.size.width, height: rect.size.height)
}

func nsRect(_ box: Box) -> NSRect {
    NSRect(x: box.x, y: box.y, width: box.width, height: box.height)
}

func symbolImage(_ name: String, description: String) -> NSImage? {
    let image = NSImage(systemSymbolName: name, accessibilityDescription: description)
    image?.isTemplate = true
    return image
}

func symbolButton(symbol: String, action: Selector, target: AnyObject, tooltip: String) -> NSButton {
    let button = NSButton()
    button.image = symbolImage(symbol, description: tooltip)
    button.bezelStyle = .shadowlessSquare
    button.isBordered = false
    button.imageScaling = .scaleProportionallyDown
    button.translatesAutoresizingMaskIntoConstraints = false
    button.widthAnchor.constraint(equalToConstant: 28).isActive = true
    button.heightAnchor.constraint(equalToConstant: 28).isActive = true
    button.target = target
    button.action = action
    button.toolTip = tooltip
    return button
}

@MainActor let mediaContentWorld = WKContentWorld.world(name: "MenubarX Media")

@MainActor
func pageScripts(for tab: Tab, notificationPermissions: [String: WebNotificationPermission]) -> [WKUserScript] {
    var scripts = [
        WKUserScript(
            source: notificationBridgeScript(permissions: notificationPermissions),
            injectionTime: .atDocumentStart,
            forMainFrameOnly: false
        ),
        mediaMuteScript(initiallyMuted: tab.muted),
    ]
    if tab.darkPage {
        let source = """
        (function() {
          var meta = document.querySelector('meta[name="color-scheme"]');
          if (!meta) {
            meta = document.createElement("meta");
            meta.setAttribute("name", "color-scheme");
            (document.head || document.documentElement).appendChild(meta);
          }
          meta.setAttribute("content", "dark");
          document.documentElement.style.colorScheme = "dark";
        })();
        """
        scripts.append(WKUserScript(source: source, injectionTime: .atDocumentEnd, forMainFrameOnly: false))
    }
    if !tab.customCSS.isEmpty {
        let literal = jsonStringLiteral(tab.customCSS)
        let source = """
        (function() {
          var css = \(literal);
          var node = document.getElementById("menubarx-css");
          if (!node) {
            node = document.createElement("style");
            node.id = "menubarx-css";
            (document.head || document.documentElement).appendChild(node);
          }
          node.textContent = css;
        })();
        """
        scripts.append(WKUserScript(source: source, injectionTime: .atDocumentEnd, forMainFrameOnly: false))
    }
    if !tab.customJS.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
        scripts.append(WKUserScript(source: tab.customJS, injectionTime: .atDocumentEnd, forMainFrameOnly: false))
    }
    return scripts
}

@MainActor
private func mediaMuteScript(initiallyMuted: Bool) -> WKUserScript {
    let source = """
    (() => {
      const messageKey = "menubarx-media-muted";
      const originalStates = new Map();
      let muted = false;

      function mute(element) {
        if (!(element instanceof HTMLMediaElement)) return;
        if (!originalStates.has(element)) originalStates.set(element, element.muted);
        if (!element.muted) element.muted = true;
      }

      function muteMediaIn(node) {
        mute(node);
        node.querySelectorAll?.("audio, video").forEach(mute);
      }

      function keepMediaMuted(event) { mute(event.target); }
      const observer = new MutationObserver(records => {
        for (const record of records) record.addedNodes.forEach(muteMediaIn);
        for (const [element, original] of originalStates) {
          if (element.isConnected) continue;
          originalStates.delete(element);
          element.muted = original;
        }
      });

      function setMuted(value) {
        if (muted !== value) {
          muted = value;
          if (muted) {
            muteMediaIn(document);
            observer.observe(document, { childList: true, subtree: true });
            document.addEventListener("play", keepMediaMuted, true);
            document.addEventListener("volumechange", keepMediaMuted, true);
          } else {
            observer.disconnect();
            document.removeEventListener("play", keepMediaMuted, true);
            document.removeEventListener("volumechange", keepMediaMuted, true);
            for (const [element, original] of originalStates) element.muted = original;
            originalStates.clear();
          }
        }
        for (let i = 0; i < window.frames.length; i++) {
          window.frames[i].postMessage({ [messageKey]: muted }, "*");
        }
      }

      window.addEventListener("message", event => {
        const value = event.data?.[messageKey];
        if (window !== window.parent && event.source === window.parent && typeof value === "boolean") {
          setMuted(value);
        }
      });
      globalThis.menubarXSetMuted = setMuted;
      setMuted(\(initiallyMuted));
    })();
    """
    return WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: false, in: mediaContentWorld)
}

func faviconScript() -> String {
    """
    (() => {
      const links = Array.from(document.querySelectorAll("link[rel]"));
      for (const link of links) {
        const rel = (link.getAttribute("rel") || "").toLowerCase();
        if (rel.includes("icon")) return link.href || "";
      }
      return "";
    })()
    """
}

enum KeyCode {
    static let escape: UInt16 = 53
    static let backtick: UInt16 = 50
    static let minus: UInt16 = 27
    static let equal: UInt16 = 24
    static let zero: UInt16 = 29
    static let b: UInt16 = 11
    static let d: UInt16 = 2
    static let h: UInt16 = 4
    static let l: UInt16 = 37
    static let n: UInt16 = 45
    static let o: UInt16 = 31
    static let p: UInt16 = 35
    static let r: UInt16 = 15
    static let w: UInt16 = 13
}
