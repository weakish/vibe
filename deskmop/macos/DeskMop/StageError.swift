import ApplicationServices
import CoreGraphics
import DeskMopCore

enum StageError: Error, CustomStringConvertible {
    case noDisplay
    case modeUnavailable(DisplayMode)
    case display(CGError)
    case wallpaper(String)
    case missingDisplayBaseline
    case restoration(String)
    case pictureMissing(String)
    case accessibility
    case windowMissing
    case ax(AXError)

    var description: String {
        switch self {
        case .noDisplay:
            return "No display is available."
        case .modeUnavailable(let mode):
            return "\(mode.width)×\(mode.height) is not available on this display."
        case .display(let error):
            return "The display did not change (error \(error.rawValue))."
        case .wallpaper(let message):
            return message
        case .missingDisplayBaseline:
            return "Could not read the current display mode."
        case .restoration(let message):
            return message
        case .pictureMissing(let path):
            return "Picture not found: \(path)"
        case .accessibility:
            return "Allow Accessibility to place windows."
        case .windowMissing:
            return "That window is no longer open."
        case .ax(let error):
            return "The window did not move (error \(error.rawValue))."
        }
    }
}

func describe(_ error: Error) -> String {
    if let stage = error as? StageError {
        return stage.description
    }
    return error.localizedDescription
}
