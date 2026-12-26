import AppKit
import SwiftUI

// Development-only preview renderer: renders PopoverRootView to PNG without
// needing screen-recording permission. Not part of the shipped app binary.
// Usage: TokenPlanPreview <output.png> [light|dark] [normal|error|empty]

func fetchOverviewSync() -> OverviewData? {
    let sem = DispatchSemaphore(value: 0)
    var result: OverviewData?
    let url = URL(string: "http://127.0.0.1:5178/api/overview")!
    URLSession.shared.dataTask(with: url) { data, _, _ in
        if let data = data, let decoded = try? JSONDecoder().decode(OverviewResponse.self, from: data) {
            result = decoded.data
        }
        sem.signal()
    }.resume()
    _ = sem.wait(timeout: .now() + 30)
    return result
}

func fetchCredentialStatusSync() -> CredentialStatusResponse? {
    let sem = DispatchSemaphore(value: 0)
    var result: CredentialStatusResponse?
    let url = URL(string: "http://127.0.0.1:5178/api/credentials/status")!
    URLSession.shared.dataTask(with: url) { data, _, _ in
        if let data = data, let decoded = try? JSONDecoder().decode(CredentialStatusResponse.self, from: data) {
            result = decoded
        }
        sem.signal()
    }.resume()
    _ = sem.wait(timeout: .now() + 10)
    return result
}

@main
struct TokenPlanPreview {
    static func main() {
        MainActor.assumeIsolated {
            render()
        }
    }
}

@MainActor
private func render() {
    let args = CommandLine.arguments
    let out = args.count > 1 ? args[1] : "preview.png"
    let appearanceArg = args.count > 2 ? args[2] : "light"
    let mode = args.count > 3 ? args[3] : "normal"

    let app = NSApplication.shared
    app.setActivationPolicy(.prohibited)
    app.appearance = NSAppearance(named: appearanceArg == "dark" ? .darkAqua : .aqua)

    let model = AppModel()
    let scheme: ColorScheme = appearanceArg == "dark" ? .dark : .light
    let content: AnyView

    if mode == "settings" || mode == "settings-test" {
        let settingsModel = CredentialSettingsModel(mainModel: model)
        if mode == "settings-test" {
            settingsModel.status = CredentialStatusResponse(
                ok: true, mode: "auto", region: "ap-guangzhou",
                envConfigured: true, fileConfigured: true, fileSavedAt: "2026-12-26T06:40:00.000Z", cookieConfigured: true,
                cookieSavedAt: "", akskSource: "env", secretIdMasked: "AKID••••••HSRD",
                envPreferredOverFile: false, preferred: "aksk", sessions: ["aksk", "cookie"],
                active: CredentialActiveInfo(authMode: "aksk", authSource: "env", fallbackFrom: nil, identityType: "SubAccount")
            )
            settingsModel.secretId = "AKIDEXAMPLE000000000000000000000000"
            settingsModel.secretKey = "example-secret-key-placeholder000"
            settingsModel.testResult = CredentialTestResponse(
                ok: true, accountId: "100039388969", identityType: "SubAccount",
                productType: "personal", packageStatus: "ACTIVE", totalCredits: "5980",
                totalUsed: "2165.82", expireTime: "2027-01-01 16:48:30",
                rootWarning: false, identityWarning: nil, error: nil, warning: nil
            )
            settingsModel.successMessage = "已保存到 data/credentials.json（权限 600）并启用。"
        } else {
            settingsModel.status = fetchCredentialStatusSync()
        }
        content = AnyView(
            CredentialSettingsView(model: settingsModel, mainModel: model)
                .environment(\.colorScheme, scheme)
        )
    } else {
        if mode == "normal" || mode == "used" {
            model.overview = fetchOverviewSync()
            if model.overview == nil {
                model.errorMessage = "无法读取本机看板数据，请确认服务已启动"
            }
            if mode == "used" { model.setShowUsed(true) }
        } else if mode == "error" {
            model.overview = fetchOverviewSync()
            model.errorMessage = "登录状态已过期，请重新登录"
            model.needsLogin = true
        } else if mode == "empty" {
            model.errorMessage = "尚未登录腾讯云，请点击“打开看板登录”完成授权"
            model.needsLogin = true
        }
        content = AnyView(
            PopoverRootView(model: model)
                .frame(width: 404)
                .environment(\.colorScheme, scheme)
        )
    }

    let renderer = ImageRenderer(content: content)
    renderer.scale = 2
    if let nsImage = renderer.nsImage,
       let tiff = nsImage.tiffRepresentation,
       let rep = NSBitmapImageRep(data: tiff),
       let png = rep.representation(using: .png, properties: [:]) {
        do {
            try png.write(to: URL(fileURLWithPath: out))
            print("saved \(out) \(Int(nsImage.size.width))x\(Int(nsImage.size.height))")
        } catch {
            fputs("write failed: \(error)\n", stderr)
            exit(1)
        }
    } else {
        fputs("render failed\n", stderr)
        exit(1)
    }
}
