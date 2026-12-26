import AppKit
import SwiftUI

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate, NSPopoverDelegate {
    private var statusItem: NSStatusItem!
    private let popover = NSPopover()
    private let model = AppModel()
    private var hosting: NSHostingController<PopoverRootView>!

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)

        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        if let button = statusItem.button {
            let config = NSImage.SymbolConfiguration(pointSize: 13, weight: .medium)
            let image = NSImage(systemSymbolName: "chart.bar.fill", accessibilityDescription: "Token Plan 看板")
            button.image = image?.withSymbolConfiguration(config)
            button.image?.isTemplate = true
            button.imagePosition = .imageLeading
            button.imageHugsTitle = true
            button.font = NSFont.monospacedDigitSystemFont(ofSize: 12.5, weight: .medium)
            button.target = self
            button.action = #selector(statusItemClicked(_:))
            button.sendAction(on: [.leftMouseUp, .rightMouseUp])
            button.toolTip = "Token Plan 看板：点击查看用量，右键打开菜单"
        }

        hosting = NSHostingController(rootView: PopoverRootView(model: model))
        hosting.sizingOptions = [.preferredContentSize]
        popover.contentViewController = hosting
        popover.behavior = .transient
        popover.animates = true
        popover.delegate = self

        model.onChange = { [weak self] in
            guard let self = self else { return }
            self.updateTitle()
            DispatchQueue.main.async { self.resizePopover() }
        }

        updateTitle()
        model.start()

        if ProcessInfo.processInfo.environment["TP_SHOW_POPOVER"] == "1" {
            popover.behavior = .applicationDefined
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.6) { [weak self] in
                self?.showPopover()
            }
        }
    }

    func applicationWillTerminate(_ notification: Notification) {
        model.stop()
    }

    private func updateTitle() {
        guard let button = statusItem?.button else { return }
        let title = model.menuBarTitle
        button.title = title.isEmpty ? "" : " " + title
        button.toolTip = title.isEmpty ? "Token Plan 看板" : "Token Plan 看板 · " + title
    }

    private func debugLog(_ msg: String) {
        guard let path = ProcessInfo.processInfo.environment["TP_DEBUG_LOG"], !path.isEmpty else { return }
        let line = "[" + ISO8601DateFormatter().string(from: Date()) + "] " + msg + "\n"
        if let data = line.data(using: .utf8) {
            if FileManager.default.fileExists(atPath: path), let fh = try? FileHandle(forWritingTo: URL(fileURLWithPath: path)) {
                fh.seekToEndOfFile(); fh.write(data); try? fh.close()
            } else {
                try? data.write(to: URL(fileURLWithPath: path))
            }
        }
    }

    private func resizePopover() {
        // NSHostingController keeps preferredContentSize in sync with the SwiftUI
        // view's intrinsic height; mirror it so the popover resizes when data or
        // an error banner appears.
        let preferred = hosting.preferredContentSize
        debugLog("resizePopover preferred=\(preferred) popover=\(popover.contentSize) shown=\(popover.isShown) title=\(model.menuBarTitle)")
        guard preferred.width > 0, preferred.height > 0 else { return }
        if abs(popover.contentSize.height - preferred.height) > 0.5 || abs(popover.contentSize.width - preferred.width) > 0.5 {
            popover.contentSize = preferred
        }
    }

    // MARK: Status item interaction

    @objc private func statusItemClicked(_ sender: NSStatusBarButton) {
        if let event = NSApp.currentEvent, event.type == .rightMouseUp {
            showContextMenu()
        } else {
            togglePopover()
        }
    }

    private func togglePopover() {
        if popover.isShown {
            popover.performClose(nil)
        } else {
            showPopover()
        }
    }

    private func showPopover() {
        guard let button = statusItem.button else { return }
        resizePopover()
        model.refresh(force: false)
        popover.show(relativeTo: button.bounds, of: button, preferredEdge: .minY)
        NSApp.activate(ignoringOtherApps: true)
    }

    // MARK: Context menu (right click)

    private func showContextMenu() {
        let menu = NSMenu()
        menu.autoenablesItems = false

        let open = NSMenuItem(title: "打开完整看板", action: #selector(openDashboard), keyEquivalent: "")
        open.target = self
        menu.addItem(open)

        let refresh = NSMenuItem(title: "立即刷新", action: #selector(refreshNow), keyEquivalent: "")
        refresh.target = self
        menu.addItem(refresh)

        menu.addItem(.separator())

        let showUsed = NSMenuItem(title: "菜单栏显示已使用量", action: #selector(toggleShowUsed), keyEquivalent: "")
        showUsed.target = self
        showUsed.state = model.showUsed ? .on : .off
        menu.addItem(showUsed)

        let auto = NSMenuItem(title: "登录时自动启动", action: #selector(toggleAutoStart), keyEquivalent: "")
        auto.target = self
        auto.state = model.autoStartEnabled ? .on : .off
        menu.addItem(auto)

        menu.addItem(.separator())

        let quit = NSMenuItem(title: "退出 Token Plan 看板", action: #selector(quitApp), keyEquivalent: "q")
        quit.target = self
        menu.addItem(quit)

        statusItem.menu = menu
        statusItem.button?.performClick(nil)
        statusItem.menu = nil
    }

    @objc private func openDashboard() {
        model.openDashboard()
    }

    @objc private func refreshNow() {
        model.refresh(force: true)
    }

    @objc private func toggleShowUsed() {
        model.setShowUsed(!model.showUsed)
    }

    @objc private func toggleAutoStart() {
        model.setAutoStart(!model.autoStartEnabled)
    }

    @objc private func quitApp() {
        NSApp.terminate(nil)
    }
}

MainActor.assumeIsolated {
    let app = NSApplication.shared
    let delegate = AppDelegate()
    app.delegate = delegate
    app.run()
}
