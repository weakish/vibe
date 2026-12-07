import Dispatch
import Foundation

public struct ExternalCommand: Equatable, Sendable {
    public var executable: String
    public var arguments: [String]

    public init(executable: String, arguments: [String]) {
        self.executable = executable
        self.arguments = arguments
    }
}

public enum ImageFormat: String, Codable, CaseIterable, Sendable {
    case jpeg
    case png

    public var fileExtension: String { self == .jpeg ? "jpg" : "png" }
    public var sipsFormat: String { rawValue }
}

public enum ImageTool: String, Sendable {
    case sips
    case magick
}

public enum ToolLookup {
    public static func find(_ name: String, path: String? = nil) -> String? {
        if name.contains("/") {
            return FileManager.default.isExecutableFile(atPath: name) ? name : nil
        }
        let search = path ?? ProcessInfo.processInfo.environment["PATH"] ?? "/usr/bin:/bin"
        for directory in search.split(separator: ":") {
            let candidate = URL(fileURLWithPath: String(directory)).appendingPathComponent(name).path
            if FileManager.default.isExecutableFile(atPath: candidate) {
                return candidate
            }
        }
        return nil
    }
}

public func imageConvertCommand(tool: ImageTool, input: String, output: String, format: ImageFormat) -> ExternalCommand {
    switch tool {
    case .sips:
        return ExternalCommand(
            executable: ToolLookup.find("sips") ?? "sips",
            arguments: ["-s", "format", format.sipsFormat, input, "--out", output]
        )
    case .magick:
        return ExternalCommand(
            executable: ToolLookup.find("magick") ?? "magick",
            arguments: [input, output]
        )
    }
}

public func defaultImageTool() -> ImageTool? {
    if ToolLookup.find("sips") != nil { return .sips }
    if ToolLookup.find("magick") != nil { return .magick }
    return nil
}

public protocol ImageTranscoder: Sendable {
    func convert(input: URL, output: URL, format: ImageFormat) throws
}

public struct CommandImageTranscoder: ImageTranscoder {
    public var tool: ImageTool

    public init(tool: ImageTool) {
        self.tool = tool
    }

    public func convert(input: URL, output: URL, format: ImageFormat) throws {
        let command = imageConvertCommand(
            tool: tool, input: input.path, output: output.path, format: format
        )
        _ = try runCommand(command)
    }
}

public func convertImages(
    in library: URL,
    items: [MediaItem],
    format: ImageFormat,
    transcoder: any ImageTranscoder
) -> TransferReport {
    var report = TransferReport()
    for item in items {
        let ext = fileExtension(item.name)
        guard item.category == .photos, isConvertiblePhotoExtension(ext) else { continue }
        do {
            let source = try PathSafety.resolve(root: library, relativePath: item.relativePath)
            let stem = source.deletingPathExtension().lastPathComponent
            let folder = source.deletingLastPathComponent()
            let outputName = "\(stem).\(format.fileExtension)"
            let sourceHash = try SHA256.hex(ofFile: source)
            guard let output = try Transfer.place(
                name: outputName, in: folder, sourceHash: sourceHash, clash: .rename
            ) else {
                report.skipped += 1
                continue
            }
            try transcoder.convert(input: source, output: output, format: format)
            report.converted += 1
        } catch {
            report.failures.append("\(item.relativePath): \(error)")
        }
    }
    return report
}

public func validateRingtone(start: Double, duration: Double) throws {
    if !start.isFinite || start < 0 {
        throw AnyTransError(message: "start must be zero or later")
    }
    if !duration.isFinite || duration <= 0 {
        throw AnyTransError(message: "duration must be longer than zero")
    }
    if duration > 30 {
        throw AnyTransError(message: "a ringtone can be at most 30 seconds")
    }
}

public func ffmpegRingtoneCommand(
    ffmpeg: String,
    input: String,
    output: String,
    start: Double,
    duration: Double
) throws -> ExternalCommand {
    try validateRingtone(start: start, duration: duration)
    return ExternalCommand(
        executable: ffmpeg,
        arguments: [
            "-y",
            "-ss", String(format: "%.3f", start),
            "-t", String(format: "%.3f", duration),
            "-i", input,
            "-vn",
            "-c:a", "aac",
            "-b:a", "128k",
            output,
        ]
    )
}

@discardableResult
public func runCommand(_ command: ExternalCommand) throws -> String {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: command.executable)
    process.arguments = command.arguments
    let output = Pipe()
    let error = Pipe()
    process.standardOutput = output
    process.standardError = error
    try process.run()
    let stderrBox = DataBox()
    let group = DispatchGroup()
    group.enter()
    DispatchQueue.global().async {
        stderrBox.data = error.fileHandleForReading.readDataToEndOfFile()
        group.leave()
    }
    let stdoutData = output.fileHandleForReading.readDataToEndOfFile()
    group.wait()
    process.waitUntilExit()
    let stdout = String(data: stdoutData, encoding: .utf8) ?? ""
    let stderr = String(data: stderrBox.data, encoding: .utf8) ?? ""
    if process.terminationStatus != 0 {
        let message = stderr.trimmingCharacters(in: .whitespacesAndNewlines)
        throw AnyTransError(
            message: message.isEmpty ? "command failed (\(process.terminationStatus))" : message
        )
    }
    return stdout
}

private final class DataBox: @unchecked Sendable {
    var data = Data()
}
