import Foundation
import SwiftUI
import AppKit

// MARK: - API response models

struct CredentialActiveInfo: Decodable {
    let authMode: String?
    let authSource: String?
    let fallbackFrom: String?
    let identityType: String?
}

struct CredentialStatusResponse: Decodable {
    let ok: Bool
    let mode: String?
    let region: String?
    let envConfigured: Bool?
    let fileConfigured: Bool?
    let fileSavedAt: String?
    let cookieConfigured: Bool?
    let cookieSavedAt: String?
    let akskSource: String?
    let secretIdMasked: String?
    let filePreferredOverEnv: Bool?
    let preferred: String?
    let sessions: [String]?
    let active: CredentialActiveInfo?
}

struct CredentialErrorInfo: Decodable {
    let code: String?
    let message: String?
}

struct CredentialTestResponse: Decodable {
    let ok: Bool
    let accountId: String?
    let identityType: String?
    let productType: String?
    let packageStatus: String?
    let totalCredits: String?
    let totalUsed: String?
    let expireTime: String?
    let rootWarning: Bool?
    let identityWarning: String?
    let error: CredentialErrorInfo?
    let warning: String?
}

struct ImportShellResponse: Decodable {
    let ok: Bool
    let secretId: String?
    let secretKey: String?
    let token: String?
    let source: String?
    let error: CredentialErrorInfo?
}

struct SaveCredentialResponse: Decodable {
    let ok: Bool
    let saved: Bool?
    let savedAt: String?
    let test: CredentialTestResponse?
    let warning: String?
    let error: CredentialErrorInfo?
}

struct SimpleCredentialResponse: Decodable {
    let ok: Bool
    let removed: Bool?
    let error: CredentialErrorInfo?
}

// MARK: - Settings view model

@MainActor
final class CredentialSettingsModel: ObservableObject {
    @Published var status: CredentialStatusResponse?
    @Published var secretId: String = ""
    @Published var secretKey: String = ""
    @Published var busyAction: String?
    @Published var successMessage: String?
    @Published var errorMessage: String?
    @Published var noticeMessage: String?
    @Published var testResult: CredentialTestResponse?
    @Published var sessionToken: String = ""

    let mainModel: AppModel

    init(mainModel: AppModel) {
        self.mainModel = mainModel
    }

    var isBusy: Bool { busyAction != nil }

    private func endpoint(_ path: String) -> URL {
        AppModel.dashboardURL.appendingPathComponent(path)
    }

    private func send(_ path: String, method: String = "POST", body: [String: Any]? = nil, retries: Int = 0) async throws -> Data {
        var attempt = 0
        while true {
            do {
                var req = URLRequest(url: endpoint(path))
                req.httpMethod = method
                // Server credential tests can take up to ~40s (two sequential 20s calls).
                req.timeoutInterval = 55
                req.cachePolicy = .reloadIgnoringLocalCacheData
                if let body = body {
                    req.setValue("application/json", forHTTPHeaderField: "Content-Type")
                    req.httpBody = try JSONSerialization.data(withJSONObject: body)
                }
                let (data, _) = try await AppModel.localSession.data(for: req)
                return data
            } catch let error as URLError where attempt < retries &&
                        (error.code == .networkConnectionLost || error.code == .cannotConnectToHost) {
                // Local connection was dropped/reset; retry idempotent requests once.
                attempt += 1
                try? await Task.sleep(nanoseconds: 300_000_000)
            }
        }
    }

    private func fetchStatus() async throws -> CredentialStatusResponse {
        let data = try await send("api/credentials/status", method: "GET", retries: 1)
        return try JSONDecoder().decode(CredentialStatusResponse.self, from: data)
    }

    private func networkMessage(_ error: Error) -> String {
        "无法连接本机看板服务（\(error.localizedDescription)）。请确认端口 5178 的服务正在运行。"
    }

    private static func maskSecretId(_ id: String) -> String {
        let s = id.trimmingCharacters(in: .whitespacesAndNewlines)
        if s.isEmpty { return "" }
        if s.count <= 8 { return String(s.prefix(2)) + "••••" }
        return String(s.prefix(4)) + "••••••" + String(s.suffix(4))
    }

    func clearMessages() {
        successMessage = nil
        errorMessage = nil
        noticeMessage = nil
    }

    func loadStatus(silent: Bool = true) {
        Task { @MainActor in
            do {
                self.status = try await self.fetchStatus()
            } catch {
                if !silent { self.errorMessage = self.networkMessage(error) }
            }
        }
    }

    func importFromShell() {
        guard !isBusy else { return }
        busyAction = "import"
        clearMessages()
        Task { @MainActor in
            defer { self.busyAction = nil }
            do {
                let data = try await self.send("api/credentials/import-shell", body: [:], retries: 1)
                let decoded = try JSONDecoder().decode(ImportShellResponse.self, from: data)
                if decoded.ok, let id = decoded.secretId, let key = decoded.secretKey, !id.isEmpty, !key.isEmpty {
                    self.secretId = id
                    self.secretKey = key
                    self.sessionToken = decoded.token ?? ""
                    self.testResult = nil
                    self.successMessage = "已从 ~/.zshrc 读取当前密钥，请点击“测试连接”确认，再点“保存并启用”。"
                } else {
                    self.errorMessage = decoded.error?.message ?? "未能从 ~/.zshrc 读取 SECRET_ID / SECRET_KEY，请手动粘贴。"
                }
            } catch {
                self.errorMessage = self.networkMessage(error)
            }
        }
    }

    func testConnection() {
        guard !isBusy else { return }
        clearMessages()
        let id = secretId.trimmingCharacters(in: .whitespacesAndNewlines)
        let key = secretKey.trimmingCharacters(in: .whitespacesAndNewlines)
        if id.isEmpty != key.isEmpty {
            errorMessage = "请同时填写 SecretId 和 SecretKey（或都留空以测试已保存的凭证）。"
            return
        }
        busyAction = "test"
        var payload: [String: Any] = [:]
        if !id.isEmpty && !key.isEmpty {
            payload["secretId"] = id
            payload["secretKey"] = key
            let token = sessionToken.trimmingCharacters(in: .whitespacesAndNewlines)
            if !token.isEmpty { payload["token"] = token }
        }
        Task { @MainActor in
            defer { self.busyAction = nil }
            do {
                let data = try await self.send("api/credentials/test", body: payload, retries: 1)
                let decoded = try JSONDecoder().decode(CredentialTestResponse.self, from: data)
                if decoded.ok {
                    self.testResult = decoded
                    self.successMessage = (id.isEmpty && key.isEmpty) ? "连接成功，已保存的凭证可用。" : "连接成功，凭证可用。"
                } else {
                    self.testResult = nil
                    self.errorMessage = decoded.error?.message ?? "验证失败"
                }
            } catch {
                self.testResult = nil
                self.errorMessage = self.networkMessage(error)
            }
        }
    }

    func save() {
        guard !isBusy else { return }
        let id = secretId.trimmingCharacters(in: .whitespacesAndNewlines)
        let key = secretKey.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !id.isEmpty, !key.isEmpty else {
            errorMessage = "请先填写或从 ~/.zshrc 读取 SecretId 和 SecretKey。"
            return
        }
        busyAction = "save"
        clearMessages()
        let previousSavedAt = status?.fileSavedAt ?? ""
        let token = sessionToken.trimmingCharacters(in: .whitespacesAndNewlines)
        Task { @MainActor in
            defer { self.busyAction = nil }
            do {
                var body: [String: Any] = ["secretId": id, "secretKey": key]
                if !token.isEmpty { body["token"] = token }
                let data = try await self.send("api/credentials/save", body: body)
                let decoded = try JSONDecoder().decode(SaveCredentialResponse.self, from: data)
                if decoded.ok {
                    self.testResult = decoded.test
                    self.noticeMessage = decoded.warning
                    self.successMessage = "已保存到 data/credentials.json（权限 600）并启用。"
                    self.secretKey = ""
                    self.secretId = ""
                    self.sessionToken = ""
                    self.mainModel.refresh(force: true)
                    self.loadStatus()
                } else {
                    self.errorMessage = decoded.error?.message ?? "保存失败"
                }
            } catch {
                // Saving is not auto-retried; if the response was lost after the
                // server wrote the file, verify status and treat it as success.
                if let st = try? await self.fetchStatus(),
                   st.fileConfigured == true,
                   st.secretIdMasked == Self.maskSecretId(id),
                   let savedAt = st.fileSavedAt, !savedAt.isEmpty, savedAt != previousSavedAt {
                    self.status = st
                    self.noticeMessage = "保存请求的连接短暂中断，但已确认凭证写入并生效。"
                    self.successMessage = "已保存到 data/credentials.json（权限 600）并启用。"
                    self.secretKey = ""
                    self.secretId = ""
                    self.sessionToken = ""
                    self.mainModel.refresh(force: true)
                    self.loadStatus()
                    return
                }
                self.errorMessage = self.networkMessage(error)
            }
        }
    }

    func deleteSaved() {
        guard !isBusy else { return }
        busyAction = "delete"
        clearMessages()
        Task { @MainActor in
            defer { self.busyAction = nil }
            do {
                let data = try await self.send("api/credentials/delete", body: [:], retries: 1)
                let decoded = try JSONDecoder().decode(SimpleCredentialResponse.self, from: data)
                if decoded.ok {
                    self.testResult = nil
                    self.successMessage = decoded.removed == true
                        ? "已删除本机保存的 AK/SK，后续将使用环境变量或控制台登录态。"
                        : "本机没有保存的 AK/SK。"
                    self.mainModel.refresh(force: true)
                    self.loadStatus()
                } else {
                    self.errorMessage = decoded.error?.message ?? "删除失败"
                }
            } catch {
                self.errorMessage = self.networkMessage(error)
            }
        }
    }
}

// MARK: - Settings window view

struct CredentialSettingsView: View {
    @ObservedObject var model: CredentialSettingsModel
    @ObservedObject var mainModel: AppModel
    @State private var showDeleteConfirm = false

    private var activeModeText: String {
        if let o = mainModel.overview {
            return o.authMode == "aksk" ? "AK/SK 持久密钥" : "控制台登录态"
        }
        if let active = model.status?.active, let mode = active.authMode, !mode.isEmpty {
            return mode == "aksk" ? "AK/SK 持久密钥" : "控制台登录态"
        }
        return "尚未加载"
    }

    private var fallbackText: String? {
        if let from = mainModel.overview?.fallbackFrom, !from.isEmpty { return "AK/SK 不可用，已回退" }
        if let from = model.status?.active?.fallbackFrom, !from.isEmpty { return "AK/SK 不可用，已回退" }
        return nil
    }

    private var sourceText: String {
        if let status = model.status {
            if status.envConfigured == true && status.fileConfigured == true {
                return "环境变量（优先）"
            }
            if status.envConfigured == true { return "环境变量" }
            if status.fileConfigured == true { return "本机保存" }
            return "未配置"
        }
        return "读取中…"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            header
            statusCard
            infoBox
            formCard
            if let err = model.errorMessage { messageBox(err, tone: .critical, icon: "exclamationmark.triangle.fill") }
            if let ok = model.successMessage { messageBox(ok, tone: .good, icon: "checkmark.circle.fill") }
            if let test = model.testResult { testCard(test) }
            if let notice = model.noticeMessage { messageBox(notice, tone: .warning, icon: "exclamationmark.triangle.fill") }
            securityNote
        }
        .padding(20)
        .frame(width: 500, alignment: .topLeading)
        .background(Color.tpPage)
        .fixedSize(horizontal: false, vertical: true)
        .alert("删除已保存的 AK/SK？", isPresented: $showDeleteConfirm) {
            Button("取消", role: .cancel) {}
            Button("删除", role: .destructive) { model.deleteSaved() }
        } message: {
            Text("删除后将回退到环境变量或控制台登录态。")
        }
    }

    // MARK: Header

    private var header: some View {
        HStack(spacing: 11) {
            ZStack {
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .fill(LinearGradient(colors: [.tpBrandA, .tpBrandB], startPoint: .topLeading, endPoint: .bottomTrailing))
                Image(systemName: "key.fill")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(.white)
            }
            .frame(width: 36, height: 36)
            VStack(alignment: .leading, spacing: 1) {
                Text("凭证设置")
                    .font(.system(size: 17, weight: .semibold))
                Text("AK/SK 持久密钥 · 腾讯云 API（TC3 签名）")
                    .font(.system(size: 11.5))
                    .foregroundStyle(.secondary)
            }
            Spacer()
            Button {
                model.loadStatus(silent: false)
            } label: {
                Image(systemName: "arrow.clockwise")
                    .font(.system(size: 12, weight: .medium))
            }
            .buttonStyle(.bordered)
            .controlSize(.small)
            .help("刷新状态")
        }
    }

    // MARK: Current status

    private var statusCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text("当前数据凭证")
                    .font(.system(size: 11.5))
                    .foregroundStyle(.secondary)
                Text(activeModeText)
                    .font(.system(size: 13, weight: .semibold))
                if let fb = fallbackText {
                    Text(fb)
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(Color.tpCriticalText)
                }
                Spacer()
                if let masked = model.status?.secretIdMasked, !masked.isEmpty {
                    Text(masked)
                        .font(.system(size: 11, design: .monospaced))
                        .foregroundStyle(.secondary)
                }
            }

            HStack(alignment: .top, spacing: 0) {
                statusCell("AK/SK 来源", sourceText)
                divider
                statusCell("环境变量", model.status?.envConfigured == true ? "已设置" : "未设置")
                divider
                statusCell("本机保存", model.status?.fileConfigured == true ? "已保存" : "未保存")
                divider
                statusCell("控制台登录态", model.status?.cookieConfigured == true ? "已保存" : "无")
            }

            if model.status?.filePreferredOverEnv == true {
                Text("已保存的本机凭证优先于环境变量中的 SECRET_ID / SECRET_KEY；如需改用环境变量，可在下方删除已保存的凭证。")
                    .font(.system(size: 11))
                    .foregroundStyle(Color.tpWarningText)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .tpCard()
    }

    private func statusCell(_ label: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label).font(.system(size: 10.5)).foregroundStyle(.secondary)
            Text(value)
                .font(.system(size: 12, weight: .medium))
                .lineLimit(1)
                .minimumScaleFactor(0.85)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var divider: some View {
        Rectangle().fill(Color.tpBorder).frame(width: 1, height: 26).padding(.horizontal, 8)
    }

    // MARK: Info

    private var infoBox: some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: "info.circle.fill")
                .font(.system(size: 12))
                .foregroundStyle(Color.tpBlue)
                .padding(.top, 1)
            Text("菜单栏 App 和它启动的本地服务不会继承 ~/.zshrc 里的环境变量。如果你已在终端配置好 SECRET_ID / SECRET_KEY，可以点“从 ~/.zshrc 读取”，测试后保存。密钥只写入本机 data/credentials.json（权限 600，不提交 Git），之后开机自动启动也能直接使用。")
                .font(.system(size: 11.5))
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(12)
        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Color.tpCardSoft))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Color.tpBorder, lineWidth: 1))
    }

    // MARK: Form

    private var formCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("配置 AK/SK")
                .font(.system(size: 13, weight: .semibold))

            VStack(alignment: .leading, spacing: 4) {
                Text("SecretId").font(.system(size: 11)).foregroundStyle(.secondary)
                TextField("粘贴 SecretId，例如 AKID…", text: $model.secretId)
                    .textFieldStyle(.roundedBorder)
                    .font(.system(size: 12.5, design: .monospaced))
                    .disabled(model.isBusy)
            }
            VStack(alignment: .leading, spacing: 4) {
                Text("SecretKey").font(.system(size: 11)).foregroundStyle(.secondary)
                SecureField("粘贴 SecretKey（不会回显）", text: $model.secretKey)
                    .textFieldStyle(.roundedBorder)
                    .font(.system(size: 12.5, design: .monospaced))
                    .disabled(model.isBusy)
            }

            HStack(spacing: 8) {
                Button {
                    model.importFromShell()
                } label: {
                    Label("从 ~/.zshrc 读取", systemImage: "terminal")
                        .font(.system(size: 12, weight: .medium))
                }
                .buttonStyle(.bordered)
                .controlSize(.regular)
                .disabled(model.isBusy)

                Spacer(minLength: 4)

                if model.isBusy {
                    ProgressView().controlSize(.small).scaleEffect(0.8)
                }

                Button {
                    model.testConnection()
                } label: {
                    Text("测试连接").font(.system(size: 12, weight: .medium))
                }
                .buttonStyle(.bordered)
                .controlSize(.regular)
                .disabled(model.isBusy)

                Button {
                    model.save()
                } label: {
                    Text("保存并启用").font(.system(size: 12, weight: .semibold))
                }
                .buttonStyle(.borderedProminent)
                .tint(Color.tpBlueDeep)
                .controlSize(.regular)
                .disabled(model.isBusy || model.secretId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || model.secretKey.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }

            if model.status?.fileConfigured == true {
                HStack {
                    Text("本机已保存密钥，新保存会覆盖旧文件。")
                        .font(.system(size: 11))
                        .foregroundStyle(.secondary)
                    Spacer()
                    Button(role: .destructive) {
                        showDeleteConfirm = true
                    } label: {
                        Label("删除已保存的 AK/SK", systemImage: "trash")
                            .font(.system(size: 11.5))
                    }
                    .buttonStyle(.plain)
                    .foregroundStyle(Color.tpCriticalText)
                    .disabled(model.isBusy)
                }
            }
        }
        .tpCard()
    }

    // MARK: Feedback

    private func messageBox(_ text: String, tone: StatusCopy.Tone, icon: String) -> some View {
        HStack(alignment: .top, spacing: 7) {
            Image(systemName: icon)
                .font(.system(size: 12))
                .foregroundStyle(tone.foreground)
                .padding(.top, 1)
            Text(text)
                .font(.system(size: 12))
                .foregroundStyle(.primary)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 11)
        .padding(.vertical, 9)
        .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(tone.background))
    }

    private func testCard(_ t: CredentialTestResponse) -> some View {
        let identity = t.identityType == "Root" ? "主账号（Root）" : (t.identityType == "SubAccount" ? "子账号（CAM）" : (t.identityType ?? "未知"))
        let packageText = [t.productType, t.packageStatus].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " / ")
        return VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                Image(systemName: "checkmark.circle.fill")
                    .foregroundStyle(Color.tpGoodText)
                Text("凭证验证通过")
                    .font(.system(size: 12.5, weight: .semibold))
                    .foregroundStyle(Color.tpGoodText)
            }
            HStack(alignment: .top, spacing: 0) {
                testCell("调用身份", identity)
                testDivider
                testCell("AccountId", t.accountId?.isEmpty == false ? t.accountId! : "—")
                testDivider
                testCell("套餐", packageText.isEmpty ? "—" : packageText)
            }
            if (t.totalCredits?.isEmpty == false) || (t.totalUsed?.isEmpty == false) {
                Text("已用积分 \(t.totalUsed ?? "—") / \(t.totalCredits ?? "—")" + (t.expireTime?.isEmpty == false ? " · 到期 \(t.expireTime!)" : ""))
                    .font(.system(size: 11))
                    .foregroundStyle(.secondary)
            }
            if t.rootWarning == true {
                Text("当前是主账号（Root）密钥，权限覆盖整个腾讯云账号，泄露风险很高。建议改用只读 CAM 子账号密钥。")
                    .font(.system(size: 11.5, weight: .medium))
                    .foregroundStyle(Color.tpCriticalText)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let w = t.identityWarning, !w.isEmpty {
                Text("未能校验调用身份：\(w)")
                    .font(.system(size: 11))
                    .foregroundStyle(.secondary)
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Color.tpCard))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Color.tpBorder, lineWidth: 1))
    }

    private func testCell(_ label: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label).font(.system(size: 10.5)).foregroundStyle(.secondary)
            Text(value)
                .font(.system(size: 12, weight: .medium))
                .lineLimit(1)
                .minimumScaleFactor(0.8)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var testDivider: some View {
        Rectangle().fill(Color.tpBorder).frame(width: 1, height: 26).padding(.horizontal, 8)
    }

    private var securityNote: some View {
        Text("安全建议：使用专用 CAM 子账号密钥，仅授予 QcloudTokenHubReadOnlyAccess、QcloudMonitorReadOnlyAccess 与 sts:GetCallerIdentity；定期轮换，不要将 SecretKey 发给他人或提交到 Git。")
            .font(.system(size: 11))
            .foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, 2)
    }
}
