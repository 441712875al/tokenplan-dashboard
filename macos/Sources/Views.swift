import SwiftUI
import AppKit

// MARK: - Theme colors (light / dark via system appearance)

private func dynamicColor(light: NSColor, dark: NSColor) -> Color {
    Color(nsColor: NSColor(name: nil) { appearance in
        let isDark = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
        return isDark ? dark : light
    })
}

private func rgb(_ r: Int, _ g: Int, _ b: Int, _ a: CGFloat = 1) -> NSColor {
    NSColor(srgbRed: CGFloat(r) / 255.0, green: CGFloat(g) / 255.0, blue: CGFloat(b) / 255.0, alpha: a)
}

extension Color {
    static let tpPage = dynamicColor(light: rgb(244, 245, 247), dark: rgb(11, 11, 11))
    static let tpCard = dynamicColor(light: rgb(255, 255, 255), dark: rgb(25, 25, 25))
    static let tpCardSoft = dynamicColor(light: rgb(247, 248, 250), dark: rgb(31, 31, 31))
    static let tpBorder = dynamicColor(light: rgb(11, 11, 11, 0.08), dark: rgb(255, 255, 255, 0.10))
    static let tpTrack = dynamicColor(light: rgb(238, 240, 243), dark: rgb(38, 42, 47))
    static let tpTrackNeutral = dynamicColor(light: rgb(228, 230, 234), dark: rgb(48, 50, 54))
    static let tpCycleFill = dynamicColor(light: rgb(154, 163, 174), dark: rgb(112, 119, 130))
    static let tpMeterTrack = dynamicColor(light: rgb(214, 230, 251), dark: rgb(51, 140, 237, 0.22))
    static let tpBlue = dynamicColor(light: rgb(37, 125, 224), dark: rgb(51, 140, 237))
    static let tpBlueDeep = dynamicColor(light: rgb(31, 111, 208), dark: rgb(47, 127, 220))
    static let tpBrandA = dynamicColor(light: rgb(37, 125, 224), dark: rgb(43, 122, 214))
    static let tpBrandB = dynamicColor(light: rgb(75, 147, 238), dark: rgb(74, 145, 234))
    static let tpGoodText = dynamicColor(light: rgb(0, 108, 16), dark: rgb(83, 197, 86))
    static let tpGoodBg = dynamicColor(light: rgb(10, 172, 35, 0.10), dark: rgb(10, 172, 35, 0.18))
    static let tpWarningText = dynamicColor(light: rgb(122, 79, 0), dark: rgb(242, 189, 69))
    static let tpWarningBg = dynamicColor(light: rgb(251, 179, 21, 0.16), dark: rgb(251, 179, 21, 0.15))
    static let tpCriticalText = dynamicColor(light: rgb(180, 35, 35), dark: rgb(240, 123, 123))
    static let tpCriticalBg = dynamicColor(light: rgb(220, 60, 61, 0.09), dark: rgb(220, 60, 61, 0.17))
    static let tpNeutralBg = dynamicColor(light: rgb(11, 11, 11, 0.055), dark: rgb(255, 255, 255, 0.08))
}

extension StatusCopy.Tone {
    var foreground: Color {
        switch self {
        case .good: return .tpGoodText
        case .warning: return .tpWarningText
        case .critical: return .tpCriticalText
        case .neutral: return Color.secondary
        }
    }
    var background: Color {
        switch self {
        case .good: return .tpGoodBg
        case .warning: return .tpWarningBg
        case .critical: return .tpCriticalBg
        case .neutral: return .tpNeutralBg
        }
    }
}

// MARK: - Reusable pieces

struct CardStyle: ViewModifier {
    var padding: CGFloat = 13
    func body(content: Content) -> some View {
        content
            .padding(padding)
            .background(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .fill(Color.tpCard)
            )
            .overlay(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .strokeBorder(Color.tpBorder, lineWidth: 1)
            )
    }
}

extension View {
    func tpCard(padding: CGFloat = 13) -> some View {
        modifier(CardStyle(padding: padding))
    }
}

struct StatusPill: View {
    let copy: StatusCopy
    var body: some View {
        HStack(spacing: 4) {
            if !copy.icon.isEmpty {
                Image(systemName: copy.icon == "checkmark" ? "checkmark" : (copy.icon == "minus" ? "minus" : "exclamationmark"))
                    .font(.system(size: 8.5, weight: .bold))
            }
            Text(copy.text).font(.system(size: 10.5, weight: .medium)).lineLimit(1)
        }
        .foregroundStyle(copy.tone.foreground)
        .padding(.horizontal, 7)
        .padding(.vertical, 2.5)
        .background(Capsule().fill(copy.tone.background))
    }
}

struct MeterBar: View {
    let value: Double        // 0...100
    let severity: Severity

    enum Severity { case normal, warning, critical }

    var body: some View {
        GeometryReader { geo in
            ZStack(alignment: .leading) {
                Capsule().fill(trackColor)
                Capsule()
                    .fill(fillColor)
                    .frame(width: max(0, min(1, value / 100)) * geo.size.width)
            }
        }
        .frame(height: 7)
    }

    private var fillColor: Color {
        switch severity {
        case .normal: return .tpBlue
        case .warning: return dynamicColor(light: rgb(251, 179, 21), dark: rgb(251, 179, 21))
        case .critical: return dynamicColor(light: rgb(220, 60, 61), dark: rgb(220, 60, 61))
        }
    }

    private var trackColor: Color {
        switch severity {
        case .normal: return .tpMeterTrack
        case .warning: return .tpWarningBg
        case .critical: return .tpCriticalBg
        }
    }
}

// MARK: - Root popover view

struct PopoverRootView: View {
    @ObservedObject var model: AppModel

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            header
            ModeToggleBar(model: model)
            CredentialHintBar(model: model)

            if let o = model.overview {
                if let msg = model.errorMessage {
                    errorBanner(msg, needsLogin: model.needsLogin)
                }
                HeroCard(pkg: o.package, projection: o.projection)
                HStack(alignment: .top, spacing: 10) {
                    DaysTile(pkg: o.package)
                    TokenTile(pkg: o.package)
                }
                TodayProjectionCard(data: o)
                SparkCard(days: o.daily.days7, todayTokens: o.today.tokens)
            } else if model.loading {
                loadingCard
            } else {
                emptyCard
            }

            footer
        }
        .padding(14)
        .frame(width: 404)
        .background(Color.tpPage)
    }

    // MARK: Header

    private var header: some View {
        HStack(spacing: 10) {
            ZStack {
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .fill(LinearGradient(colors: [.tpBrandA, .tpBrandB], startPoint: .topLeading, endPoint: .bottomTrailing))
                Image(systemName: "sparkle")
                    .font(.system(size: 15, weight: .bold))
                    .foregroundStyle(.white)
            }
            .frame(width: 34, height: 34)
            .shadow(color: Color.tpBlue.opacity(0.25), radius: 5, x: 0, y: 2)

            VStack(alignment: .leading, spacing: 1) {
                HStack(spacing: 6) {
                    Text("Token Plan 看板")
                        .font(.system(size: 15, weight: .semibold))
                    if let o = model.overview {
                        StatusPill(copy: packageStatusCopy(o.package.status))
                    }
                }
                Text(subtitle)
                    .font(.system(size: 11))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }

            Spacer(minLength: 4)

            if model.loading {
                ProgressView().controlSize(.small).scaleEffect(0.8)
            }

            Menu {
                Button {
                    model.refresh(force: true)
                } label: {
                    Label("立即刷新", systemImage: "arrow.clockwise")
                }
                Button {
                    model.openDashboard()
                } label: {
                    Label("打开完整看板", systemImage: "safari")
                }
                Button {
                    model.openSettings()
                } label: {
                    Label("凭证设置…", systemImage: "key")
                }
                Divider()
                Button {
                    model.setShowUsed(!model.showUsed)
                } label: {
                    Label("菜单栏显示已使用量", systemImage: model.showUsed ? "checkmark" : "circle")
                }
                Button {
                    model.setAutoStart(!model.autoStartEnabled)
                } label: {
                    Label(model.autoStartEnabled ? "登录时自动启动（已开启）" : "登录时自动启动", systemImage: model.autoStartEnabled ? "checkmark" : "power")
                }
                Divider()
                Button {
                    NSApp.terminate(nil)
                } label: {
                    Label("退出 Token Plan 看板", systemImage: "power")
                }
            } label: {
                Image(systemName: "ellipsis.circle")
                    .font(.system(size: 17, weight: .regular))
                    .foregroundStyle(.secondary)
                    .frame(width: 24, height: 24)
                    .contentShape(Rectangle())
            }
            .menuStyle(.borderlessButton)
            .menuIndicator(.hidden)
            .fixedSize()
        }
    }

    private var subtitle: String {
        guard let o = model.overview else { return "腾讯云 TokenHub · 本机数据" }
        let p = o.package
        var parts = [p.name]
        if !p.plan.isEmpty { parts.append(p.plan) }
        if !p.region.isEmpty { parts.append(p.region) }
        return parts.joined(separator: " · ")
    }

    // MARK: States

    private var loadingCard: some View {
        VStack(spacing: 9) {
            ProgressView().controlSize(.regular)
            Text("正在拉取 Token Plan 数据…").font(.system(size: 12.5)).foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, minHeight: 150)
        .tpCard()
    }

    private var emptyCard: some View {
        VStack(spacing: 10) {
            Image(systemName: model.needsLogin ? "person.crop.circle.badge.exclamationmark" : "exclamationmark.triangle")
                .font(.system(size: 24, weight: .regular))
                .foregroundStyle(.secondary)
            Text(model.errorMessage ?? "暂时没有数据")
                .font(.system(size: 12.5))
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 8) {
                Button("重试") { model.refresh(force: true) }
                    .controlSize(.small)
                Button(model.needsLogin ? "打开看板登录" : "打开完整看板") { model.openDashboard() }
                    .buttonStyle(.borderedProminent)
                    .tint(Color.tpBlueDeep)
                    .controlSize(.small)
            }
        }
        .padding(.vertical, 8)
        .frame(maxWidth: .infinity, minHeight: 150)
        .tpCard()
    }

    private func errorBanner(_ message: String, needsLogin: Bool) -> some View {
        HStack(alignment: .center, spacing: 8) {
            Image(systemName: "exclamationmark.triangle.fill")
                .font(.system(size: 11.5))
                .foregroundStyle(Color.tpCriticalText)
            Text(needsLogin ? "登录状态已过期，请打开看板重新登录。当前显示的是上次数据。" : "刷新失败：\(message)")
                .font(.system(size: 11.5))
                .foregroundStyle(.primary)
                .lineLimit(2)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 2)
            if needsLogin {
                Button("打开看板") { model.openDashboard() }.controlSize(.small)
            } else {
                Button("重试") { model.refresh(force: true) }.controlSize(.small)
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Color.tpCriticalBg))
    }

    // MARK: Footer

    private var footer: some View {
        HStack(spacing: 8) {
            Text(updatedText)
                .font(.system(size: 11))
                .foregroundStyle(.secondary)
                .lineLimit(1)
            Spacer(minLength: 4)
            Button {
                model.refresh(force: true)
            } label: {
                Image(systemName: "arrow.clockwise")
                    .font(.system(size: 11.5, weight: .medium))
            }
            .buttonStyle(.bordered)
            .controlSize(.small)
            .help("立即刷新")

            Button {
                model.openDashboard()
            } label: {
                HStack(spacing: 4) {
                    Text("打开完整看板")
                    Image(systemName: "arrow.up.right.square")
                }
                .font(.system(size: 11.5, weight: .medium))
            }
            .buttonStyle(.borderedProminent)
            .tint(Color.tpBlueDeep)
            .controlSize(.small)
        }
    }

    private var updatedText: String {
        if let o = model.overview {
            return "更新于 \(Fmt.timeOnly(ms: o.fetchedAt)) · 每 60 秒刷新"
        }
        return "每 60 秒自动刷新"
    }
}

// MARK: - Menu bar metric switch (remaining vs used)

struct ModeToggleBar: View {
    @ObservedObject var model: AppModel

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: "menubar.rectangle")
                .font(.system(size: 11.5))
                .foregroundStyle(.secondary)
            Text("菜单栏显示")
                .font(.system(size: 11.5))
                .foregroundStyle(.secondary)

            Spacer(minLength: 4)

            Text("剩余量")
                .font(.system(size: 11.5, weight: model.showUsed ? .regular : .semibold))
                .foregroundStyle(model.showUsed ? Color.secondary : Color.primary)
            Toggle("菜单栏显示已使用量", isOn: Binding(
                get: { model.showUsed },
                set: { model.setShowUsed($0) }
            ))
            .labelsHidden()
            .toggleStyle(.switch)
            .controlSize(.small)
            .tint(Color.tpBlue)
            Text("已使用量")
                .font(.system(size: 11.5, weight: model.showUsed ? .semibold : .regular))
                .foregroundStyle(model.showUsed ? Color.primary : Color.secondary)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 7)
        .background(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .fill(Color.tpCard)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .strokeBorder(Color.tpBorder, lineWidth: 1)
        )
    }
}

// MARK: - Credential hint (shown while the dashboard runs on the console cookie)

struct CredentialHintBar: View {
    @ObservedObject var model: AppModel

    var body: some View {
        if let o = model.overview, o.authMode != "aksk" {
            let fallback = !(o.fallbackFrom ?? "").isEmpty
            Button {
                model.openSettings()
            } label: {
                HStack(spacing: 7) {
                    Image(systemName: fallback ? "exclamationmark.triangle.fill" : "key.horizontal.fill")
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(fallback ? Color.tpWarningText : Color.tpBlue)
                    Text(fallback ? "AK/SK 不可用，已回退控制台登录态" : "当前使用控制台登录态")
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                    Spacer(minLength: 4)
                    Text("配置 AK/SK")
                        .font(.system(size: 11.5, weight: .semibold))
                        .foregroundStyle(Color.tpBlue)
                    Image(systemName: "chevron.right")
                        .font(.system(size: 9, weight: .semibold))
                        .foregroundStyle(.secondary)
                }
                .padding(.horizontal, 11)
                .padding(.vertical, 8)
                .background(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .fill(fallback ? Color.tpWarningBg : Color.tpCard)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .strokeBorder(fallback ? Color.clear : Color.tpBorder, lineWidth: 1)
                )
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help("配置 AK/SK 持久密钥，免去浏览器登录态")
        }
    }
}

// MARK: - Hero (credits usage)

struct HeroCard: View {
    let pkg: PackageInfo
    let projection: ProjectionInfo

    private var severity: MeterBar.Severity {
        if pkg.remainingCredits <= 0 || pkg.usedPercent >= 90 { return .critical }
        if pkg.usedPercent >= 75 { return .warning }
        return .normal
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text("本周期积分用量")
                    .font(.system(size: 11.5, weight: .medium))
                    .foregroundStyle(.secondary)
                Spacer()
                StatusPill(copy: quotaStatusCopy(pkg))
            }

            HStack(alignment: .lastTextBaseline, spacing: 8) {
                HStack(alignment: .lastTextBaseline, spacing: 1) {
                    Text(Fmt.num(min(100, max(0, pkg.usedPercent)), decimals: 1, grouping: false))
                        .font(.system(size: 40, weight: .bold))
                        .tracking(-1.4)
                    Text("%")
                        .font(.system(size: 17, weight: .semibold))
                        .foregroundStyle(.secondary)
                }
                Spacer(minLength: 4)
                VStack(alignment: .trailing, spacing: 3) {
                    HStack(spacing: 0) {
                        Text("已用积分 ").foregroundStyle(.secondary)
                        Text(Fmt.credits(pkg.usedCredits)).fontWeight(.semibold).foregroundStyle(.primary)
                        Text(" / \(Fmt.num(pkg.totalCredits))").foregroundStyle(.secondary)
                    }
                    .font(.system(size: 12))
                    Text("剩余 \(Fmt.credits(pkg.remainingCredits)) 积分（\(Fmt.percent(remainingPercent(pkg)))）")
                        .font(.system(size: 11))
                        .foregroundStyle(.secondary)
                }
            }
            .padding(.top, 7)

            MeterBar(value: pkg.usedPercent, severity: severity)
                .padding(.top, 9)

            HStack {
                Text(budgetText)
                    .font(.system(size: 11))
                    .foregroundStyle(.secondary)
                Spacer()
                Text(pkg.cycle.expired ? "周期已结束" : "周期已过 \(Fmt.percent(pkg.cycle.elapsedPercent))")
                    .font(.system(size: 11))
                    .foregroundStyle(.secondary)
            }
            .padding(.top, 7)
        }
        .tpCard()
    }

    private var budgetText: String {
        if let b = projection.dailyBudget {
            return "日均可用预算 \(Fmt.credits(b)) 积分/天"
        }
        return "日均可用预算 —"
    }
}

// MARK: - Two key tiles

struct DaysTile: View {
    let pkg: PackageInfo
    private var pct: CGFloat {
        let v = pkg.cycle.expired ? 100 : max(0, min(100, pkg.cycle.elapsedPercent))
        return CGFloat(v / 100)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text("剩余天数")
                .font(.system(size: 11.5, weight: .medium))
                .foregroundStyle(.secondary)
            HStack(alignment: .lastTextBaseline, spacing: 4) {
                Text("\(pkg.cycle.remainingDays)")
                    .font(.system(size: 34, weight: .bold))
                    .tracking(-1)
                Text("天")
                    .font(.system(size: 13, weight: .medium))
                    .foregroundStyle(.secondary)
            }
            .padding(.top, 3)
            Text("\(Fmt.minuteDateTime(pkg.expireTime)) 到期")
                .font(.system(size: 11))
                .foregroundStyle(.secondary)
                .padding(.top, 1)

            Spacer(minLength: 8)

            GeometryReader { geo in
                ZStack(alignment: .leading) {
                    Capsule().fill(Color.tpTrackNeutral)
                    Capsule().fill(Color.tpCycleFill).frame(width: geo.size.width * pct)
                }
            }
            .frame(height: 4)

            HStack {
                Text("\(Fmt.shortDate(pkg.startTime)) 开始")
                Spacer(minLength: 2)
                Text(pkg.cycle.expired ? "已结束" : "已过 \(Fmt.percent(pkg.cycle.elapsedPercent))")
            }
            .font(.system(size: 10))
            .foregroundStyle(.secondary)
            .padding(.top, 5)
        }
        .frame(maxWidth: .infinity, minHeight: 98, alignment: .topLeading)
        .tpCard()
    }
}

struct TokenTile: View {
    let pkg: PackageInfo

    var body: some View {
        let p = Fmt.tokensParts(pkg.totalToken)
        VStack(alignment: .leading, spacing: 0) {
            Text("Token 消耗总量")
                .font(.system(size: 11.5, weight: .medium))
                .foregroundStyle(.secondary)
            HStack(alignment: .lastTextBaseline, spacing: 2) {
                Text(p.num)
                    .font(.system(size: 30, weight: .bold))
                    .tracking(-0.8)
                    .lineLimit(1)
                    .minimumScaleFactor(0.75)
                if !p.unit.isEmpty {
                    Text(p.unit)
                        .font(.system(size: 13, weight: .medium))
                        .foregroundStyle(.secondary)
                }
            }
            .padding(.top, 4)
            Text("输入 \(Fmt.tokens(pkg.inputTotalToken)) · 输出 \(Fmt.tokens(pkg.outputToken))")
                .font(.system(size: 11))
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .minimumScaleFactor(0.8)
                .padding(.top, 1)

            Spacer(minLength: 8)

            Text("缓存占输入 \(Fmt.percent(pkg.cacheHitRate))")
                .font(.system(size: 11))
                .foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, minHeight: 98, alignment: .topLeading)
        .tpCard()
    }
}

// MARK: - Today + projection

struct TodayProjectionCard: View {
    let data: OverviewData

    var body: some View {
        let proj = projectionCopy(data.projection, pkg: data.package)
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 0) {
                metric("今日 Token", Fmt.tokens(data.today.tokens))
                divider
                metric("今日积分", Fmt.credits(data.today.credits))
                divider
                metric("缓存占比", Fmt.percent(data.package.cacheHitRate))
            }

            Rectangle().fill(Color.tpBorder).frame(height: 1)

            HStack(spacing: 6) {
                Image(systemName: proj.icon == "checkmark" ? "checkmark.circle.fill" : (proj.icon == "minus" ? "minus.circle.fill" : "exclamationmark.circle.fill"))
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(proj.tone.foreground)
                Text(proj.text)
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(proj.tone.foreground)
                    .lineLimit(1)
                Spacer(minLength: 4)
                Text(avgText)
                    .font(.system(size: 11))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
        }
        .tpCard()
    }

    private var avgText: String {
        let p = data.projection
        if p.avgDailyCredits7 > 0 {
            return "近 \(p.windowDays) 日日均 \(Fmt.credits(p.avgDailyCredits7)) 积分/天"
        }
        return "近 \(p.windowDays) 日暂无消耗"
    }

    private func metric(_ label: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label).font(.system(size: 10.5)).foregroundStyle(.secondary)
            Text(value)
                .font(.system(size: 15, weight: .semibold))
                .lineLimit(1)
                .minimumScaleFactor(0.8)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var divider: some View {
        Rectangle().fill(Color.tpBorder).frame(width: 1, height: 26).padding(.horizontal, 9)
    }
}

// MARK: - 7-day mini bar chart

struct SparkCard: View {
    let days: [DayInfo]
    let todayTokens: Double

    private var peak: Double {
        max(days.map { $0.tokens }.max() ?? 0, 1)
    }

    private var peakIndex: Int? {
        guard let m = days.map({ $0.tokens }).max(), m > 0 else { return nil }
        return days.firstIndex(where: { $0.tokens == m })
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            HStack(alignment: .firstTextBaseline) {
                Text("近 7 日 Token 用量")
                    .font(.system(size: 12.5, weight: .semibold))
                Spacer()
                Text("今日 \(Fmt.tokens(todayTokens))")
                    .font(.system(size: 11))
                    .foregroundStyle(.secondary)
            }

            HStack(alignment: .bottom, spacing: 0) {
                ForEach(Array(days.enumerated()), id: \.element.id) { idx, day in
                    VStack(spacing: 4) {
                        Text(peakIndex == idx ? Fmt.tokensShort(day.tokens) : " ")
                            .font(.system(size: 9.5, weight: .semibold))
                            .foregroundStyle(.primary)
                            .lineLimit(1)
                            .minimumScaleFactor(0.75)
                            .frame(height: 12)

                        ZStack(alignment: .bottom) {
                            UnevenRoundedRectangle(topLeadingRadius: 4, bottomLeadingRadius: 0, bottomTrailingRadius: 0, topTrailingRadius: 4, style: .continuous)
                                .fill(Color.tpBlue.opacity(0.001))
                            if day.tokens > 0 {
                                UnevenRoundedRectangle(topLeadingRadius: 4, bottomLeadingRadius: 0, bottomTrailingRadius: 0, topTrailingRadius: 4, style: .continuous)
                                    .fill(Color.tpBlue)
                                    .frame(height: max(2, CGFloat(day.tokens / peak) * 54))
                            }
                        }
                        .frame(height: 54)
                        .frame(maxWidth: 18)
                        .help("\(day.date)：\(Fmt.tokens(day.tokens)) Token · \(Fmt.credits(day.credits)) 积分")

                        Text(day.isToday ? "今日" : day.label)
                            .font(.system(size: 10, weight: day.isToday ? .semibold : .regular))
                            .foregroundStyle(day.isToday ? Color.primary : Color.secondary)
                            .lineLimit(1)
                    }
                    .frame(maxWidth: .infinity)
                }
            }
            .padding(.top, 2)
        }
        .tpCard()
    }
}
