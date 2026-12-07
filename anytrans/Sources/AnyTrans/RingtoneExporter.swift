import AnyTransCore
import AVFoundation
import Foundation

enum RingtoneExporter {
    static func export(input: URL, output: URL, start: Double, duration: Double) async throws {
        try validateRingtone(start: start, duration: duration)
        let asset = AVURLAsset(url: input)
        guard let session = AVAssetExportSession(asset: asset, presetName: AVAssetExportPresetAppleM4A) else {
            throw AnyTransError(message: "this audio file cannot be encoded")
        }
        let temporary = output.deletingLastPathComponent().appendingPathComponent(UUID().uuidString + ".m4a")
        try FileManager.default.createDirectory(
            at: output.deletingLastPathComponent(), withIntermediateDirectories: true
        )
        session.outputURL = temporary
        session.outputFileType = .m4a
        session.timeRange = CMTimeRange(
            start: CMTime(seconds: start, preferredTimescale: 600),
            duration: CMTime(seconds: duration, preferredTimescale: 600)
        )
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            session.exportAsynchronously {
                if session.status == .completed {
                    continuation.resume()
                } else {
                    try? FileManager.default.removeItem(at: temporary)
                    let message = session.error?.localizedDescription ?? "could not make the ringtone"
                    continuation.resume(throwing: AnyTransError(message: message))
                }
            }
        }
        if FileManager.default.fileExists(atPath: output.path) {
            try FileManager.default.removeItem(at: output)
        }
        try FileManager.default.moveItem(at: temporary, to: output)
    }
}
