import { describe, expect, it } from "vitest";
import type { RiskDashboardLoadResult, SourceStatus } from "../lib/cwaClient";
import {
  countyMapStatus,
  dataAgeTier,
  dataTimeLabel,
  minutesSince,
  officialWarningUrl,
  formatDateTime,
  formatShortDateTime,
  snapshotEffectiveAt,
  sourceDifference,
  sourceDisplay,
  sourceProblems,
  warningTimeLine,
  warningTone,
  warningViewStateAt,
} from "../lib/presentation";
import { buildRiskSnapshot } from "../lib/riskEngine";
import type { CountyRisk, WeatherWarning } from "../lib/riskEngine";

function warning(phenomena: string, significance: string): WeatherWarning {
  return { countyName: "臺北市", geocode: "63", phenomena, significance, affectedAreas: [] };
}

function county(warnings: WeatherWarning[]): CountyRisk {
  return { countyName: "臺北市", geocode: "63", region: "north", warnings, metrics: {} };
}

describe("map status presentation", () => {
  it("uses CWA's own significance word for tone", () => {
    expect(warningTone(warning("海上陸上颱風", "警報"))).toBe("alarm");
    expect(warningTone(warning("大雨", "特報"))).toBe("advisory");
  });

  it("colours a county by its most severe listed warning", () => {
    expect(countyMapStatus(county([warning("大雨", "特報"), warning("海上陸上颱風", "警報")]), "current")).toBe("alarm");
    expect(countyMapStatus(county([warning("大雨", "特報")]), "current")).toBe("advisory");
    expect(countyMapStatus(county([]), "current")).toBe("calm");
  });

  it("never shows data older than 24 hours or an unavailable source as calm", () => {
    expect(countyMapStatus(county([]), "expired")).toBe("unknown");
    expect(countyMapStatus(county([]), "unavailable")).toBe("unknown");
    expect(countyMapStatus(county([warning("大雨", "特報")]), "unavailable")).toBe("unknown");
    expect(countyMapStatus(county([warning("大雨", "特報")]), "expired")).toBe("advisory");
  });
});

describe("official links and data age", () => {
  it("sends typhoon warnings to the typhoon page rather than the strong-wind page", () => {
    expect(officialWarningUrl(warning("海上陸上颱風", "警報"))).toContain("/Typhoon/");
    expect(officialWarningUrl(warning("陸上強風", "特報"))).toContain("W25");
    expect(officialWarningUrl(warning("豪雨", "特報"))).toContain("W26");
  });

  it("computes minutes since a timestamp and rejects invalid input", () => {
    const now = Date.parse("2026-10-22T07:00:00Z");
    expect(minutesSince("2026-10-22T06:15:00Z", now)).toBe(45);
    expect(minutesSince("not-a-date", now)).toBeNull();
    expect(minutesSince(undefined, now)).toBeNull();
  });
});

describe("data-age bands", () => {
  it("puts each boundary minute in the right band", () => {
    expect(dataAgeTier(0)).toBe("fresh");
    expect(dataAgeTier(90)).toBe("fresh");
    expect(dataAgeTier(91)).toBe("aging");
    expect(dataAgeTier(360)).toBe("aging");
    expect(dataAgeTier(361)).toBe("old");
    expect(dataAgeTier(1440)).toBe("old");
    expect(dataAgeTier(1441)).toBe("expired");
  });

  const FETCHED = "2026-05-30T00:00:00+08:00";
  function result(coverage: "current" | "cached" | "unavailable", time = FETCHED): RiskDashboardLoadResult {
    return {
      snapshot: null,
      sources: [],
      warnings: {
        coverage,
        currentness: coverage === "unavailable" ? "unknown" : "current",
        fetchedAt: coverage === "current" ? time : "2026-05-30T09:00:00+08:00",
        cacheGeneratedAt: coverage === "cached" ? time : undefined,
      },
      degraded: false,
      fatal: false,
      cacheUsed: coverage === "cached",
    };
  }
  const at = (iso: string) => Date.parse(iso);

  it("keeps live or snapshot data current for 24 hours, measured from the data time", () => {
    expect(warningViewStateAt(result("current"), at("2026-05-30T23:59:00+08:00"))).toBe("current");
    expect(warningViewStateAt(result("current"), at("2026-05-31T00:00:00+08:00"))).toBe("current");
    expect(warningViewStateAt(result("current"), at("2026-05-31T00:01:00+08:00"))).toBe("expired");
    // A snapshot ages from when it was built, not from when the browser fetched it.
    expect(warningViewStateAt(result("cached"), at("2026-05-31T00:01:00+08:00"))).toBe("expired");
    expect(warningViewStateAt(result("unavailable"), at("2026-05-30T00:01:00+08:00"))).toBe("unavailable");
    expect(warningViewStateAt(null, at("2026-05-30T00:01:00+08:00"))).toBe("unavailable");
  });

  it("formats the standard label with clock time and relative age", () => {
    expect(dataTimeLabel(FETCHED, at("2026-05-30T00:05:00+08:00"))).toBe("資料時間 00:00 · 5 分鐘前");
    expect(dataTimeLabel(FETCHED, at("2026-05-30T03:10:00+08:00"))).toBe("資料時間 00:00 · 3 小時前");
    expect(dataTimeLabel(FETCHED, at("2026-05-31T06:00:00+08:00"))).toBe("資料時間 05/30 00:00 · 1 天前");
  });

  it("drops warnings whose own validity has ended and recounts counties", () => {
    const snapshot = buildRiskSnapshot({
      generatedAt: FETCHED,
      warnings: [
        { ...warning("大雨", "特報"), startTime: "2026-05-29T23:00:00+08:00", endTime: "2026-05-30T02:00:00+08:00" },
        { ...warning("大雨", "特報"), countyName: "新北市", geocode: "65", startTime: "2026-05-29T23:00:00+08:00", endTime: "2026-05-30T08:00:00+08:00" },
      ],
      rainfallStations: [],
      weatherStations: [],
    });
    expect(snapshot.national.activeWarningCountyCount).toBe(2);

    const later = snapshotEffectiveAt(snapshot, at("2026-05-30T03:00:00+08:00"));
    expect(later.endedCount).toBe(1);
    expect(later.snapshot.national.activeWarningCountyCount).toBe(1);
    expect(later.snapshot.counties.find((item) => item.countyName === "臺北市")?.warnings).toHaveLength(0);

    const same = snapshotEffectiveAt(snapshot, at("2026-05-30T01:00:00+08:00"));
    expect(same.endedCount).toBe(0);
    expect(same.snapshot).toBe(snapshot);
  });
});

describe("source problems and the answer card's time line", () => {
  const NOW = Date.parse("2026-12-22T15:40:00+08:00");
  const LABELS: Record<SourceStatus["key"], string> = {
    warnings: "縣市天氣警特報",
    rainfall: "自動雨量站雨量資料",
    weather: "自動氣象站觀測資料",
    earthquake: "顯著有感地震縣市震度",
    typhoon: "熱帶氣旋路徑",
  };
  function source(key: SourceStatus["key"], overrides: Partial<SourceStatus> = {}): SourceStatus {
    return {
      key,
      id: key,
      label: LABELS[key],
      url: "https://example.test",
      status: "success",
      provenance: "live",
      updatedAt: "2026-12-22T15:30:00+08:00",
      fetchedAt: "2026-12-22T15:35:00+08:00",
      stale: false,
      ...overrides,
    };
  }
  function load(sources: SourceStatus[], coverage: "current" | "cached" = "current"): RiskDashboardLoadResult {
    return {
      snapshot: null,
      sources,
      warnings: {
        coverage,
        currentness: "current",
        sourceUpdatedAt: "2026-12-22T10:35:00+08:00",
        fetchedAt: "2026-12-22T15:35:00+08:00",
        cacheGeneratedAt: coverage === "cached" ? "2026-12-22T14:00:00+08:00" : undefined,
      },
      degraded: sources.some((item) => item.status === "error" || item.stale),
      fatal: false,
      cacheUsed: coverage === "cached",
    };
  }
  const healthy = (["warnings", "rainfall", "weather", "earthquake"] as const).map((key) => source(key));

  it("does not report a quiet cyclone feed, and labels it neutrally", () => {
    const quiet = source("typhoon", { updatedAt: "2026-11-11T14:00:00+08:00", quiet: true });
    expect(sourceProblems(load([...healthy, quiet]), NOW)).toEqual([]);
    expect(sourceDisplay(quiet)).toEqual({ label: "無新路徑", tone: "calm" });
  });

  it("names each failing or stale source and the section it affects, without zero counts", () => {
    const problems = sourceProblems(
      load([
        source("warnings"),
        source("rainfall", { status: "error", provenance: "none", updatedAt: undefined, stale: true }),
        source("weather", { updatedAt: "2026-12-22T11:00:00+08:00", stale: true }),
        source("earthquake"),
        source("typhoon", { updatedAt: "2026-11-11T14:00:00+08:00", stale: true }),
      ]),
      NOW,
    );
    expect(problems).toEqual([
      "自動雨量站雨量資料取不到，「雨量」沒有資料",
      "自動氣象站觀測資料的資料停在 11:00，「陣風與氣溫」可能不是最新",
      "熱帶氣旋路徑的資料停在 11/11 14:00，「區域熱帶氣旋」可能不是最新",
    ]);
    expect(problems.join("")).not.toMatch(/0 個/);
  });

  it("says when one failed source was filled from the snapshot, but not for every source of a whole-page snapshot", () => {
    const filled = source("rainfall", { status: "error", provenance: "cache", cacheGeneratedAt: "2026-12-22T14:00:00+08:00" });
    expect(sourceProblems(load([source("warnings"), filled]), NOW)).toEqual([
      "自動雨量站雨量資料即時取不到，「雨量」改用 14:00 的快照",
    ]);
    const cachedPage = (["warnings", "rainfall", "weather"] as const).map((key) =>
      source(key, { provenance: "cache", cacheGeneratedAt: "2026-12-22T14:00:00+08:00" }),
    );
    expect(sourceProblems(load(cachedPage, "cached"), NOW)).toEqual([]);
  });

  it("gives publication and retrieval times once, dropping the date on the same day", () => {
    expect(warningTimeLine(load(healthy), NOW)).toEqual({
      official: "官方發布 10:35",
      retrieval: "本站取得 15:35",
      age: "5 分鐘前",
      tier: "fresh",
    });
    expect(warningTimeLine(load(healthy, "cached"), NOW)).toMatchObject({ retrieval: "快取建立 14:00", age: "1 小時前", tier: "aging" });
    const tomorrow = Date.parse("2026-12-23T09:00:00+08:00");
    expect(warningTimeLine(load(healthy), tomorrow)).toMatchObject({ official: "官方發布 12/22 10:35", retrieval: "本站取得 12/22 15:35" });
  });

  it("falls back to the last attempt when no warning data was obtained", () => {
    const unavailable: RiskDashboardLoadResult = {
      ...load(healthy),
      warnings: { coverage: "unavailable", currentness: "unknown", fetchedAt: "2026-12-22T15:35:00+08:00" },
    };
    expect(warningTimeLine(unavailable, NOW)).toEqual({ official: "官方發布時間未提供", retrieval: "最近嘗試 15:35", age: null, tier: null });
  });

  it("labels a quiet earthquake feed neutrally", () => {
    const quiet = source("earthquake", { updatedAt: "2026-10-02T03:10:00+08:00", quiet: true });
    expect(sourceDisplay(quiet)).toEqual({ label: "無新報告", tone: "calm" });
    expect(sourceProblems(load([...healthy.filter((item) => item.key !== "earthquake"), quiet]), NOW)).toEqual([]);
  });

  it("notes an observation source only where it differs from the page's own retrieval", () => {
    const live = load([...healthy]);
    expect(sourceDifference(live, "rainfall", NOW)).toBeNull();

    const stale = load([source("warnings"), source("rainfall", { updatedAt: "2026-12-22T11:00:00+08:00", stale: true })]);
    expect(sourceDifference(stale, "rainfall", NOW)).toBe("測站資料停在 11:00，可能不是最新");

    const filled = load([source("warnings"), source("rainfall", { status: "error", provenance: "cache", cacheGeneratedAt: "2026-12-22T14:00:00+08:00" })]);
    expect(sourceDifference(filled, "rainfall", NOW)).toBe("即時取不到，改用 14:00 的快照");

    const missing = load([source("warnings"), source("rainfall", { status: "error", provenance: "none", updatedAt: undefined, stale: true })]);
    expect(sourceDifference(missing, "rainfall", NOW)).toBe("這次沒有取得這個來源");

    // A whole-page snapshot: rows from the same snapshot need no note; a live row says so.
    const snapshotSource = { provenance: "cache" as const, cacheGeneratedAt: "2026-12-22T14:00:00+08:00" };
    const cachedPage = load([source("warnings", snapshotSource), source("rainfall", snapshotSource), source("weather")], "cached");
    expect(sourceDifference(cachedPage, "rainfall", NOW)).toBeNull();
    expect(sourceDifference(cachedPage, "weather", NOW)).toBe("直接取得 15:35");
  });

  it("drops the year only within the current year", () => {
    expect(formatShortDateTime("2026-12-22T15:35:00+08:00", NOW)).toBe("15:35");
    expect(formatShortDateTime("2026-10-02T03:10:00+08:00", NOW)).toBe("10/02 03:10");
    expect(formatShortDateTime("2025-10-02T03:10:00+08:00", NOW)).toBe(formatDateTime("2025-10-02T03:10:00+08:00"));
    expect(formatShortDateTime("2025-10-02T03:10:00+08:00", NOW)).toContain("2025");
  });
});
