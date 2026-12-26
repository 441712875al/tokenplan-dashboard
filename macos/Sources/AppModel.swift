import Foundation
import Combine
import AppKit

enum DashboardError: Error {
    case api(code: String, message: String)
    case network(String)
    case decoding(String)

    var code: String {
        if case .api(let code, _) = self { return code }
        return "UNKNOWN"
    }

    var message: String {
        switch self {
        case .api(_, let message): return message
        case .network(let message): return message
        case .decoding(let message): return message
        }
    }
}

@MainActor
final class AppModel: ObservableObject {
    static let dashboardURL = URL(string: "http://127.0.0.1:5178/")!
    private static let launchAgentLabel = "com.along.tokenplan-menubar"

    // Dedicated session for talking to the local server. Ephemeral + no proxy
    // avoids connection reuse races and system proxy interference on localhost,
    // which otherwise surface as sporadic NSURLErrorNetworkConnectionLost.
    static let localSession: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.connectionProxyDictionary = [:]
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.httpMaximumConnectionsPerHost = 1
        config.timeoutIntervalForRequest = 55
        return URLSession(configuration: config)
    }()

    @Published var overview: OverviewData?
    @Published var loading = false
    @Published var errorMessage: String?
    @Published var needsLogin = false
    @Published var lastUpdated: Date?
    @Published var autoStartEnabled: Bool = false
    /// false = menu bar shows remaining quota %, true = shows used quota %.
    @Published private(set) var showUsed: Bool = false

    var onChange: (() -> Void)?
    var onOpenSettings: (() -> Void)?

    private var timer: Timer?
    private var serverProcess: Process?
    private var lastServerLaunch = Date.distantPast

    init() {
        // Older builds stored a menu bar display mode; the menu bar is now a simple switch.
        UserDefaults.standard.removeObject(forKey: "TPMenuBarDisplayMode")
        showUsed = UserDefaults.standard.bool(forKey: "TPMenuBarShowUsed")
        autoStartEnabled = FileManager.default.fileExists(atPath: Self.launchAgentURL.path)
    }

    // MARK: Derived display values

    /// Menu bar label: remaining days + either remaining or used credit percentage.
    var menuBarTitle: String {
        guard let o = overview else { return "Token 看板" }
        let days = o.package.cycle.remainingDays
        if showUsed {
            let used = max(0, min(100, o.package.usedPercent))
            return "剩余 \(days)天 · 已用 \(Fmt.percent(used))"
        }
        return "剩余 \(days)天 · 余 \(Fmt.percent(remainingPercent(o.package)))"
    }

    // MARK: Lifecycle

    func start() {
        let t = Timer(timeInterval: 60, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.refresh(force: false) }
        }
        RunLoop.main.add(t, forMode: .common)
        timer = t
        refresh(force: false)
    }

    func stop() {
        timer?.invalidate()
        timer = nil
    }

    // MARK: Networking

    private var pendingForceRefresh = false

    func refresh(force: Bool) {
        if loading {
            if force { pendingForceRefresh = true }
            return
        }
        loading = true
        onChange?()
        Task { @MainActor in
            do {
                let data = try await self.fetchOverview(force: force)
                self.overview = data
                self.needsLogin = false
                self.errorMessage = nil
                self.lastUpdated = Date()
            } catch let err as DashboardError {
                if err.code == "NO_AUTH" || err.code == "AUTH_EXPIRED" {
                    self.needsLogin = true
                }
                self.errorMessage = err.message
            } catch {
                self.errorMessage = "刷新失败：" + error.localizedDescription
            }
            self.loading = false
            self.onChange?()
            if self.pendingForceRefresh {
                self.pendingForceRefresh = false
                self.refresh(force: true)
            }
        }
    }

    private func fetchOverview(force: Bool) async throws -> OverviewData {
        do {
            return try await requestOverview(force: force)
        } catch let err as DashboardError {
            if case .network = err {
                // The local dashboard server may not be running (e.g. after a reboot).
                await ensureServerRunning()
                return try await requestOverview(force: force)
            }
            throw err
        }
    }

    private func requestOverview(force: Bool) async throws -> OverviewData {
        var components = URLComponents(url: Self.dashboardURL.appendingPathComponent("api/overview"), resolvingAgainstBaseURL: false)!
        if force { components.queryItems = [URLQueryItem(name: "force", value: "1")] }
        var req = URLRequest(url: components.url!)
        req.timeoutInterval = 35
        req.cachePolicy = .reloadIgnoringLocalCacheData
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await Self.localSession.data(for: req)
        } catch {
            throw DashboardError.network("无法连接本机看板服务（\(error.localizedDescription)）")
        }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        let decoded: OverviewResponse
        do {
            decoded = try JSONDecoder().decode(OverviewResponse.self, from: data)
        } catch {
            if status == 0 || status >= 500 {
                throw DashboardError.network("看板服务返回了异常响应（HTTP \(status)）")
            }
            throw DashboardError.decoding("数据解析失败：\(error.localizedDescription)")
        }
        if status == 200, decoded.ok, let overview = decoded.data {
            return overview
        }
        if let apiError = decoded.error {
            throw DashboardError.api(code: apiError.code, message: apiError.message)
        }
        throw DashboardError.network("看板服务返回错误（HTTP \(status)）")
    }

    // MARK: Local server bootstrap

    private var projectDir: String? {
        if let configured = Bundle.main.object(forInfoDictionaryKey: "TPProjectDir") as? String, !configured.isEmpty {
            return configured
        }
        if let env = ProcessInfo.processInfo.environment["TP_PROJECT_DIR"], !env.isEmpty { return env }
        return nil
    }

    private func healthOK() async -> Bool {
        var req = URLRequest(url: Self.dashboardURL.appendingPathComponent("api/health"))
        req.timeoutInterval = 1.5
        req.cachePolicy = .reloadIgnoringLocalCacheData
        do {
            let (_, response) = try await Self.localSession.data(for: req)
            return (response as? HTTPURLResponse)?.statusCode == 200
        } catch {
            return false
        }
    }

    private func findNode() -> String? {
        let env = ProcessInfo.processInfo.environment
        var candidates: [String] = []
        if let custom = env["TP_NODE_PATH"], !custom.isEmpty { candidates.append(custom) }
        candidates.append(contentsOf: [
            "/usr/local/bin/node",
            "/opt/homebrew/bin/node",
            "/usr/bin/node"
        ])
        return candidates.first { FileManager.default.isExecutableFile(atPath: $0) }
    }

    private func ensureServerRunning() async {
        if await healthOK() { return }
        if Date().timeIntervalSince(lastServerLaunch) < 8 { return }
        lastServerLaunch = Date()
        guard let dir = projectDir else { return }
        let serverPath = (dir as NSString).appendingPathComponent("server.js")
        guard FileManager.default.fileExists(atPath: serverPath), let node = findNode() else { return }

        let dataDir = (dir as NSString).appendingPathComponent("data")
        try? FileManager.default.createDirectory(atPath: dataDir, withIntermediateDirectories: true)
        let logPath = (dataDir as NSString).appendingPathComponent("server.log")
        if !FileManager.default.fileExists(atPath: logPath) {
            FileManager.default.createFile(atPath: logPath, contents: nil)
        }

        let p = Process()
        p.executableURL = URL(fileURLWithPath: node)
        p.arguments = ["server.js"]
        p.currentDirectoryURL = URL(fileURLWithPath: dir)
        var env = ProcessInfo.processInfo.environment
        env["PATH"] = "/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin:" + (env["PATH"] ?? "")
        p.environment = env
        if let fh = try? FileHandle(forWritingTo: URL(fileURLWithPath: logPath)) {
            fh.seekToEndOfFile()
            p.standardOutput = fh
            p.standardError = fh
        }
        p.standardInput = FileHandle.nullDevice
        do {
            try p.run()
            serverProcess = p
        } catch {
            return
        }
        for _ in 0..<20 {
            try? await Task.sleep(nanoseconds: 350_000_000)
            if await healthOK() { return }
        }
    }

    // MARK: Actions

    func openDashboard() {
        NSWorkspace.shared.open(Self.dashboardURL)
    }

    func openSettings() {
        onOpenSettings?()
    }

    func setShowUsed(_ on: Bool) {
        guard showUsed != on else { return }
        showUsed = on
        UserDefaults.standard.set(on, forKey: "TPMenuBarShowUsed")
        onChange?()
    }

    // MARK: Auto start (LaunchAgent)

    private static var launchAgentURL: URL {
        FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/LaunchAgents")
            .appendingPathComponent("\(launchAgentLabel).plist")
    }

    func setAutoStart(_ enabled: Bool) {
        let url = Self.launchAgentURL
        if enabled {
            let dir = url.deletingLastPathComponent()
            try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            let exe = Bundle.main.executablePath ?? ""
            let plist: [String: Any] = [
                "Label": Self.launchAgentLabel,
                "ProgramArguments": [exe],
                "RunAtLoad": true,
                "KeepAlive": false,
                "ProcessType": "Interactive",
                "LimitLoadToSessionType": "Aqua"
            ]
            if let data = try? PropertyListSerialization.data(fromPropertyList: plist, format: .xml, options: 0) {
                try? data.write(to: url, options: .atomic)
            }
        } else {
            try? FileManager.default.removeItem(at: url)
            let cmd = Process()
            cmd.executableURL = URL(fileURLWithPath: "/bin/launchctl")
            cmd.arguments = ["bootout", "gui/\(getuid())/\(Self.launchAgentLabel)"]
            cmd.standardOutput = FileHandle.nullDevice
            cmd.standardError = FileHandle.nullDevice
            try? cmd.run()
        }
        autoStartEnabled = FileManager.default.fileExists(atPath: url.path)
    }
}
