import {
  AlertTriangle,
  CloudLightning,
  ChevronDown,
  Clock3,
  CheckCircle2,
  ChevronRight,
  ExternalLink,
  Info,
  Loader2,
  Moon,
  RefreshCw,
  Sun,
} from "lucide-react";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { TaiwanMap } from "./components/TaiwanMap";
import {
  loadCachedRiskDashboardData,
  loadRiskDashboardData,
  type RiskDashboardLoadResult,
  type SourceStatus,
} from "./lib/cwaClient";
import {
  OFFICIAL_WARNING_URL,
  actionForWarning,
  answerTitle,
  countyMapStatus,
  countyWarningPresentation,
  dataAgeTier,
  formatAge,
  formatDateTime,
  formatNumber,
  formatShortDateTime,
  formatValidityRange,
  minutesSince,
  officialWarningUrl,
  sourceDisplay,
  snapshotEffectiveAt,
  sourceDifference,
  sourceProblems,
  warningTone,
  warningViewStateAt,
  warningDataTime,
  warningTimeLine,
  type AnswerPresentation,
  type MapCountyStatus,
  type Tone,
  type WarningViewState,
} from "./lib/presentation";
import { COUNTIES, type CountyRisk, type RiskSnapshot, type WeatherWarning } from "./lib/riskEngine";

type LoadState =
  | { status: "loading"; data: RiskDashboardLoadResult | null; error: null }
  | { status: "success"; data: RiskDashboardLoadResult; error: null }
  | { status: "error"; data: RiskDashboardLoadResult | null; error: string };

const REGION_LABELS: Record<CountyRisk["region"], string> = {
  north: "北部",
  central: "中部",
  south: "南部",
  east: "東部",
  islands: "離島",
};

const REGIONS = Object.keys(REGION_LABELS) as CountyRisk["region"][];

const TONE_TEXT: Record<Tone, string> = {
  alarm: "text-alarm-ink",
  advisory: "text-advisory-ink",
  calm: "text-calm-ink",
  unknown: "text-unknown-ink",
  accent: "text-accent",
};

const TONE_BAR: Record<Tone, string> = {
  alarm: "bg-alarm",
  advisory: "bg-advisory",
  calm: "bg-calm",
  unknown: "bg-unknown",
  accent: "bg-accent",
};

// Solid status colours for the focal answer (large text, >= 3:1 in both themes).
const TONE_FOCAL: Record<Tone, string> = {
  alarm: "text-alarm",
  advisory: "text-advisory",
  calm: "text-calm-ink",
  unknown: "text-unknown-ink",
  accent: "text-accent",
};

/** Left-aligned page with JMA-like gutters (20px phone, 40px desktop). */
const PAGE = "w-full px-5 pb-16 pt-3 lg:px-10";

const TONE_CHIP: Record<Tone, string> = {
  alarm: "bg-alarm-soft text-alarm-ink",
  advisory: "bg-advisory-soft text-advisory-ink",
  calm: "bg-raised text-calm-ink",
  unknown: "bg-raised text-unknown-ink",
  accent: "bg-accent-soft text-accent",
};

// Mirrors the map's hatch so "待確認" is distinguishable without relying on colour.
const HATCH_STYLE = {
  backgroundImage: "repeating-linear-gradient(45deg, rgb(var(--surface) / 0.75) 0 1.5px, transparent 1.5px 4px)",
};

const MAP_LEGEND: Array<{ status: MapCountyStatus; label: string; hint: string }> = [
  { status: "alarm", label: "警報", hint: "例如颱風警報" },
  { status: "advisory", label: "特報", hint: "例如大雨、強風特報" },
  { status: "calm", label: "未列有效警特報", hint: "不等於安全" },
  { status: "unknown", label: "待確認", hint: "來源未確認或僅有快取" },
];

export function App() {
  const [state, setState] = useState<LoadState>({ status: "loading", data: null, error: null });
  const [selectedCountyName, setSelectedCountyName] = useState(() => countyFromUrl());
  const loadGeneration = useRef(0);
  const now = useNow();
  const [theme, toggleTheme] = useTheme();

  const load = async (preferCache = false) => {
    const generation = ++loadGeneration.current;
    const isCurrentLoad = () => loadGeneration.current === generation;
    setState((current) => ({ status: "loading", data: current.data, error: null }));

    // Start direct official retrieval immediately. Cache is a short-lived
    // interim fallback only; it must never delay or supersede the live result.
    const liveRequest = loadRiskDashboardData();
    let liveSettled = false;
    // Register this before the cache continuation. If both promises have
    // already resolved, the live microtask marks itself terminal first.
    const liveResult = liveRequest.then(
      (data) => {
        liveSettled = true;
        return data;
      },
      (error: unknown) => {
        liveSettled = true;
        throw error;
      },
    );

    if (preferCache) {
      void loadCachedRiskDashboardData()
        .then((cached) => {
          if (!isCurrentLoad() || liveSettled || !cached?.snapshot) return;
          setState({ status: "success", data: cached, error: null });
        })
        .catch(() => {
          // The direct request remains authoritative; an unavailable cache is
          // not a user-visible error by itself.
        });
    }

    try {
      const data = await liveResult;
      if (!isCurrentLoad()) return;
      if (data.fatal) {
        setState({ status: "error", data, error: "無法取得 CWA 即時資料，也沒有在時效內的可用快取。" });
      } else {
        setState({ status: "success", data, error: null });
      }
    } catch (error) {
      if (!isCurrentLoad()) return;
      setState({
        status: "error",
        data: null,
        error: error instanceof Error ? error.message : "無法載入資料。",
      });
    }
  };

  useEffect(() => {
    void load(true);
    return () => {
      // Invalidate pending cache/live promises after unmount so they cannot
      // update this App instance.
      loadGeneration.current += 1;
    };
  }, []);

  useEffect(() => {
    const syncCountyFromUrl = () => setSelectedCountyName(countyFromUrl());
    window.addEventListener("popstate", syncCountyFromUrl);
    return () => window.removeEventListener("popstate", syncCountyFromUrl);
  }, []);

  const viewState = warningViewStateAt(state.data, now);
  // Warnings whose own CWA validity ended since the snapshot was taken drop out here.
  const effective = useMemo(
    () => (state.data?.snapshot ? snapshotEffectiveAt(state.data.snapshot, now) : null),
    [state.data, now],
  );
  const snapshot = effective?.snapshot ?? null;
  const selectedCounty = snapshot?.counties.find((county) => county.countyName === selectedCountyName) ?? null;
  const isLoading = state.status === "loading";

  const mapStatuses = useMemo(() => {
    const statuses: Record<string, MapCountyStatus> = {};
    for (const county of snapshot?.counties ?? []) statuses[county.countyName] = countyMapStatus(county, viewState);
    return statuses;
  }, [snapshot, viewState]);

  const selectCounty = (countyName: string) => {
    setSelectedCountyName(countyName);
    const url = new window.URL(window.location.href);
    if (countyName) {
      url.searchParams.set("county", countyName);
    } else {
      url.searchParams.delete("county");
    }
    window.history.pushState(null, "", `${url.pathname}${url.search}${url.hash}`);
  };

  return (
    <div className="min-h-screen bg-bg text-ink">
      <a
        href="#county-focus"
        className="fixed left-4 top-4 z-50 -translate-y-24 rounded-control bg-accent px-4 py-3 font-bold text-accent-ink transition-transform focus:translate-y-0"
      >
        跳到主要內容
      </a>

      <SiteHeader
        result={state.data}
        viewState={viewState}
        isLoading={isLoading}
        now={now}
        onRefresh={() => void load()}
        theme={theme}
        onToggleTheme={toggleTheme}
      />

      {/* Layout rhythm: left-aligned page, a wide list column and a narrow map column (docs/design.md). */}
      <main className={PAGE}>
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1043px)_320px] lg:items-start">
          <section id="county-focus" tabIndex={-1} aria-label="目的地警特報" className="min-w-0 scroll-mt-16 focus:outline-none">
            <Breadcrumb selectedCountyName={selectedCountyName} onSelectCounty={selectCounty} />
            <AnswerTable
              state={state}
              viewState={viewState}
              result={state.data}
              snapshot={snapshot}
              endedCount={effective?.endedCount ?? 0}
              now={now}
              selectedCounty={selectedCounty}
              selectedCountyName={selectedCountyName}
              onSelectCounty={selectCounty}
              onClearCounty={() => {
                selectCounty("");
                window.scrollTo?.({ top: 0, behavior: "smooth" });
                // The button disappears with the county; hand focus to the picker so keyboard users keep their place.
                document.getElementById("county-select")?.focus({ preventScroll: true });
              }}
            />
          </section>

          <aside className={`${isLoading && !snapshot ? "hidden lg:block" : ""} min-w-0 lg:sticky lg:top-16 lg:row-span-2`}>
            <MapPanel
              snapshot={snapshot}
              viewState={viewState}
              statuses={mapStatuses}
              selectedCountyName={selectedCountyName}
              onSelectCounty={selectCounty}
            />
          </aside>

          <div className="flex min-w-0 flex-col gap-6">
            {isLoading && !snapshot ? null : state.status === "error" && !snapshot ? (
              <FatalState error={state.error} sources={state.data?.sources ?? []} onRetry={() => void load()} />
            ) : snapshot ? (
              <>
                <StateBanner result={state.data} viewState={viewState} now={now} />
                <NationalTable
                  counties={snapshot.counties}
                  viewState={viewState}
                  selectedCountyName={selectedCountyName}
                  onSelectCounty={selectCounty}
                />
                <WarningSection
                  warnings={snapshot.counties.flatMap((county) => county.warnings)}
                  warningState={viewState}
                  selectedCountyName={selectedCountyName}
                  now={now}
                  onSelectCounty={selectCounty}
                />
                <ObservationSection snapshot={snapshot} result={state.data} now={now} />
                <SourceFooter sources={state.data?.sources ?? []} />
              </>
            ) : (
              <EmptyState onRetry={() => void load()} />
            )}
          </div>
        </div>
      </main>
    </div>
  );
}

function SiteHeader({
  result,
  viewState,
  isLoading,
  now,
  onRefresh,
  theme,
  onToggleTheme,
}: {
  result: RiskDashboardLoadResult | null;
  viewState: WarningViewState;
  isLoading: boolean;
  now: number;
  onRefresh: () => void;
  theme: "light" | "dark";
  onToggleTheme: () => void;
}) {
  return (
    // A solid brand bar with divided items, after the JMA navigation bar.
    <header className="sticky top-0 z-40 bg-brand text-white shadow-[0_1px_3px_rgb(211_214_221)] dark:shadow-none">
      <div className="flex h-12 items-stretch lg:h-[52px]">
        <a href="./" className="flex min-w-0 items-center gap-[10px] px-3 lg:px-4" aria-label="出門前：台灣縣市警特報整理">
          <BrandMark />
          <span className="min-w-0">
            <h1 className="text-base font-semibold leading-tight tracking-[-0.01em]">出門前</h1>
            <span className="hidden text-xs font-medium leading-tight text-white/90 sm:block">台灣縣市警特報整理</span>
          </span>
        </a>
        <a
          href="#county-focus"
          className="hidden items-center border-l border-white/30 px-8 text-base font-bold md:flex"
        >
          縣市警特報
        </a>
        <a href="#national-title" className="hidden items-center border-l border-white/30 px-8 text-base font-bold md:flex">
          全台一覽
        </a>
        <div className="ml-auto flex items-center gap-2 border-l border-white/30 px-2 lg:px-3">
          <FreshnessPill result={result} viewState={viewState} isLoading={isLoading} now={now} />
          <button
            type="button"
            onClick={onRefresh}
            disabled={isLoading}
            aria-label={isLoading ? "正在更新資料" : "更新資料"}
            className="grid h-11 w-11 place-items-center rounded-control bg-white/15 text-white transition hover:bg-white/25 disabled:cursor-not-allowed disabled:opacity-60"
          >
            <RefreshCw strokeWidth={1.75} className={`h-5 w-5 ${isLoading ? "animate-spin" : ""}`} aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={theme === "dark" ? "切換為淺色模式" : "切換為深色模式"}
            className="grid h-11 w-11 place-items-center rounded-control bg-white/15 text-white transition hover:bg-white/25"
          >
            {theme === "dark" ? <Sun strokeWidth={1.75} className="h-5 w-5" aria-hidden="true" /> : <Moon strokeWidth={1.75} className="h-5 w-5" aria-hidden="true" />}
          </button>
        </div>
      </div>
    </header>
  );
}

/**
 * The brand mark shared with public/brand/mark.svg: a rounded square (22% radius)
 * in the site accent holding one white Lucide icon at 58% of its side.
 */
function BrandMark() {
  return (
    <span className="grid h-8 w-8 shrink-0 place-items-center rounded-[22%] bg-mark" aria-hidden="true">
      <CloudLightning className="h-[58%] w-[58%] text-white" strokeWidth={2} />
    </span>
  );
}

function FreshnessPill({
  result,
  viewState,
  isLoading,
  now,
}: {
  result: RiskDashboardLoadResult | null;
  viewState: WarningViewState;
  isLoading: boolean;
  now: number;
}) {
  const dataTime = !result || viewState === "unavailable" ? undefined : warningDataTime(result);
  const age = minutesSince(dataTime, now);
  const tier = age === null ? null : dataAgeTier(age);
  const label = isLoading ? "更新中" : !result ? "連線 CWA" : tier === null ? "無法取得資料" : tier === "fresh" ? "即時" : formatAge(age ?? 0);
  // On the brand bar: a white chip for fresh data, amber once past 90 minutes, red when nothing loads.
  const chip =
    isLoading || !result
      ? "bg-white/15 text-white"
      : tier === null
        ? "bg-alarm text-on-alarm"
        : tier === "fresh"
          ? "bg-transparent text-white"
          : "bg-advisory-soft text-advisory-ink";
  const title = dataTime ? `資料時間：${formatDateTime(dataTime)}` : "目前取不到 CWA 警特報資料";

  return (
    <span
      className={`inline-flex h-8 items-center gap-2 rounded-control px-2 text-sm font-bold ${chip}`}
      title={title}
      aria-label={`資料狀態：${label}${tier === "fresh" && age !== null ? `，${formatAge(age)}` : ""}`}
    >
      {isLoading || !result ? <Loader2 strokeWidth={1.75} className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}
      {tier === "fresh" && !isLoading && result ? <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-300" aria-hidden="true" /> : null}
      <span className={isLoading || !result ? "hidden sm:inline" : ""}>{label}</span>
      {tier === "fresh" && age !== null && !isLoading ? <span className="tabular hidden font-medium sm:inline">{formatAge(age)}</span> : null}
    </span>
  );
}

/** The destination picker: one full-width control whose text lines up with the card text below. */
function Breadcrumb({ selectedCountyName, onSelectCounty }: { selectedCountyName: string; onSelectCounty: (countyName: string) => void }) {
  return (
    <div className="mb-3">
      <label htmlFor="county-select" className="sr-only">
        今天要去哪裡？
      </label>
      <div className="relative flex items-center border border-rule bg-band">
        <select
          id="county-select"
          value={selectedCountyName}
          onChange={(event) => onSelectCounty(event.target.value)}
          className="min-h-touch w-full appearance-none border-0 bg-transparent py-2 pl-4 pr-12 text-base font-bold text-ink focus-visible:outline-0 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
        >
          <option value="">全台（不選縣市）</option>
          {REGIONS.map((region) => (
            <optgroup key={region} label={REGION_LABELS[region]}>
              {COUNTIES.filter((county) => county.region === region).map((county) => (
                <option key={county.geocode} value={county.countyName}>
                  {county.countyName}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        <ChevronDown strokeWidth={1.75} className="pointer-events-none absolute right-4 h-5 w-5 text-ink" aria-hidden="true" />
      </div>
    </div>
  );
}

/** A JMA table title bar: brand colour, white text, 10px inset. */
function TitleBar({ id, children, action }: { id?: string; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex min-h-9 items-center justify-between gap-3 bg-brand px-4 py-1 text-white">
      <h2 id={id} className="text-base font-bold">
        {children}
      </h2>
      {action}
    </div>
  );
}

/** The light-blue second row that carries the update time. */
function Band({ children }: { children: ReactNode }) {
  return <div className="tabular border-t border-rule bg-band px-4 py-1 text-center text-sm">{children}</div>;
}

const LEVEL_CELL: Record<"alarm" | "advisory", string> = {
  alarm: "bg-alarm text-on-alarm",
  advisory: "bg-advisory text-on-advisory",
};

function AnswerTable({
  state,
  viewState,
  result,
  snapshot,
  endedCount,
  now,
  selectedCounty,
  selectedCountyName,
  onSelectCounty,
  onClearCounty,
}: {
  state: LoadState;
  viewState: WarningViewState;
  result: RiskDashboardLoadResult | null;
  snapshot: RiskSnapshot | null;
  endedCount: number;
  now: number;
  selectedCounty: CountyRisk | null;
  selectedCountyName: string;
  onSelectCounty: (countyName: string) => void;
  onClearCounty: () => void;
}) {
  const answer: AnswerPresentation =
    state.status === "loading" && !result
      ? {
          eyebrow: "正在連線 CWA",
          focal: ["正在確認", "官方警特報"],
          detail: "資料確認完成前，本站不會顯示沒有警報或其他結論。",
          tone: "unknown",
        }
      : countyWarningPresentation(selectedCounty, viewState, selectedCounty?.countyName ?? (selectedCountyName || undefined));
  const showWarnings = selectedCounty && viewState !== "unavailable" ? selectedCounty.warnings : [];
  const headingParts = [answer.lead, answer.focal.length > 0 ? "focal" : undefined, answer.tail].filter(Boolean);
  // Nothing chosen yet and data usable: the nationwide count is the one headline.
  const nationalHeadline = !selectedCountyName && viewState === "current" && snapshot !== null;
  // While the first load runs, the nationwide headline shows a placeholder in its place.
  const nationalLoading = !selectedCountyName && state.status === "loading" && !result;
  const compactTop = nationalHeadline || nationalLoading;
  const firstLoad = state.status === "loading" && !result;
  const nationalGroups = nationalHeadline ? groupWarnings(snapshot.counties.flatMap((county) => county.warnings)) : [];

  return (
    <article className="border border-rule bg-surface" aria-live="polite">
      <div className="flex min-h-9 items-center justify-between gap-3 bg-brand px-4 py-1 text-base font-bold text-white">
        <span>
          {/* Two unbreakable phrases: a narrow bar wraps between them, never inside 警特報. */}
          <span className="inline-block">{selectedCountyName || "全台"}的警特報</span>
          <span className="inline-block">（發布狀況）</span>
        </span>
        {selectedCountyName ? (
          <button type="button" onClick={onClearCounty} className="-my-1 -mr-2 inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center px-2 text-sm font-bold underline underline-offset-4 focus-visible:outline-white focus-visible:outline-offset-[-3px]">
            看全台
          </button>
        ) : null}
      </div>
      <Band>
        <WarningTimes result={result} isLoading={state.status === "loading"} now={now} />
      </Band>

      {/* The first-load placeholder is swapped out whole (new key) rather than resized, so
          content of varying height arriving below the headline does not count as a layout shift. */}
      <div key={firstLoad ? "first-load" : "answer"} className="border-t border-rule px-4 py-4 lg:px-6">
        {compactTop ? null : (
          <p className={`flex items-center gap-2 text-base font-bold ${TONE_TEXT[answer.tone]}`}>
            <span className={`h-3 w-3 ${TONE_BAR[answer.tone]}`} aria-hidden="true" />
            {answer.eyebrow}
          </p>
        )}
        {/* The visual heading splits into sizes and phrases; the label keeps one clean sentence for assistive tech. */}
        {/* On the nationwide view the visible count line is the heading (see NationalFigure). */}
        {compactTop ? null : (
          <h2 className="mt-2" aria-label={answerTitle(answer)}>
            {headingParts.map((part, index) => (
              <Fragment key={part}>
                {index > 0 ? " " : null}
                {part === "focal" ? (
                  <span
                    className={`block leading-tight tracking-tight ${
                      answer.tone === "calm" || (state.status === "loading" && !result) ? "text-2xl font-bold lg:text-3xl" : "text-3xl font-black min-[360px]:text-4xl lg:text-5xl"
                    } ${TONE_FOCAL[answer.tone]}`}
                  >
                    {/* Each segment is an unbreakable phrase; lines may only break between them. */}
                    {answer.focal.map((segment) => (
                      <span key={segment} className="inline-block">
                        {segment}
                      </span>
                    ))}
                  </span>
                ) : (
                  <span className="block text-xl font-bold">{part}</span>
                )}
              </Fragment>
            ))}
          </h2>
        )}
        {!selectedCountyName ? <NationalFigure result={result} snapshot={snapshot} viewState={viewState} headline={compactTop} /> : null}
        {nationalGroups.length > 0 ? <NationalWarningList groups={nationalGroups} onSelectCounty={onSelectCounty} /> : null}
        <DataAgeNote
          result={result}
          viewState={viewState}
          now={now}
          showsWarnings={selectedCountyName ? showWarnings.length > 0 : (snapshot?.national.activeWarningCountyCount ?? 0) > 0}
          endedCount={endedCount}
        />
        <p className="mt-2 max-w-2xl text-base text-muted">{nationalHeadline ? "選縣市，看你要去的地方。" : answer.detail}</p>
        {!result && state.status === "loading" && !nationalLoading ? <LoadingState withCounty={Boolean(selectedCountyName)} /> : null}
        {/* During the first load the official link sits here; the full action row (whose position depends on the warnings to come) replaces it on arrival. */}
        {firstLoad ? (
          <a
            href={OFFICIAL_WARNING_URL}
            target="_blank"
            rel="noreferrer"
            className="mt-4 inline-flex min-h-touch w-full items-center justify-center gap-2 rounded-control border border-accent bg-transparent px-5 text-base font-bold text-accent transition hover:bg-accent-soft sm:w-auto"
          >
            到 CWA 官方頁確認
            <ExternalLink strokeWidth={1.75} className="h-5 w-5" aria-hidden="true" />
          </a>
        ) : null}
      </div>

      {/* Level column + content, as in the JMA per-area table. */}
      {showWarnings.map((warning) => (
        <div key={`${warning.phenomena}-${warning.startTime}`} className="border-t border-rule pt-3 sm:grid sm:grid-cols-[8rem_minmax(0,1fr)] sm:pt-0">
          <div className={`ml-4 w-fit px-2 text-sm font-bold sm:m-0 sm:flex sm:w-auto sm:items-center sm:justify-center sm:text-base ${LEVEL_CELL[warningTone(warning)]}`}>
            {warning.significance}
          </div>
          <div className="px-4 py-2">
            <p className="flex flex-wrap items-baseline gap-x-3">
              <span className="text-lg font-bold">
                {warning.phenomena}
                {warning.significance}
              </span>
              <span className="tabular text-sm text-muted">
                {formatValidityRange(warning, now)}
              </span>
            </p>
            <p className="text-base">
              {warning.affectedAreas.length > 0
                ? `影響範圍：${warning.affectedAreas.join("、")}`
                : `影響縣市：${warning.countyName}（細部以官方公告為準）`}
            </p>
          </div>
        </div>
      ))}
      {showWarnings.length > 0 ? (
        <p className="border-t border-rule bg-band/40 px-4 py-3 text-base">
          <span className="font-bold">本站整理的下一步：</span>
          {actionForWarning(showWarnings[0])}
        </p>
      ) : null}

      {selectedCounty && viewState !== "unavailable" ? <CountyObservations county={selectedCounty} /> : null}

      {firstLoad ? null : (
        <div className="border-t border-rule px-4 py-4 lg:px-6">
          <a
            href={officialWarningUrl(showWarnings[0])}
            target="_blank"
            rel="noreferrer"
            className="inline-flex min-h-touch w-full items-center justify-center gap-2 rounded-control border border-accent bg-transparent px-5 text-base font-bold text-accent transition hover:bg-accent-soft sm:w-auto"
          >
            到 CWA 官方頁確認
            <ExternalLink strokeWidth={1.75} className="h-5 w-5" aria-hidden="true" />
          </a>
        </div>
      )}
    </article>
  );
}

/** With no destination chosen, the nationwide count is the answer. */
function NationalFigure({
  result,
  snapshot,
  viewState,
  headline,
}: {
  result: RiskDashboardLoadResult | null;
  snapshot: RiskSnapshot | null;
  viewState: WarningViewState;
  headline: boolean;
}) {
  // As the nationwide headline this line is the section's h2, so the heading and the screen say the same thing.
  const Tag = headline ? "h2" : "p";
  if (!snapshot || viewState === "unavailable") {
    // Rendered with interim text so the block keeps its height while loading.
    return (
      <Tag className={`text-xl font-bold text-muted ${headline ? "flex min-h-[2.75rem] items-center" : "mt-4"}`}>
        {!result ? "正在讀取全台警特報" : "全台狀態待確認，請以 CWA 官方頁為準"}
      </Tag>
    );
  }
  const statuses = snapshot.counties.map((county) => countyMapStatus(county, viewState));
  const tone: Tone = statuses.includes("alarm") ? "alarm" : statuses.includes("advisory") ? "advisory" : "calm";
  return (
    <Tag className={`tabular ${headline ? "" : "mt-4"}`}>
      <span className={`text-3xl font-black lg:text-5xl ${TONE_FOCAL[tone]}`}>{snapshot.national.activeWarningCountyCount}</span>{" "}
      <span className="ml-1 text-xl font-bold">/ {COUNTIES.length} 縣市有警特報</span>
    </Tag>
  );
}

/** How many warnings the nationwide card lists before pointing to the full section. */
const NATIONAL_LIST_LIMIT = 3;
/** Above this many counties a warning names a count instead of every county. */
const NATIONAL_COUNTY_LIMIT = 6;

/** The nationwide card names what is in effect and where, so the first screen answers without scrolling. */
function NationalWarningList({ groups, onSelectCounty }: { groups: WarningGroup[]; onSelectCounty: (countyName: string) => void }) {
  const shown = groups.slice(0, NATIONAL_LIST_LIMIT);
  const rest = groups.length - shown.length;
  const selectAndReveal = (countyName: string) => {
    onSelectCounty(countyName);
    document.getElementById("county-focus")?.scrollIntoView?.({ behavior: "smooth", block: "start" });
  };

  return (
    <div className="mt-3">
      <ul className="border-y border-line" aria-label="目前有效的警特報">
        {shown.map((group) => {
          const counties = [...new Set(group.warnings.map((warning) => warning.countyName))];
          return (
            <li key={group.key} className="flex flex-wrap items-center gap-x-3 border-t border-line py-1 first:border-t-0">
              <span className="flex items-center gap-2">
                <span className={`shrink-0 px-2 text-sm font-bold ${LEVEL_CELL[group.tone]}`}>{group.tone === "alarm" ? "警報" : "特報"}</span>
                <span className="text-base font-bold">
                  {group.title}
                  <span className="sr-only">：</span>
                </span>
              </span>
              {counties.length > NATIONAL_COUNTY_LIMIT ? (
                <a href="#warnings" className="inline-flex min-h-touch items-center text-base font-bold text-accent underline underline-offset-4">
                  {counties.length === COUNTIES.length ? `全台 ${counties.length} 縣市` : `${counties.length} 個縣市`}
                </a>
              ) : (
                <span className="inline-flex flex-wrap items-center">
                  {counties.map((countyName, index) => (
                    <Fragment key={countyName}>
                      {index > 0 ? <span aria-hidden="true">、</span> : null}
                      <button
                        type="button"
                        onClick={() => selectAndReveal(countyName)}
                        className="inline-flex min-h-touch min-w-11 items-center justify-center text-base font-bold text-accent underline underline-offset-4 hover:bg-accent-soft"
                      >
                        {countyName}
                      </button>
                    </Fragment>
                  ))}
                </span>
              )}
            </li>
          );
        })}
      </ul>
      {rest > 0 ? (
        <a href="#warnings" className="inline-flex min-h-touch items-center text-base font-bold text-accent underline underline-offset-4">
          還有 {rest} 則警特報
        </a>
      ) : null}
    </div>
  );
}

/**
 * Notes on the data's age under the answer. The time itself is in the card's band;
 * the answer stays visible until the data is 24 hours old.
 */
function DataAgeNote({
  result,
  viewState,
  now,
  showsWarnings,
  endedCount,
}: {
  result: RiskDashboardLoadResult | null;
  viewState: WarningViewState;
  now: number;
  showsWarnings: boolean;
  endedCount: number;
}) {
  const dataTime = viewState === "unavailable" ? undefined : warningDataTime(result);
  const age = minutesSince(dataTime, now);
  if (!dataTime || age === null) return null;
  const tier = dataAgeTier(age);
  if (tier === "fresh" && endedCount === 0) return null;

  return (
    <div className="mt-3 text-base">
      {tier !== "fresh" && tier !== "expired" && showsWarnings ? (
        <p className="text-muted">這些警特報仍在 CWA 標示的有效期間內。</p>
      ) : null}
      {endedCount > 0 ? <p className="text-muted">另有 {endedCount} 項已在資料時間之後到期，未列入。</p> : null}
      {tier === "old" || tier === "expired" ? (
        <p className="text-muted">
          本站每 3–4 小時更新一次，最新數據請見{" "}
          <a href={OFFICIAL_WARNING_URL} target="_blank" rel="noreferrer" className="font-semibold text-accent underline underline-offset-4">
            CWA 官方警特報
          </a>
          。
        </p>
      ) : null}
    </div>
  );
}

/** One line in the answer card's band: official publication time, then when this site took the data and how long ago. */
function WarningTimes({ result, isLoading, now }: { result: RiskDashboardLoadResult | null; isLoading: boolean; now: number }) {
  if (!result) return <>{isLoading ? "正在讀取資料時間" : "資料時間未提供"}</>;
  const line = warningTimeLine(result, now);
  return (
    <>
      {/* Two unbreakable phrases; a narrow band wraps after the comma, never inside a time. */}
      <span className="inline-block">
        {line.official}
        {line.retrieval ? "，" : null}
      </span>
      {line.retrieval ? (
        <span className="inline-block">
          {line.retrieval}
          {line.age ? (
            // Amber once the data is past the fresh band (90 minutes).
            <span className={line.tier === "fresh" ? "" : "font-bold text-advisory-ink"}>（{line.age}）</span>
          ) : null}
        </span>
      ) : null}
    </>
  );
}

function CountyObservations({ county }: { county: CountyRisk }) {
  const items = [
    { label: "1 小時雨量", value: county.metrics.maxPast1h, unit: "mm" },
    { label: "24 小時雨量", value: county.metrics.maxPast24h, unit: "mm" },
    { label: "最大陣風", value: county.metrics.maxGustSpeed, unit: "m/s" },
    { label: "最高溫", value: county.metrics.maxTemperature, unit: "°C" },
  ];
  return (
    <div className="border-t border-rule">
      <p className="bg-band px-4 py-1 text-center text-sm">{county.countyName}測站最大值（觀測脈絡，不是官方判定）</p>
      <dl className="grid grid-cols-2 border-t border-rule sm:grid-cols-4">
        {items.map((item, index) => (
          <div key={item.label} className={`px-4 py-3 ${["", "border-l border-rule", "sm:border-l sm:border-rule", "border-l border-rule"][index]} ${index >= 2 ? "border-t border-rule sm:border-t-0" : ""}`}>
            <dt className="text-sm text-muted">{item.label}</dt>
            <dd className="tabular flex items-baseline gap-1">
              <span className="text-xl font-bold">{formatNumber(item.value)}</span>
              {item.value === undefined ? null : <span className="text-sm text-muted">{item.unit}</span>}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

const HAZARD_COLUMNS = [
  { key: "typhoon", label: "颱風", test: (phenomena: string) => phenomena.includes("颱風") },
  { key: "rain", label: "豪大雨", test: (phenomena: string) => phenomena.includes("雨") },
  { key: "wind", label: "強風", test: (phenomena: string) => phenomena.includes("風") && !phenomena.includes("颱風") },
  { key: "temperature", label: "高低溫", test: (phenomena: string) => phenomena.includes("溫") },
  { key: "fog", label: "濃霧", test: (phenomena: string) => phenomena.includes("霧") },
] as const;

function hazardCell(county: CountyRisk, test: (phenomena: string) => boolean): "alarm" | "advisory" | null {
  const matches = county.warnings.filter((warning) => test(warning.phenomena));
  if (matches.length === 0) return null;
  return matches.some((warning) => warningTone(warning) === "alarm") ? "alarm" : "advisory";
}

/** The JMA nationwide grid: one row per county, one coloured cell per hazard. */
function NationalTable({
  counties,
  viewState,
  selectedCountyName,
  onSelectCounty,
}: {
  counties: CountyRisk[];
  viewState: WarningViewState;
  selectedCountyName: string;
  onSelectCounty: (countyName: string) => void;
}) {
  const selectAndReveal = (countyName: string) => {
    onSelectCounty(countyName);
    document.getElementById("county-focus")?.scrollIntoView?.({ behavior: "smooth", block: "start" });
  };
  // Only data within 24 hours may show an empty cell as "none listed".
  const conclusive = viewState === "current";
  // Regions the reader opened or closed; others follow the default below.
  const [toggled, setToggled] = useState<Partial<Record<CountyRisk["region"], boolean>>>({});

  return (
    <section aria-labelledby="national-title" className="border border-rule bg-surface">
      <TitleBar id="national-title">全台縣市警特報（各縣市）</TitleBar>
      <Band>色塊：紅＝警報、橙＝特報；空白＝未列。點縣市名稱可切換目的地。</Band>
      <div className="overflow-x-auto">
        <table className="w-full table-fixed border-collapse text-center sm:min-w-[34rem]">
          <caption className="sr-only">各縣市目前的警特報，依災害類別分欄；沒有警特報的分區預設收合</caption>
          <thead>
            <tr className="bg-band">
              <th scope="col" className="w-[32%] border-t-2 border-rule px-3 py-2 text-left text-sm font-normal text-muted min-[360px]:px-4 sm:w-[30%]">
                縣市
              </th>
              {HAZARD_COLUMNS.map((column) => (
                <th key={column.key} scope="col" className="border-l border-t-2 border-rule px-0 py-2 text-xs font-normal min-[360px]:text-sm">
                  {column.label}
                </th>
              ))}
            </tr>
          </thead>
          {REGIONS.map((region) => {
            const regionCounties = counties.filter((county) => county.region === region);
            const listed = regionCounties.filter((county) => county.warnings.length > 0).length;
            // A calm region folds into one summary row; a region with any warning, the
            // selected county's region, or data that cannot rule warnings out stays open.
            const openByDefault = listed > 0 || !conclusive || regionCounties.some((county) => county.countyName === selectedCountyName);
            const open = toggled[region] ?? openByDefault;
            const summary =
              listed > 0
                ? `${listed} / ${regionCounties.length} 縣市有警特報`
                : conclusive
                  ? `${regionCounties.length} 縣市未列警特報`
                  : `${regionCounties.length} 縣市待確認`;
            return (
              <tbody key={region}>
                <tr className="border-t border-line bg-band/60">
                  <th scope="rowgroup" colSpan={HAZARD_COLUMNS.length + 1} className="p-0 text-left text-sm">
                    <button
                      type="button"
                      aria-expanded={open}
                      onClick={() => setToggled((current) => ({ ...current, [region]: !open }))}
                      className="flex min-h-touch w-full items-center gap-2 px-3 text-left hover:bg-accent-soft min-[360px]:px-4 lg:min-h-9"
                    >
                      <span className="font-bold">{REGION_LABELS[region]}</span>
                      {open && listed === 0 && conclusive ? null : <span className="tabular font-normal text-muted">· {summary}</span>}
                      <ChevronDown
                        strokeWidth={1.75}
                        className={`ml-auto h-4 w-4 shrink-0 text-muted transition-transform ${open ? "rotate-180" : ""}`}
                        aria-hidden="true"
                      />
                    </button>
                  </th>
                </tr>
                {open
                  ? regionCounties.map((county) => (
                      <tr key={county.countyName} className="border-t border-line">
                        <th
                          scope="row"
                          className={`p-0 font-normal ${county.countyName === selectedCountyName ? "bg-accent-soft shadow-[inset_3px_0_0_rgb(var(--accent))]" : ""}`}
                        >
                          <button
                            type="button"
                            aria-pressed={county.countyName === selectedCountyName}
                            onClick={() => selectAndReveal(county.countyName)}
                            className="flex min-h-touch w-full items-center justify-between gap-1 px-3 text-left text-base font-medium hover:bg-accent-soft min-[360px]:px-4 lg:min-h-9"
                          >
                            {county.countyName}
                            <ChevronRight strokeWidth={1.75} className="hidden h-4 w-4 shrink-0 text-muted min-[360px]:block" aria-hidden="true" />
                          </button>
                        </th>
                        {HAZARD_COLUMNS.map((column) => {
                          const level = hazardCell(county, column.test);
                          return (
                            <td
                              key={column.key}
                              className={`border-l border-line text-sm font-bold ${level ? LEVEL_CELL[level] : conclusive ? "bg-transparent text-muted" : "bg-none text-muted"}`}
                              style={!level && !conclusive ? HATCH_STYLE : undefined}
                            >
                              {level === "alarm" ? "警" : level === "advisory" ? "特" : conclusive ? "" : "---"}
                              {level ? <span className="sr-only">{`${column.label}${level === "alarm" ? "警報" : "特報"}`}</span> : null}
                            </td>
                          );
                        })}
                      </tr>
                    ))
                  : null}
              </tbody>
            );
          })}
        </table>
      </div>
    </section>
  );
}

function MapPanel({
  snapshot,
  viewState,
  statuses,
  selectedCountyName,
  onSelectCounty,
}: {
  snapshot: RiskSnapshot | null;
  viewState: WarningViewState;
  statuses: Record<string, MapCountyStatus>;
  selectedCountyName: string;
  onSelectCounty: (countyName: string) => void;
}) {
  const counts = MAP_LEGEND.map((item) => ({
    ...item,
    count: snapshot ? COUNTIES.filter((county) => (statuses[county.countyName] ?? "unknown") === item.status).length : 0,
  }));
  const describe = (countyName: string) => {
    const county = snapshot?.counties.find((candidate) => candidate.countyName === countyName);
    if (!county || viewState === "unavailable") return `${countyName}：待確認`;
    if (county.warnings.length === 0) return viewState === "expired" ? `${countyName}：資料超過 24 小時，待確認` : `${countyName}：未列有效警特報`;
    return `${countyName}：${county.warnings.map((warning) => `${warning.phenomena}${warning.significance}`).join("、")}`;
  };
  return (
    <section aria-labelledby="map-title" className="border border-rule bg-surface">
      <TitleBar id="map-title">警特報地圖</TitleBar>
      {/* The time and count are in the answer card; this band says how to use the map. */}
      <Band>點縣市切換目的地；離島在左側框內。</Band>
      <div className="aspect-[360/520] w-full border-t border-rule bg-sea">
        <TaiwanMap
          statuses={statuses}
          selectedCountyName={selectedCountyName}
          hatched={viewState !== "current"}
          onSelect={onSelectCounty}
          describe={describe}
        />
      </div>
      <ul className="grid gap-2 border-t border-rule px-4 py-3" aria-label="地圖圖例">
        {counts.map((item) => (
          <li key={item.status} className="flex items-center gap-2 text-sm">
            <span
              className={`h-4 w-4 shrink-0 border border-rule ${TONE_BAR[item.status]}`}
              style={item.status === "unknown" ? HATCH_STYLE : undefined}
              aria-hidden="true"
            />
            <span className="font-bold">{item.label}</span>
            {snapshot ? <span className="tabular text-muted">{item.count}</span> : null}
            <span className="ml-auto text-muted">{item.hint}</span>
          </li>
        ))}
      </ul>
      {viewState !== "current" ? <p className="border-t border-rule px-4 py-2 text-sm text-muted">斜線表示資料尚未確認或超過 24 小時。</p> : null}
    </section>
  );
}

/** Placeholder sized like the loaded answer so the page does not jump when data arrives. */
function LoadingState({ withCounty }: { withCounty: boolean }) {
  return (
    <div className="mt-4">
      <p className="flex items-center gap-2 text-base text-muted">
        <Loader2 strokeWidth={1.75} className="h-4 w-4 animate-spin text-accent" aria-hidden="true" />
        正在整理 CWA 警特報與觀測資料
      </p>
      {withCounty ? (
        <div aria-hidden="true">
          <div className="mt-4 h-24 animate-pulse bg-raised" />
          <div className="mt-4 h-24 animate-pulse bg-raised" />
        </div>
      ) : null}
    </div>
  );
}

function FatalState({ error, sources, onRetry }: { error: string; sources: SourceStatus[]; onRetry: () => void }) {
  return (
    <section className="border border-rule bg-surface" aria-live="assertive">
      <div className="flex min-h-9 items-center gap-2 bg-alarm px-4 py-1 text-on-alarm">
        <AlertTriangle strokeWidth={1.75} className="h-5 w-5" aria-hidden="true" />
        <h2 className="text-base font-bold">目前無法確認官方警特報</h2>
      </div>
      <div className="flex flex-col gap-4 px-4 py-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <p className="text-base text-muted">{error}</p>
          <a href={OFFICIAL_WARNING_URL} target="_blank" rel="noreferrer" className="mt-2 inline-flex min-h-touch items-center gap-2 text-base font-bold text-accent underline underline-offset-4">
            直接查看 CWA 官方警特報
            <ExternalLink strokeWidth={1.75} className="h-4 w-4" aria-hidden="true" />
          </a>
        </div>
        <button
          type="button"
          onClick={() => onRetry()}
          className="inline-flex min-h-touch items-center justify-center gap-2 rounded-control bg-brand px-4 text-base font-bold text-white"
        >
          <RefreshCw strokeWidth={1.75} className="h-5 w-5" aria-hidden="true" />
          重新讀取
        </button>
      </div>
      {sources.length > 0 ? <SourceList sources={sources} /> : null}
    </section>
  );
}

function EmptyState({ onRetry }: { onRetry: () => void }) {
  return (
    <section className="border border-rule bg-surface">
      <TitleBar>目前沒有可顯示的資料</TitleBar>
      <div className="px-4 py-4">
        <p className="text-base text-muted">來源可能暫時沒有資料或網路連線中斷；這不代表目前沒有警特報。</p>
        <button type="button" onClick={() => onRetry()} className="mt-4 inline-flex min-h-touch items-center justify-center gap-2 rounded-control bg-brand px-4 text-base font-bold text-white">
          <RefreshCw strokeWidth={1.75} className="h-5 w-5" aria-hidden="true" />
          重新讀取
        </button>
      </div>
    </section>
  );
}

function StateBanner({
  result,
  viewState,
  now,
}: {
  result: RiskDashboardLoadResult | null;
  viewState: WarningViewState;
  now: number;
}) {
  if (!result) return null;

  const dataTime = warningDataTime(result);
  // Only sources that actually failed or are unexpectedly old, each naming the section it affects.
  const problems = sourceProblems(result, now);
  const problemText = problems.length > 0 ? `${problems.join("；")}。` : "";

  const banner =
    viewState === "unavailable"
      ? {
          tone: "alarm" as Tone,
          icon: AlertTriangle,
          strong: "警特報狀態待確認。",
          body: "來源無法取得或資料時間偏舊，因此頁面不會顯示「安全」或「無警報」結論。請先查看 CWA 官方頁。",
        }
      : viewState === "expired"
        ? {
            tone: "advisory" as Tone,
            icon: Clock3,
            strong: "這是 24 小時前的資料。",
            body: ` 自動更新排程延遲，最後成功更新 ${dataTime ? formatDateTime(dataTime) : "時間未提供"}；要看最新請到 CWA 官方網站。`,
          }
        : result.warnings.coverage === "cached"
          ? {
              tone: "calm" as Tone,
              icon: Info,
              strong: "目前顯示本站快照；即時來源暫時取不到。",
              body: problemText,
            }
          : problems.length > 0
            ? {
                tone: "calm" as Tone,
                icon: Info,
                strong: "警特報已直接取得，部分觀測資料不完整：",
                body: problemText,
              }
            : null;

  if (!banner) return null;

  return (
    <div className={`flex items-start gap-3 border border-rule px-4 py-3 text-base ${TONE_CHIP[banner.tone]}`} role="status">
      <banner.icon strokeWidth={1.75} className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
      <div>
        <span className="font-bold">{banner.strong}</span>
        {banner.body}
      </div>
    </div>
  );
}

interface WarningGroup {
  key: string;
  title: string;
  tone: "alarm" | "advisory";
  warnings: WeatherWarning[];
}

function WarningSection({
  warnings,
  warningState,
  selectedCountyName,
  now,
  onSelectCounty,
}: {
  warnings: WeatherWarning[];
  warningState: WarningViewState;
  selectedCountyName: string;
  now: number;
  onSelectCounty: (countyName: string) => void;
}) {
  const groups = useMemo(() => groupWarnings(warnings), [warnings]);

  return (
    // Same data as the answer card, so its publication and retrieval times are not repeated here.
    <section id="warnings" aria-labelledby="warning-section-title" className="scroll-mt-16 border border-rule bg-surface">
      <TitleBar id="warning-section-title">{warningState === "expired" ? "最後一筆資料中的警特報" : "官方有效警特報"}</TitleBar>

      {warningState === "unavailable" ? (
        <Notice tone="alarm">目前無法確認官方警特報資料；頁面不會把空資料解讀成沒有警報。</Notice>
      ) : groups.length === 0 ? (
        warningState === "expired" ? (
          <Notice tone="advisory">24 小時前的資料沒有列出有效警特報，但這不能代表現在沒有警報，請到 CWA 官方頁確認。</Notice>
        ) : (
          <Notice tone="calm">截至資料時間，這份 CWA 縣市警特報資料未列出仍有效的警示。這不是對其他災害或行程安全的保證。</Notice>
        )
      ) : (
        groups.map((group) => (
          <WarningGroupRows key={group.key} group={group} selectedCountyName={selectedCountyName} now={now} onSelectCounty={onSelectCounty} />
        ))
      )}
    </section>
  );
}

/** Counties that share the same note and validity window, listed once as tappable chips. */
interface WarningBlock {
  key: string;
  note: string;
  validity: string;
  counties: string[];
}

function buildBlocks(group: WarningGroup, selectedCountyName: string, now: number): WarningBlock[] {
  const blocks = new Map<string, WarningBlock>();
  for (const warning of group.warnings) {
    const note = warning.affectedAreas.length > 0 ? `影響範圍：${warning.affectedAreas.join("、")}` : "細部影響範圍以 CWA 公告為準";
    const validity = formatValidityRange(warning, now);
    const key = `${note}|${validity}`;
    const block = blocks.get(key) ?? { key, note, validity, counties: [] };
    if (!block.counties.includes(warning.countyName)) block.counties.push(warning.countyName);
    blocks.set(key, block);
  }
  const list = [...blocks.values()];
  // The selected county leads its chip list, and its block leads the group.
  for (const block of list) block.counties.sort((a, b) => Number(b === selectedCountyName) - Number(a === selectedCountyName));
  return list.sort(
    (a, b) =>
      Number(b.counties.includes(selectedCountyName)) - Number(a.counties.includes(selectedCountyName)) ||
      b.counties.length - a.counties.length,
  );
}

function WarningGroupRows({
  group,
  selectedCountyName,
  now,
  onSelectCounty,
}: {
  group: WarningGroup;
  selectedCountyName: string;
  now: number;
  onSelectCounty: (countyName: string) => void;
}) {
  const counties = [...new Set(group.warnings.map((warning) => warning.countyName))];
  const blocks = buildBlocks(group, selectedCountyName, now);
  const selectAndReveal = (countyName: string) => {
    onSelectCounty(countyName);
    document.getElementById("county-focus")?.scrollIntoView?.({ behavior: "smooth", block: "start" });
  };

  return (
    <article className="border-t-2 border-rule">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 bg-band px-4 py-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className={`px-2 text-sm font-bold ${LEVEL_CELL[group.tone]}`}>{group.tone === "alarm" ? "警報" : "特報"}</span>
            <h3 className="text-lg font-bold">{group.title}</h3>
          </div>
          <p className="tabular mt-1 text-sm text-muted">
            {counties.length === COUNTIES.length
              ? `全台 ${counties.length} 個縣市`
              : counties.length > 8
                ? `${counties.length} 個縣市`
                : `${counties.length} 個縣市：${counties.join("、")}`}
          </p>
        </div>
        <a
          href={officialWarningUrl(group.warnings[0])}
          target="_blank"
          rel="noreferrer"
          className="inline-flex min-h-touch items-center gap-2 rounded-control border border-rule bg-surface px-3 text-sm font-bold text-accent"
        >
          官方詳情 <ExternalLink strokeWidth={1.75} className="h-4 w-4" aria-hidden="true" />
        </a>
      </div>
      <p className="border-t border-rule px-4 py-2 text-base">
        <span className="font-bold">本站整理：</span>
        {actionForWarning(group.warnings[0])}
      </p>
      {blocks.map((block) => (
        <div key={block.key} className="border-t border-rule px-4 py-3">
          <p className="text-base">{block.note}</p>
          <p className="tabular text-sm text-muted">有效 {block.validity}</p>
          <ul className="mt-3 flex flex-wrap gap-2" aria-label={`${group.title}：${block.counties.length} 個縣市，點選切換目的地`}>
            {block.counties.map((countyName) => {
              const selected = countyName === selectedCountyName;
              return (
                <li key={countyName}>
                  <button
                    type="button"
                    aria-pressed={selected}
                    onClick={() => selectAndReveal(countyName)}
                    className={`min-h-touch rounded-control border px-3 text-base font-medium ${
                      selected ? "border-accent bg-accent font-bold text-accent-ink" : "border-rule bg-surface hover:bg-accent-soft"
                    }`}
                  >
                    {countyName}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </article>
  );
}

function ObservationSection({ snapshot, result, now }: { snapshot: RiskSnapshot; result: RiskDashboardLoadResult | null; now: number }) {
  const { rainfall, wind, temperature, earthquake, typhoon } = snapshot.sections;
  // The cyclone feed keeps its last storm after it ends; a quiet feed must not read as a current storm.
  const typhoonQuiet = result?.sources.find((source) => source.key === "typhoon")?.quiet === true;
  // Likewise the earthquake feed keeps its last significant quake; past 30 days it is not "recent".
  const earthquakeQuiet = result?.sources.find((source) => source.key === "earthquake")?.quiet === true;
  const quake = earthquake.signal?.occurredAt
    ? `${formatShortDateTime(earthquake.signal.occurredAt, now)}${earthquake.signal.magnitude ? `，規模 ${formatNumber(earthquake.signal.magnitude)}` : ""}`
    : null;
  const typhoonName = typhoon.signal ? typhoon.signal.localName ?? typhoon.signal.name ?? "未命名" : null;
  const rows = [
    { label: "1 小時雨量", item: rainfall.maxPast1h, unit: "mm", source: "rainfall" as const },
    { label: "24 小時雨量", item: rainfall.maxPast24h, unit: "mm", source: "rainfall" as const },
    { label: "最大陣風", item: wind.maxGust, unit: "m/s", source: "weather" as const },
    { label: "最高溫", item: temperature.hottest, unit: "°C", source: "weather" as const },
  ];

  return (
    <section aria-labelledby="observation-title" className="border border-rule bg-surface">
      <TitleBar id="observation-title">全台測站最大值（觀測脈絡，不是官方判定）</TitleBar>
      <Band>自動測站的當下數值，只是出門前的脈絡；不等於官方判定。</Band>
      <table className="w-full border-collapse text-left">
        <tbody>
          {rows.map((row) => (
            <tr key={row.label} className="border-t border-rule">
              <th scope="row" className="whitespace-nowrap bg-band/40 px-4 py-2 align-top text-base font-normal">
                {row.label}
              </th>
              <td className="border-l border-rule px-4 py-2">
                <span className="tabular flex items-baseline gap-1">
                  <span className="text-xl font-bold">{row.item ? formatNumber(row.item.value) : "--"}</span>
                  <span className="text-sm text-muted">{row.item ? row.unit : "無資料"}</span>
                </span>
                <span className="block text-base">{row.item ? `${row.item.countyName} ${row.item.stationName}` : "測站未回傳"}</span>
                {/* Retrieval is stated once in the answer card; a row notes it only when its source differs. */}
                {sourceDifference(result, row.source, now) ? (
                  <span className="tabular block text-sm text-advisory-ink">{sourceDifference(result, row.source, now)}</span>
                ) : null}
              </td>
            </tr>
          ))}
          <tr className="border-t border-rule">
            <th scope="row" className="whitespace-nowrap bg-band/40 px-4 py-2 align-top text-base font-normal">
              區域熱帶氣旋
            </th>
            <td className="border-l border-rule px-4 py-2 text-base">
              {typhoonQuiet
                ? `目前沒有新的路徑資料${typhoon.signal?.latestAt ? `（最後一筆：${typhoonName} ${formatShortDateTime(typhoon.signal.latestAt, now)}）` : ""}`
                : typhoon.signal
                  ? `${typhoonName}（西北太平洋與南海路徑資料；不是臺灣颱風警報）`
                  : "資料未列活動中熱帶氣旋"}
            </td>
          </tr>
          <tr className="border-t border-rule">
            <th scope="row" className="whitespace-nowrap bg-band/40 px-4 py-2 align-top text-base font-normal">
              近期有感地震
            </th>
            <td className="tabular border-l border-rule px-4 py-2 text-base">
              {earthquakeQuiet ? `近期沒有新的顯著有感地震${quake ? `（最後一筆：${quake}）` : ""}` : quake ?? "無資料"}
            </td>
          </tr>
        </tbody>
      </table>
    </section>
  );
}

function SourceFooter({ sources }: { sources: SourceStatus[] }) {
  return (
    <footer className="border border-rule bg-surface">
      <TitleBar>資料來源與限制</TitleBar>
      <div className="px-4 py-3 text-base text-muted">
        <p>本頁是民間整理工具，不是政府官方服務，也不代表中央氣象署背書；緊急狀況請依中央與地方政府發布資訊行動。</p>
        <ul className="mt-2 list-disc space-y-1 pl-6">
          <li>官方警特報是判斷目的地有無警示的主要依據。</li>
          <li>來源失敗或資料超過 24 小時時，本站不下「沒有警報」的結論。</li>
          <li>行動建議與觀測整理是本站整理，不是官方安全判定。</li>
          <li>地圖邊界：taiwan-atlas，源自內政部國土測繪中心開放資料。版面節奏參考日本氣象廳警報頁。</li>
        </ul>
        <a href="https://opendata.cwa.gov.tw/" target="_blank" rel="noreferrer" className="mt-2 inline-flex min-h-touch items-center gap-2 font-bold text-accent underline underline-offset-4">
          CWA 開放資料平臺
          <ExternalLink strokeWidth={1.75} className="h-4 w-4" aria-hidden="true" />
        </a>
      </div>
      <SourceList sources={sources} />
    </footer>
  );
}

function SourceList({ sources }: { sources: SourceStatus[] }) {
  return (
    <ul>
      {sources.map((source) => {
        const status = sourceDisplay(source);
        return (
          <li key={source.key} className="flex flex-col gap-2 border-t border-rule px-4 py-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
            <div className="min-w-0">
              <a href={source.url} target="_blank" rel="noreferrer" className="inline-flex min-h-touch items-center text-base font-bold text-ink underline-offset-4 hover:underline lg:min-h-0">
                {source.label}
              </a>
              <span className="ml-2 text-sm text-muted">{source.id}</span>
              {source.error ? <p className="mt-1 break-words text-sm text-alarm-ink">即時來源：{source.error}</p> : null}
            </div>
            <div className="flex shrink-0 items-start gap-3 sm:text-right">
              <p className="tabular text-sm text-muted sm:text-xs">
                來源時間：{source.updatedAt ? formatDateTime(source.updatedAt) : "未提供"}
                <br />
                {source.provenance === "cache"
                  ? `快取建立：${source.cacheGeneratedAt ? formatDateTime(source.cacheGeneratedAt) : "未提供"}`
                  : `本站取得：${source.fetchedAt ? formatDateTime(source.fetchedAt) : "未提供"}`}
              </p>
              <SourceChip tone={status.tone} label={status.label} />
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** Source status: green for healthy, grey for a quiet feed, yellow (distinct from the warning orange) for stale, each with an icon. */
function SourceChip({ tone, label }: { tone: Tone; label: string }) {
  const style =
    tone === "accent"
      ? "bg-emerald-50 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200"
      : tone === "advisory"
        ? "bg-yellow-100 text-yellow-900 dark:bg-yellow-950 dark:text-yellow-200"
        : TONE_CHIP[tone];
  const Icon = tone === "accent" ? CheckCircle2 : tone === "advisory" ? Clock3 : tone === "calm" ? Info : AlertTriangle;
  return (
    <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-control px-2 py-1 text-sm font-bold ${style}`}>
      <Icon strokeWidth={1.75} className="h-4 w-4" aria-hidden="true" />
      {label}
    </span>
  );
}

function Notice({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <div className={`flex items-start gap-3 border-t border-rule px-4 py-3 text-base ${TONE_CHIP[tone]}`}>
      <Clock3 strokeWidth={1.75} className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
      <div>{children}</div>
    </div>
  );
}

function groupWarnings(warnings: WeatherWarning[]): WarningGroup[] {
  const unique = warnings.filter(
    (warning, index, list) =>
      list.findIndex(
        (item) => item.countyName === warning.countyName && item.phenomena === warning.phenomena && item.startTime === warning.startTime,
      ) === index,
  );
  const groups = new Map<string, WarningGroup>();
  for (const warning of unique) {
    const key = `${warning.phenomena}${warning.significance}`;
    const group = groups.get(key) ?? { key, title: key, tone: warningTone(warning), warnings: [] };
    group.warnings.push(warning);
    groups.set(key, group);
  }
  return [...groups.values()].sort(
    (a, b) => Number(b.tone === "alarm") - Number(a.tone === "alarm") || b.warnings.length - a.warnings.length,
  );
}

function countyFromUrl(): string {
  if (typeof window === "undefined") return "";
  const countyName = new window.URL(window.location.href).searchParams.get("county") ?? "";
  return COUNTIES.some((county) => county.countyName === countyName) ? countyName : "";
}

function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}

const THEME_STORAGE_KEY = "theme";

function useTheme(): ["light" | "dark", () => void] {
  const [theme, setTheme] = useState<"light" | "dark">(() =>
    typeof document !== "undefined" && document.documentElement.classList.contains("dark") ? "dark" : "light",
  );

  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme === "dark" ? "#0b151e" : "#ecf1f4");
  }, [theme]);

  const toggle = () =>
    setTheme((current) => {
      const next = current === "dark" ? "light" : "dark";
      try {
        window.localStorage.setItem(THEME_STORAGE_KEY, next);
      } catch {
        // Storage can be blocked; the toggle still works for this visit.
      }
      return next;
    });

  return [theme, toggle];
}
