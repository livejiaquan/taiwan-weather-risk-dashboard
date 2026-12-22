import { act, cleanup, fireEvent, render, screen, waitFor, within, type MatcherFunction } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../App";
import {
  loadCachedRiskDashboardData,
  loadRiskDashboardData,
  type RiskDashboardLoadResult,
  type SourceStatus,
} from "../lib/cwaClient";
import { COUNTIES, buildRiskSnapshot, type WeatherWarning } from "../lib/riskEngine";

vi.mock("../lib/cwaClient", () => ({
  loadCachedRiskDashboardData: vi.fn(),
  loadRiskDashboardData: vi.fn(),
}));

const mockedLoadCachedRiskDashboardData = vi.mocked(loadCachedRiskDashboardData);
const mockedLoadRiskDashboardData = vi.mocked(loadRiskDashboardData);

const GENERATED_AT = "2026-05-30T00:30:00+08:00";
const WARNING_UPDATED_AT = "2026-05-30T00:10:00+08:00";
const FETCHED_AT = "2026-05-29T16:30:00.000Z";

const SOURCE_FIXTURES = {
  warnings: {
    id: "W-C0033-001",
    label: "縣市天氣警特報",
    url: "https://example.test/warnings.json",
  },
  rainfall: {
    id: "O-A0002-001",
    label: "自動雨量站雨量資料",
    url: "https://example.test/rainfall.json",
  },
  weather: {
    id: "O-A0001-001",
    label: "自動氣象站觀測資料",
    url: "https://example.test/weather.json",
  },
  earthquake: {
    id: "E-A0015-005",
    label: "顯著有感地震縣市震度",
    url: "https://example.test/earthquake.json",
  },
  typhoon: {
    id: "W-C0034-005",
    label: "熱帶氣旋路徑",
    url: "https://example.test/typhoon.json",
  },
} as const;

function makeSource(
  key: SourceStatus["key"],
  overrides: Partial<SourceStatus> = {},
): SourceStatus {
  return {
    key,
    ...SOURCE_FIXTURES[key],
    status: "success",
    provenance: "live",
    updatedAt: key === "warnings" ? WARNING_UPDATED_AT : GENERATED_AT,
    fetchedAt: FETCHED_AT,
    stale: false,
    ...overrides,
  };
}

function makeSnapshot(warnings: WeatherWarning[] = []) {
  return buildRiskSnapshot({
    generatedAt: GENERATED_AT,
    warnings,
    rainfallStations: [],
    weatherStations: [],
    earthquake: null,
    typhoon: null,
  });
}

function makeCurrentResult(warnings: WeatherWarning[] = []): RiskDashboardLoadResult {
  return {
    snapshot: makeSnapshot(warnings),
    sources: (Object.keys(SOURCE_FIXTURES) as SourceStatus["key"][]).map((key) => makeSource(key)),
    warnings: {
      coverage: "current",
      currentness: "current",
      sourceUpdatedAt: WARNING_UPDATED_AT,
      fetchedAt: FETCHED_AT,
    },
    degraded: false,
    fatal: false,
    cacheUsed: false,
  };
}

function makeUnavailableWarningResult(): RiskDashboardLoadResult {
  return {
    ...makeCurrentResult(),
    sources: [
      makeSource("warnings", {
        status: "error",
        provenance: "none",
        updatedAt: undefined,
        stale: true,
        error: "warning source unavailable",
      }),
      makeSource("rainfall"),
      makeSource("weather"),
      makeSource("earthquake"),
      makeSource("typhoon"),
    ],
    warnings: {
      coverage: "unavailable",
      currentness: "unknown",
      fetchedAt: FETCHED_AT,
    },
    degraded: true,
  };
}

function makeCachedEmptyWarningResult(): RiskDashboardLoadResult {
  const cacheGeneratedAt = "2026-05-30T00:20:00+08:00";
  return {
    ...makeCurrentResult(),
    sources: [
      makeSource("warnings", {
        status: "error",
        provenance: "cache",
        cacheGeneratedAt,
        error: "warning source unavailable",
      }),
      makeSource("rainfall"),
      makeSource("weather"),
      makeSource("earthquake"),
      makeSource("typhoon"),
    ],
    warnings: {
      coverage: "cached",
      currentness: "current",
      sourceUpdatedAt: WARNING_UPDATED_AT,
      fetchedAt: FETCHED_AT,
      cacheGeneratedAt,
    },
    degraded: true,
    cacheUsed: true,
  };
}

function taipeiRain(endTime: string): WeatherWarning {
  return {
    countyName: "臺北市",
    geocode: "63",
    phenomena: "大雨",
    significance: "特報",
    startTime: "2026-05-30T00:00:00+08:00",
    endTime,
    affectedAreas: ["山區"],
  };
}

/** Matches the innermost element whose whole text (across child elements) is `text`, or matches `text` as a pattern. */
function fullText(text: string | RegExp): MatcherFunction {
  const matches = (value: string | null | undefined) =>
    typeof text === "string" ? value === text : text.test(value ?? "");
  return (_content, element) =>
    Boolean(element) && matches(element?.textContent) && ![...(element?.children ?? [])].some((child) => matches(child.textContent));
}

function arrangeResult(result: RiskDashboardLoadResult, cached: RiskDashboardLoadResult | null = null) {
  mockedLoadCachedRiskDashboardData.mockResolvedValue(cached);
  mockedLoadRiskDashboardData.mockResolvedValue(result);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

describe("App trust-first warning contract", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Fixtures were fetched at 00:30 Taipei time; pin "now" a few minutes later
    // so the UI's data-age bands treat them as fresh (under 90 minutes).
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-05-30T00:35:00+08:00"));
    window.history.replaceState(null, "", "/");
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("keeps the answer for data a few hours old and labels its age in amber", async () => {
    vi.setSystemTime(new Date("2026-05-30T03:30:00+08:00"));
    window.history.replaceState(null, "", "/?county=臺北市");
    arrangeResult(makeCurrentResult([taipeiRain("2026-05-30T06:00:00+08:00")]));

    render(<App />);

    expect(await screen.findByRole("heading", { name: "臺北市 有 1 項警特報" })).toBeInTheDocument();
    expect(screen.getByText(fullText("本站取得 00:30（3 小時前）"))).toBeInTheDocument();
    expect(screen.getByText("（3 小時前）")).toHaveClass("text-advisory-ink");
    expect(screen.getByText("這些警特報仍在 CWA 標示的有效期間內。")).toBeInTheDocument();
    expect(screen.queryByText(/本站每 3–4 小時更新一次/)).not.toBeInTheDocument();
    expect(screen.queryByText(/警特報狀態待確認/)).not.toBeInTheDocument();
  });

  it("drops a warning whose own validity ended after the snapshot was taken", async () => {
    vi.setSystemTime(new Date("2026-05-30T03:30:00+08:00"));
    window.history.replaceState(null, "", "/?county=臺北市");
    arrangeResult(makeCurrentResult([taipeiRain("2026-05-30T02:00:00+08:00")]));

    render(<App />);

    expect(await screen.findByRole("heading", { name: "臺北市 未列有效縣市警特報" })).toBeInTheDocument();
    expect(screen.getByText("另有 1 項已在資料時間之後到期，未列入。")).toBeInTheDocument();
  });

  it("points to the official source once data is more than six hours old, still showing the answer", async () => {
    vi.setSystemTime(new Date("2026-05-30T08:40:00+08:00"));
    window.history.replaceState(null, "", "/?county=臺北市");
    arrangeResult(makeCurrentResult());

    render(<App />);

    expect(await screen.findByRole("heading", { name: "臺北市 未列有效縣市警特報" })).toBeInTheDocument();
    expect(screen.getByText(fullText("本站取得 00:30（8 小時前）"))).toBeInTheDocument();
    expect(screen.getByText(/本站每 3–4 小時更新一次/)).toBeInTheDocument();
  });

  it("draws no conclusion from data more than 24 hours old but keeps it on screen", async () => {
    vi.setSystemTime(new Date("2026-05-31T01:00:00+08:00"));
    window.history.replaceState(null, "", "/?county=臺北市");
    arrangeResult(makeCurrentResult());

    render(<App />);

    expect(await screen.findByRole("heading", { name: "無法確認 臺北市 現況" })).toBeInTheDocument();
    expect(screen.getByText("這是 24 小時前的資料。")).toBeInTheDocument();
    expect(screen.getByText(fullText("本站取得 05/30 00:30（1 天前）"))).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "最後一筆資料中的警特報" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "臺北市 未列有效縣市警特報" })).not.toBeInTheDocument();
  });

  it("counts distinct counties when one county has two warnings of the same kind", async () => {
    const base = { countyName: "臺北市", geocode: "63", phenomena: "大雨", significance: "特報", affectedAreas: ["山區"] };
    arrangeResult(
      makeCurrentResult([
        { ...base, startTime: "2026-05-30T00:00:00+08:00", endTime: "2026-05-30T02:00:00+08:00" },
        { ...base, startTime: "2026-05-30T00:20:00+08:00", endTime: "2026-05-30T03:00:00+08:00" },
      ]),
    );

    render(<App />);

    expect(await screen.findByText("1 個縣市：臺北市")).toBeInTheDocument();
  });

  it("provides a keyboard skip link to the destination warning check", () => {
    mockedLoadCachedRiskDashboardData.mockReturnValue(new Promise(() => {}));
    mockedLoadRiskDashboardData.mockReturnValue(new Promise(() => {}));

    render(<App />);

    expect(screen.getByRole("link", { name: "跳到主要內容" })).toHaveAttribute(
      "href",
      "#county-focus",
    );
    expect(document.getElementById("county-focus")).toHaveAttribute("tabindex", "-1");
  });

  it("keeps the first loading paint neutral until official warning data is confirmed", () => {
    window.history.replaceState(null, "", "/?county=臺北市");
    mockedLoadCachedRiskDashboardData.mockReturnValue(new Promise(() => {}));
    mockedLoadRiskDashboardData.mockReturnValue(new Promise(() => {}));

    render(<App />);

    expect(screen.getByRole("heading", { name: "正在確認官方警特報" })).toBeInTheDocument();
    expect(screen.getByText(/資料確認完成前，本站不會顯示沒有警報或其他結論/)).toBeInTheDocument();
    expect(screen.getByText(/正在整理 CWA 警特報與觀測資料/)).toBeInTheDocument();
    expect(screen.queryByText(/未列有效縣市警特報/)).not.toBeInTheDocument();
    expect(screen.queryByText("整體安全")).not.toBeInTheDocument();
    expect(screen.queryByText(/官方來源讀取正常/)).not.toBeInTheDocument();
  });

  it("starts direct official retrieval immediately even when cache is still pending", async () => {
    window.history.replaceState(null, "", "/?county=臺北市");
    const cache = deferred<RiskDashboardLoadResult | null>();
    mockedLoadCachedRiskDashboardData.mockReturnValue(cache.promise);
    mockedLoadRiskDashboardData.mockResolvedValue(makeCurrentResult());

    render(<App />);

    expect(mockedLoadCachedRiskDashboardData).toHaveBeenCalledOnce();
    expect(mockedLoadRiskDashboardData).toHaveBeenCalledOnce();
    expect(await screen.findByRole("heading", { name: "臺北市 未列有效縣市警特報" })).toBeInTheDocument();

    await act(async () => {
      cache.resolve(makeCachedEmptyWarningResult());
      await cache.promise;
    });
    expect(screen.getByRole("heading", { name: "臺北市 未列有效縣市警特報" })).toBeInTheDocument();
    expect(screen.getByText(fullText("本站取得 00:30（5 分鐘前）"))).toBeInTheDocument();
    expect(screen.queryByText(fullText(/快取建立 00:20/))).not.toBeInTheDocument();
  });

  it("does not briefly accept a cache result when cache and live settle in the same turn", async () => {
    window.history.replaceState(null, "", "/?county=臺北市");
    mockedLoadCachedRiskDashboardData.mockResolvedValue(makeCachedEmptyWarningResult());
    mockedLoadRiskDashboardData.mockResolvedValue(makeCurrentResult());

    render(<App />);

    expect(await screen.findByRole("heading", { name: "臺北市 未列有效縣市警特報" })).toBeInTheDocument();
    expect(screen.getByText(fullText("本站取得 00:30（5 分鐘前）"))).toBeInTheDocument();
    expect(screen.queryByText(fullText(/快取建立 00:20/))).not.toBeInTheDocument();
  });

  it("shows a valid cache only while live data is unresolved, then replaces it with live truth", async () => {
    window.history.replaceState(null, "", "/?county=臺北市");
    const live = deferred<RiskDashboardLoadResult>();
    mockedLoadCachedRiskDashboardData.mockResolvedValue(makeCachedEmptyWarningResult());
    mockedLoadRiskDashboardData.mockReturnValue(live.promise);

    render(<App />);

    expect(await screen.findByText(fullText("快取建立 00:20（15 分鐘前）"))).toBeInTheDocument();
    await act(async () => {
      live.resolve(makeCurrentResult());
      await live.promise;
    });
    expect(await screen.findByRole("heading", { name: "臺北市 未列有效縣市警特報" })).toBeInTheDocument();
    expect(screen.queryByText(fullText(/快取建立 00:20/))).not.toBeInTheDocument();
  });

  it("replaces an interim cache with the fail-closed fatal state when live cannot confirm warnings", async () => {
    window.history.replaceState(null, "", "/?county=臺北市");
    const live = deferred<RiskDashboardLoadResult>();
    const fatalResult: RiskDashboardLoadResult = {
      ...makeUnavailableWarningResult(),
      snapshot: null,
      fatal: true,
    };
    mockedLoadCachedRiskDashboardData.mockResolvedValue(makeCachedEmptyWarningResult());
    mockedLoadRiskDashboardData.mockReturnValue(live.promise);

    render(<App />);

    expect(await screen.findByText(fullText("快取建立 00:20（15 分鐘前）"))).toBeInTheDocument();
    await act(async () => {
      live.resolve(fatalResult);
      await live.promise;
    });
    expect(await screen.findByRole("heading", { name: "目前無法確認官方警特報" })).toBeInTheDocument();
    expect(screen.getByText(/無法取得 CWA 即時資料，也沒有在時效內的可用快取/)).toBeInTheDocument();
    expect(screen.queryByText(fullText(/快取建立 00:20/))).not.toBeInTheDocument();
    expect(screen.queryByText("整體安全")).not.toBeInTheDocument();
  });

  it("keeps a newer manual refresh authoritative when an older live request settles late", async () => {
    window.history.replaceState(null, "", "/?county=臺北市");
    const initialLive = deferred<RiskDashboardLoadResult>();
    const refreshedWarning: WeatherWarning = {
      countyName: "臺北市",
      geocode: "63",
      phenomena: "豪雨",
      significance: "特報",
      startTime: "2026-05-30T00:00:00+08:00",
      endTime: "2026-05-30T02:00:00+08:00",
      affectedAreas: ["山區"],
    };
    mockedLoadCachedRiskDashboardData.mockResolvedValue(makeCachedEmptyWarningResult());
    mockedLoadRiskDashboardData.mockReturnValueOnce(initialLive.promise).mockResolvedValueOnce(makeCurrentResult([refreshedWarning]));

    render(<App />);

    expect(await screen.findByText(fullText("快取建立 00:20（15 分鐘前）"))).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("button", { name: "更新資料" })[0]);
    expect(await screen.findByRole("heading", { name: "臺北市 有 1 項警特報" })).toBeInTheDocument();

    await act(async () => {
      initialLive.resolve(makeCurrentResult());
      await initialLive.promise;
    });
    expect(screen.getByRole("heading", { name: "臺北市 有 1 項警特報" })).toBeInTheDocument();
  });

  it("does not show a safe or official-normal conclusion when the warning source is unavailable", async () => {
    window.history.replaceState(null, "", "/?county=臺北市");
    arrangeResult(makeUnavailableWarningResult());

    render(<App />);

    expect(await screen.findByRole("heading", { name: "無法確認 臺北市 現況" })).toBeInTheDocument();
    expect(screen.getByText(/警特報狀態待確認/)).toBeInTheDocument();
    expect(screen.getByText(/目前無法確認官方警特報資料/)).toBeInTheDocument();
    expect(screen.queryByText("整體安全")).not.toBeInTheDocument();
    expect(screen.queryByText(/台灣目前整體天氣風險偏低/)).not.toBeInTheDocument();
    expect(screen.queryByText(/官方來源讀取正常/)).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "臺北市 未列有效縣市警特報" })).not.toBeInTheDocument();
  });

  it("shows a recent snapshot as data with its own time rather than as live confirmation", async () => {
    window.history.replaceState(null, "", "/?county=臺北市");
    const cachedResult = makeCachedEmptyWarningResult();
    arrangeResult(cachedResult, cachedResult);

    render(<App />);

    expect(await screen.findByRole("heading", { name: "臺北市 未列有效縣市警特報" })).toBeInTheDocument();
    // The age is measured from the snapshot (00:20), not from when the browser loaded it.
    expect(screen.getByText(fullText("快取建立 00:20（15 分鐘前）"))).toBeInTheDocument();
    expect(screen.getAllByText(/快取建立：.*00:20/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/本站直接取得/)).not.toBeInTheDocument();
    expect(screen.queryByText(/官方來源讀取正常/)).not.toBeInTheDocument();
  });

  it("hydrates the selected county from the URL and updates the URL when selection changes", async () => {
    window.history.replaceState(null, "", "/?county=臺北市");
    arrangeResult(makeCurrentResult());

    render(<App />);

    const countySelect = await screen.findByLabelText("今天要去哪裡？");
    expect(countySelect).toHaveValue("臺北市");
    expect(screen.getByRole("heading", { name: "臺北市 未列有效縣市警特報" })).toBeInTheDocument();
    expect(document.getElementById("county-focus")).toContainElement(countySelect);

    fireEvent.change(countySelect, { target: { value: "高雄市" } });

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "高雄市 未列有效縣市警特報" })).toBeInTheDocument();
      expect(new window.URL(window.location.href).searchParams.get("county")).toBe("高雄市");
    });
  });

  it("syncs county selection on browser back/popstate and safely ignores an invalid county", async () => {
    window.history.replaceState(null, "", "/?county=臺北市");
    arrangeResult(makeCurrentResult());

    render(<App />);

    const countySelect = await screen.findByLabelText("今天要去哪裡？");
    fireEvent.change(countySelect, { target: { value: "高雄市" } });
    expect(countySelect).toHaveValue("高雄市");

    await act(async () => {
      const navigated = new Promise<void>((resolve) => {
        window.addEventListener("popstate", () => resolve(), { once: true });
      });
      window.history.back();
      await navigated;
    });
    await waitFor(() => {
      expect(countySelect).toHaveValue("臺北市");
      expect(screen.getByRole("heading", { name: "臺北市 未列有效縣市警特報" })).toBeInTheDocument();
    });

    act(() => {
      window.history.pushState(null, "", "/?county=不存在縣市");
      window.dispatchEvent(new window.PopStateEvent("popstate"));
    });
    await waitFor(() => {
      expect(countySelect).toHaveValue("");
      // The nationwide count is the visible headline, and the heading carries the same text.
      expect(screen.getByRole("heading", { name: /\d+ \/ 22 縣市有警特報/ })).toBeInTheDocument();
    });
  });

  it("shows official validity, affected areas, and a clearly labeled site interpretation for current warnings", async () => {
    window.history.replaceState(null, "", "/?county=臺北市");
    const warning: WeatherWarning = {
      countyName: "臺北市",
      geocode: "63",
      phenomena: "豪雨",
      significance: "特報",
      startTime: "2026-05-30T00:00:00+08:00",
      endTime: "2026-05-30T02:00:00+08:00",
      affectedAreas: ["山區", "低窪地區"],
    };
    arrangeResult(makeCurrentResult([warning]));

    render(<App />);

    expect(await screen.findByRole("heading", { name: "臺北市 有 1 項警特報" })).toBeInTheDocument();
    expect(screen.getByText("CWA 有效警特報")).toBeInTheDocument();
    // Publication and retrieval times appear once, in the answer card's band.
    expect(screen.getAllByText(/^官方發布 00:10，$/)).toHaveLength(1);
    expect(screen.getAllByText(fullText("本站取得 00:30（5 分鐘前）"))).toHaveLength(1);

    const warningSectionHeading = screen.getByRole("heading", { name: "官方有效警特報" });
    const warningSection = warningSectionHeading.closest("section");
    expect(warningSection).toBeInstanceOf(window.HTMLElement);
    if (!(warningSection instanceof window.HTMLElement)) throw new Error("Warning section not found");
    const warningContent = within(warningSection);

    expect(warningContent.getByText("影響範圍：山區、低窪地區")).toBeInTheDocument();
    // Validity is shown once per block as a compact range; the county is a chip that switches destination.
    expect(warningContent.getByText(/00:00 – 02:00/)).toBeInTheDocument();
    expect(warningContent.getByRole("button", { name: "臺北市" })).toHaveAttribute("aria-pressed", "true");
    expect(warningContent.getByText("本站整理：")).toBeInTheDocument();
    expect(warningContent.getByRole("link", { name: /官方詳情/ })).toHaveAttribute(
      "href",
      "https://www.cwa.gov.tw/V8/C/P/Warning/W26.html",
    );
  });

  describe("nationwide first screen", () => {
    function countyWarning(countyName: string, phenomena: string, significance = "特報"): WeatherWarning {
      const county = COUNTIES.find((item) => item.countyName === countyName)!;
      return {
        countyName,
        geocode: county.geocode,
        phenomena,
        significance,
        startTime: "2026-05-30T00:00:00+08:00",
        endTime: "2026-05-30T06:00:00+08:00",
        affectedAreas: [],
      };
    }

    it("names each warning and its counties under the count, and a county switches the destination", async () => {
      arrangeResult(makeCurrentResult([countyWarning("屏東縣", "陸上強風"), countyWarning("澎湖縣", "陸上強風")]));

      render(<App />);

      const list = await screen.findByRole("list", { name: "目前有效的警特報" });
      const items = within(list).getAllByRole("listitem");
      expect(items).toHaveLength(1);
      expect(items[0]).toHaveTextContent("特報陸上強風特報：屏東縣、澎湖縣");

      fireEvent.click(within(list).getByRole("button", { name: "屏東縣" }));
      expect(await screen.findByRole("heading", { name: "屏東縣 有 1 項警特報" })).toBeInTheDocument();
      expect(new window.URL(window.location.href).searchParams.get("county")).toBe("屏東縣");
    });

    it("lists three warnings, then points to the full section for the rest", async () => {
      arrangeResult(
        makeCurrentResult([
          countyWarning("臺北市", "大雨"),
          countyWarning("新北市", "濃霧"),
          countyWarning("基隆市", "陸上強風"),
          countyWarning("宜蘭縣", "低溫"),
          countyWarning("花蓮縣", "颱風", "警報"),
          ...COUNTIES.slice(0, 8).map((county) => countyWarning(county.countyName, "豪雨")),
        ]),
      );

      render(<App />);

      const list = await screen.findByRole("list", { name: "目前有效的警特報" });
      const items = within(list).getAllByRole("listitem");
      expect(items).toHaveLength(3);
      // Alarms lead; a warning over more than six counties gives a count that links to the full list.
      expect(items[0]).toHaveTextContent("警報颱風警報");
      expect(within(items[1]).getByRole("link", { name: "8 個縣市" })).toHaveAttribute("href", "#warnings");
      expect(screen.getByRole("link", { name: "還有 3 則警特報" })).toHaveAttribute("href", "#warnings");
      expect(document.getElementById("warnings")).toContainElement(screen.getByRole("heading", { name: "官方有效警特報" }));
    });

    it("keeps the no-warning wording when nothing is in effect", async () => {
      arrangeResult(makeCurrentResult());

      render(<App />);

      expect(await screen.findByRole("heading", { name: "0 / 22 縣市有警特報" })).toBeInTheDocument();
      expect(screen.queryByRole("list", { name: "目前有效的警特報" })).not.toBeInTheDocument();
      expect(screen.getByText("選縣市，看你要去的地方。")).toBeInTheDocument();
    });

    it("folds regions without warnings into one summary row that expands in place", async () => {
      arrangeResult(makeCurrentResult([countyWarning("屏東縣", "陸上強風")]));

      render(<App />);

      const table = await screen.findByRole("table", { name: /各縣市目前的警特報/ });
      const north = within(table).getByRole("button", { name: /^北部 · 6 縣市未列警特報/ });
      expect(north).toHaveAttribute("aria-expanded", "false");
      expect(within(table).queryByRole("button", { name: "臺北市" })).not.toBeInTheDocument();
      const south = within(table).getByRole("button", { name: /^南部 · 1 \/ 5 縣市有警特報/ });
      expect(south).toHaveAttribute("aria-expanded", "true");
      expect(within(table).getByRole("rowheader", { name: "屏東縣" })).toBeInTheDocument();

      fireEvent.click(north);
      expect(north).toHaveAttribute("aria-expanded", "true");
      expect(within(table).getByRole("button", { name: "臺北市" })).toBeInTheDocument();
    });

    it("shows no source notice when the only old feed is a quiet cyclone track", async () => {
      const result = makeCurrentResult();
      result.sources = result.sources.map((source) =>
        source.key === "typhoon" ? { ...source, updatedAt: "2026-05-11T14:00:00+08:00", quiet: true } : source,
      );
      arrangeResult(result);

      render(<App />);

      await screen.findByRole("heading", { name: "0 / 22 縣市有警特報" });
      expect(screen.queryByText(/部分觀測資料不完整/)).not.toBeInTheDocument();
      expect(screen.queryByText(/個來源/)).not.toBeInTheDocument();
      expect(screen.getByText("無新路徑")).toBeInTheDocument();
      expect(screen.queryByText("來源偏舊")).not.toBeInTheDocument();
    });

    it("prints observation retrieval only where it differs, and dates an old quake neutrally", async () => {
      const result = makeCurrentResult();
      result.snapshot = buildRiskSnapshot({
        generatedAt: GENERATED_AT,
        warnings: [],
        rainfallStations: [],
        weatherStations: [],
        earthquake: { occurredAt: "2026-03-02T03:10:00+08:00", magnitude: 5, countyIntensities: [] },
        typhoon: null,
      });
      result.sources = result.sources.map((source) =>
        source.key === "earthquake"
          ? { ...source, updatedAt: "2026-03-02T03:10:00+08:00", quiet: true }
          : source.key === "weather"
            ? { ...source, updatedAt: "2026-05-29T20:00:00+08:00", stale: true }
            : source,
      );
      arrangeResult(result);

      render(<App />);

      const table = within((await screen.findByRole("heading", { name: /全台測站最大值/ })).closest("section")!);
      expect(table.queryByText(/直接取得/)).not.toBeInTheDocument();
      // Only the stale weather source gets a note, once per row it feeds.
      expect(table.getAllByText("測站資料停在 05/29 20:00，可能不是最新")).toHaveLength(2);
      expect(table.getByText("近期沒有新的顯著有感地震（最後一筆：03/02 03:10，規模 5）")).toBeInTheDocument();
      expect(screen.getByText("無新報告")).toBeInTheDocument();
    });

    it("names a failed source and the section it affects", async () => {
      const result = makeCurrentResult();
      result.sources = result.sources.map((source) =>
        source.key === "rainfall" ? { ...source, status: "error", provenance: "none", updatedAt: undefined, stale: true } : source,
      );
      result.degraded = true;
      arrangeResult(result);

      render(<App />);

      expect(await screen.findByText("警特報已直接取得，部分觀測資料不完整：")).toBeInTheDocument();
      expect(screen.getByRole("status")).toHaveTextContent("自動雨量站雨量資料取不到，「雨量」沒有資料。");
    });
  });
});
