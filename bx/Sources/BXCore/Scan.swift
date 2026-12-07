import Foundation

public struct WorkspaceScan: Equatable, Sendable {
    public var tree: FileSnapshot
    public var projectRuleFiles: [RuleFile]
    public var selfProtectedDirectories: [String]
    public var otherUserHomes: [String]
    public var volumesPresent: Bool
}

private let skippedWalkNames: Set<String> = [
    "node_modules", ".git", "Library", "Applications", ".Trash", ".cache", ".npm",
    ".pnpm-store", ".yarn", ".cargo", ".rustup", ".gradle", ".gem", ".m2", ".nvm",
    ".bun", ".deno", "DerivedData", "Pods",
]

public func scanWorkspace(home: String, workDirectories: [String], usersRoot: String = "/Users") -> WorkspaceScan {
    let home = normalizePath(home)
    var directories: Set<String> = []
    var files: Set<String> = []
    var ruleFiles: [RuleFile] = []
    var selfProtected: Set<String> = []
    var visited: Set<String> = []

    func record(_ path: String, directory: Bool) {
        let path = normalizePath(path)
        if directory { directories.insert(path) } else { files.insert(path) }
    }

    record(home, directory: true)
    if let children = try? FileManager.default.contentsOfDirectory(atPath: home) {
        for name in children {
            record(joinPath(home, name), directory: isDirectory(joinPath(home, name)))
        }
    }

    let library = joinPath(home, "Library")
    recordChildren(of: library, directories: &directories, files: &files)
    for folder in ["Containers", "Group Containers", "Application Support", "Preferences"] {
        recordChildren(of: joinPath(library, folder), directories: &directories, files: &files)
    }
    for name in protectedDotDirectories where !name.contains("/") {
        recordChildren(of: joinPath(home, name), directories: &directories, files: &files)
    }

    for work in workDirectories.map(normalizePath) {
        addAncestors(of: work, directories: &directories, files: &files)
        var ancestor = work
        while ancestor != "/" {
            let parent = parentPath(ancestor)
            if isSelfProtected(parent) { selfProtected.insert(parent) }
            ancestor = parent
        }
        walkProject(
            work,
            directories: &directories,
            files: &files,
            ruleFiles: &ruleFiles,
            selfProtected: &selfProtected,
            visited: &visited
        )
    }
    ruleFiles.sort {
        let depth = $0.baseDirectory.split(separator: "/").count
        let otherDepth = $1.baseDirectory.split(separator: "/").count
        return depth == otherDepth ? $0.label < $1.label : depth < otherDepth
    }

    var otherUsers: [String] = []
    if let names = try? FileManager.default.contentsOfDirectory(atPath: usersRoot) {
        for name in names where name != "Shared" && name != "." && name != ".." {
            let path = joinPath(usersRoot, name)
            guard path != home, isDirectory(path) else { continue }
            otherUsers.append(path)
            record(path, directory: true)
        }
    }

    return WorkspaceScan(
        tree: FileSnapshot(directories: directories, files: files),
        projectRuleFiles: ruleFiles,
        selfProtectedDirectories: selfProtected.sorted(),
        otherUserHomes: otherUsers.sorted(),
        volumesPresent: FileManager.default.fileExists(atPath: "/Volumes")
    )
}

private func recordChildren(of directory: String, directories: inout Set<String>, files: inout Set<String>) {
    let directory = normalizePath(directory)
    guard isDirectory(directory) else { return }
    directories.insert(directory)
    guard let names = try? FileManager.default.contentsOfDirectory(atPath: directory) else { return }
    for name in names {
        let path = joinPath(directory, name)
        if isDirectory(path) { directories.insert(path) } else { files.insert(path) }
    }
}

private func addAncestors(of path: String, directories: inout Set<String>, files: inout Set<String>) {
    var cursor = normalizePath(path)
    while cursor != "/" {
        if isDirectory(cursor) { directories.insert(cursor) }
        let parent = parentPath(cursor)
        if parent == cursor { break }
        recordChildren(of: parent, directories: &directories, files: &files)
        if parent == "/" { break }
        cursor = parent
    }
}

private func walkProject(
    _ directory: String,
    directories: inout Set<String>,
    files: inout Set<String>,
    ruleFiles: inout [RuleFile],
    selfProtected: inout Set<String>,
    visited: inout Set<String>
) {
    let directory = normalizePath(directory)
    guard isDirectory(directory), visited.insert(directory).inserted else { return }
    directories.insert(directory)
    let protect = joinPath(directory, ".bxprotect")
    let ignore = joinPath(directory, ".bxignore")
    var text = ""
    if FileManager.default.fileExists(atPath: ignore), let data = FileManager.default.contents(atPath: ignore) {
        text = String(decoding: data, as: UTF8.self)
        files.insert(ignore)
    }
    let hasMarker = FileManager.default.fileExists(atPath: protect)
    if hasMarker { files.insert(protect) }
    let protects = hasMarker || ruleTextSelfProtects(text)
    if protects { selfProtected.insert(directory) }
    if !text.isEmpty {
        ruleFiles.append(
            RuleFile(
                label: ignore,
                text: text,
                baseDirectory: directory,
                canOpenOutsideProject: false,
                canPassEnvironment: false,
                projectDirectory: directory,
                homeAndProjects: false
            )
        )
    }
    if protects { return }
    guard let names = try? FileManager.default.contentsOfDirectory(atPath: directory) else { return }
    for name in names {
        let path = joinPath(directory, name)
        if isDirectory(path) {
            directories.insert(path)
            if name.hasPrefix(".") || skippedWalkNames.contains(name) { continue }
            walkProject(path, directories: &directories, files: &files, ruleFiles: &ruleFiles, selfProtected: &selfProtected, visited: &visited)
        } else {
            files.insert(path)
        }
    }
}

private func isSelfProtected(_ directory: String) -> Bool {
    FileManager.default.fileExists(atPath: joinPath(directory, ".bxprotect"))
        || ruleTextSelfProtects(readTextFile(joinPath(directory, ".bxignore")))
}

private func isDirectory(_ path: String) -> Bool {
    var isDir: ObjCBool = false
    let exists = FileManager.default.fileExists(atPath: path, isDirectory: &isDir)
    if !exists { return false }
    if isSymlink(path) { return false }
    return isDir.boolValue
}

private func isSymlink(_ path: String) -> Bool {
    let values = try? URL(fileURLWithPath: path).resourceValues(forKeys: [.isSymbolicLinkKey])
    return values?.isSymbolicLink == true
}

public func readTextFile(_ path: String) -> String {
    guard let data = FileManager.default.contents(atPath: path) else { return "" }
    return String(decoding: data, as: UTF8.self)
}

public func writeTextFile(_ path: String, _ text: String) throws {
    let directory = parentPath(path)
    try FileManager.default.createDirectory(atPath: directory, withIntermediateDirectories: true)
    try Data(text.utf8).write(to: URL(fileURLWithPath: path), options: .atomic)
    try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: path)
}
