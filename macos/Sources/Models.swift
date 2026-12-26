import Foundation

struct OverviewResponse: Decodable {
    let ok: Bool
    let data: OverviewData?
    let error: APIErrorInfo?
}

struct APIErrorInfo: Decodable {
    let code: String
    let message: String
}

struct OverviewData: Decodable {
    let fetchedAt: Double
    let package: PackageInfo
    let today: TodayInfo
    let daily: DailyInfo
    let projection: ProjectionInfo
    let tokenAdjustment: Double?
    let warnings: [String]?
    let authMode: String?
    let authSource: String?
    let identityType: String?
    let fallbackFrom: String?
    let fallbackReason: String?
}

struct PackageInfo: Decodable {
    let name: String
    let plan: String
    let region: String
    let status: String
    let autoRenew: Bool
    let totalCredits: Double
    let usedCredits: Double
    let remainingCredits: Double
    let usedPercent: Double
    let startTime: String
    let expireTime: String
    let totalToken: Double
    let inputToken: Double
    let inputTotalToken: Double
    let outputToken: Double
    let cacheToken: Double
    let cachedInputToken: Double
    let cacheHitRate: Double
    let cycle: CycleInfo
}

struct CycleInfo: Decodable {
    let remainingDays: Int
    let totalDays: Double
    let elapsedDays: Double
    let elapsedPercent: Double
    let expired: Bool
}

struct TodayInfo: Decodable {
    let date: String
    let tokens: Double
    let credits: Double
}

struct DailyInfo: Decodable {
    let days7: [DayInfo]
    let days30: [DayInfo]
}

struct DayInfo: Decodable, Identifiable {
    let date: String
    let label: String
    let tokens: Double
    let credits: Double
    let isToday: Bool
    var id: String { date }
}

struct ProjectionInfo: Decodable {
    let windowDays: Int
    let avgDailyCredits7: Double
    let avgDailyTokens7: Double
    let dailyBudget: Double?
    let projectedDays: Double?
    let projectedRemainingCredits: Double?
    let exhaustDate: String?
    let status: String
}

// MARK: - Formatting helpers

enum Fmt {
    private static func formatter(_ decimals: Int, grouping: Bool) -> NumberFormatter {
        let f = NumberFormatter()
        f.locale = Locale(identifier: "en_US")
        f.numberStyle = .decimal
        f.usesGroupingSeparator = grouping
        f.minimumFractionDigits = decimals
        f.maximumFractionDigits = decimals
        return f
    }

    static func num(_ value: Double, decimals: Int = 0, grouping: Bool = true) -> String {
        let v = value.isFinite ? value : 0
        return formatter(decimals, grouping: grouping).string(from: NSNumber(value: v)) ?? String(format: "%.\(decimals)f", v)
    }

    static func credits(_ value: Double) -> String {
        num(value, decimals: 1)
    }

    static func tokensParts(_ value: Double) -> (num: String, unit: String) {
        let v = max(0, value.isFinite ? value : 0)
        if v >= 100_000_000 {
            return (num(v / 100_000_000, decimals: 2), "亿")
        }
        if v >= 10_000 {
            return (num(v / 10_000, decimals: 1), "万")
        }
        return (num(v, decimals: 0), "")
    }

    static func tokens(_ value: Double) -> String {
        let p = tokensParts(value)
        return p.num + p.unit
    }

    static func tokensShort(_ value: Double) -> String {
        let v = max(0, value.isFinite ? value : 0)
        if v >= 100_000_000 {
            return trimmed(num(v / 100_000_000, decimals: 2, grouping: false)) + "亿"
        }
        if v >= 10_000 {
            return trimmed(num(v / 10_000, decimals: 1, grouping: false)) + "万"
        }
        return num(v, decimals: 0, grouping: false)
    }

    private static func trimmed(_ s: String) -> String {
        var out = s
        while out.hasSuffix("0") { out.removeLast() }
        if out.hasSuffix(".") { out.removeLast() }
        return out
    }

    static func percent(_ value: Double) -> String {
        num(value, decimals: 1, grouping: false) + "%"
    }

    static func shortDate(_ raw: String) -> String {
        // "2026-12-01 16:48:31" -> "12-01"
        guard raw.count >= 10 else { return raw }
        let start = raw.index(raw.startIndex, offsetBy: 5)
        let end = raw.index(raw.startIndex, offsetBy: 10)
        return String(raw[start..<end])
    }

    static func minuteDateTime(_ raw: String) -> String {
        // "2027-01-01 16:48:30" -> "2027-01-01 16:48"
        guard raw.count >= 16 else { return raw }
        let end = raw.index(raw.startIndex, offsetBy: 16)
        return String(raw[..<end])
    }

    static func dayOnly(_ raw: String) -> String {
        guard raw.count >= 10 else { return raw }
        let end = raw.index(raw.startIndex, offsetBy: 10)
        return String(raw[..<end])
    }

    static func timeOnly(ms: Double) -> String {
        let iso = beijingIso(ms: ms)
        return String(iso.dropFirst(11))
    }

    static func beijingIso(ms: Double) -> String {
        let date = Date(timeIntervalSince1970: ms / 1000.0 + 8 * 3600)
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone(secondsFromGMT: 0)
        f.dateFormat = "yyyy-MM-dd HH:mm:ss"
        return f.string(from: date)
    }
}

// MARK: - Status copy (mirrors the web dashboard)

/// Remaining credit quota as a percentage of the cycle total.
func remainingPercent(_ pkg: PackageInfo) -> Double {
    if pkg.totalCredits > 0 {
        return max(0, min(100, pkg.remainingCredits / pkg.totalCredits * 100))
    }
    return max(0, min(100, 100 - pkg.usedPercent))
}

struct StatusCopy {
    let icon: String
    let text: String
    let tone: Tone

    enum Tone { case good, warning, critical, neutral }
}

func packageStatusCopy(_ status: String) -> StatusCopy {
    switch status {
    case "ACTIVE": return StatusCopy(icon: "checkmark", text: "生效中", tone: .good)
    case "EXPIRED": return StatusCopy(icon: "exclamationmark", text: "已过期", tone: .critical)
    case "DESTROYED": return StatusCopy(icon: "exclamationmark", text: "已失效", tone: .critical)
    case "UNPURCHASED": return StatusCopy(icon: "", text: "未购买", tone: .neutral)
    default: return StatusCopy(icon: "", text: status, tone: .neutral)
    }
}

func quotaStatusCopy(_ pkg: PackageInfo) -> StatusCopy {
    if pkg.cycle.expired { return StatusCopy(icon: "exclamationmark", text: "周期已结束", tone: .critical) }
    if pkg.remainingCredits <= 0 { return StatusCopy(icon: "exclamationmark", text: "积分已用完", tone: .critical) }
    if pkg.usedPercent >= 90 { return StatusCopy(icon: "exclamationmark", text: "即将耗尽", tone: .critical) }
    if pkg.usedPercent >= 75 { return StatusCopy(icon: "exclamationmark", text: "接近上限", tone: .warning) }
    return StatusCopy(icon: "checkmark", text: "余量充足", tone: .good)
}

func projectionCopy(_ p: ProjectionInfo, pkg: PackageInfo) -> StatusCopy {
    let days = pkg.cycle.remainingDays
    if pkg.remainingCredits <= 0 {
        return StatusCopy(icon: "exclamationmark", text: "本周期积分已用完", tone: .critical)
    }
    switch p.status {
    case "good":
        return StatusCopy(icon: "checkmark", text: "可覆盖剩余 \(days) 天", tone: .good)
    case "warning", "critical":
        if let projected = p.projectedDays {
            let short = max(0, Double(days) - projected)
            let text = "预计提前 " + Fmt.num(short, decimals: 1, grouping: false) + " 天用完"
            return StatusCopy(icon: "exclamationmark", text: text, tone: p.status == "warning" ? .warning : .critical)
        }
        return StatusCopy(icon: "exclamationmark", text: "额度可能提前用完", tone: .critical)
    default:
        if pkg.cycle.expired { return StatusCopy(icon: "minus", text: "套餐周期已结束", tone: .neutral) }
        return StatusCopy(icon: "minus", text: "近 \(p.windowDays) 日无消耗，暂无法估算", tone: .neutral)
    }
}
