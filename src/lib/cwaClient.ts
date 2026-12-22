import {
  CWA_ENDPOINTS,
  createRiskInputFromCwaPayloads,
  normalizeEarthquakeData,
  normalizeRainfallData,
  normalizeTyphoonData,
  normalizeWeatherStationData,
  type CwaPayloads,
  type CwaSourceKey,
} from "./cwaAdapter";
import { buildRiskSnapshot, type RiskSnapshot } from "./riskEngine";
import { hasValidWarningPayload } from "./warningPayloadValidator";

interface DashboardRequestInit extends RequestInit {
  cache?: "no-store";
}

type Fetcher = (input: string, init?: DashboardRequestInit) => Promise<Response>;

export interface SourceStatus {
  key: CwaSourceKey;
  id: string;
  label: string;
  url: string;
  status: "success" | "error";
  provenance: "live" | "cache" | "none";
  updatedAt?: string;
  fetchedAt?: string;
  cacheGeneratedAt?: string;
  stale: boolean;
  /**
   * Old on purpose rather than broken: a well-formed event feed with no recent
   * event — the tropical-cyclone feed with no fix in 12 hours, or the significant
   * earthquake feed whose latest quake is older than 30 days.
   */
  quiet?: boolean;
  error?: string;
}

export interface WarningDataStatus {
  coverage: "current" | "cached" | "unavailable";
  currentness: "current" | "stale" | "unknown";
  sourceUpdatedAt?: string;
  fetchedAt?: string;
  cacheGeneratedAt?: string;
}

export interface RiskDashboardLoadResult {
  snapshot: RiskSnapshot | null;
  sources: SourceStatus[];
  warnings: WarningDataStatus;
  degraded: boolean;
  fatal: boolean;
  cacheUsed: boolean;
}

export interface LoadRiskDashboardOptions {
  fetcher?: Fetcher;
  now?: () => Date;
  timeoutMs?: number;
  retryDelayMs?: number;
  cacheUrl?: string | null;
}

interface SourceLoadSuccess {
  key: CwaSourceKey;
  payload: unknown;
  status: SourceStatus;
}

interface SourceLoadFailure {
  key: CwaSourceKey;
  payload: null;
  status: SourceStatus;
}

type SourceLoadResult = SourceLoadSuccess | SourceLoadFailure;

interface CachedDashboardData {
  generatedAt: string;
  sources?: Array<Partial<SourceStatus> & { key?: CwaSourceKey }>;
  payloads: Partial<CwaPayloads>;
}

interface CacheMergeResult {
  payloads: CwaPayloads;
  sources: SourceStatus[];
}

// The static snapshot is refreshed by a best-effort GitHub schedule (3–4 hour
// gaps in practice). Any snapshot up to a week old is loaded so the page can show
// the last data with its age; the UI decides how much to conclude from it.
const CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const INVALID_WARNING_PAYLOAD_ERROR = "Invalid warning payload schema";

const SOURCE_STALE_HOURS: Record<Exclude<CwaSourceKey, "warnings">, number> = {
  rainfall: 2,
  weather: 2,
  earthquake: 24 * 30,
  typhoon: 12,
};

const MAX_FUTURE_SKEW_MINUTES = 5;

export async function loadRiskDashboardData(
  options: LoadRiskDashboardOptions = {},
): Promise<RiskDashboardLoadResult> {
  const fetcher = options.fetcher ?? fetch;
  const now = options.now?.() ?? new Date();
  const timeoutMs = options.timeoutMs ?? 8000;
  const retryDelayMs = options.retryDelayMs ?? 250;

  const sourceResults = await Promise.all(
    (Object.keys(CWA_ENDPOINTS) as CwaSourceKey[]).map((key) =>
      loadSource(key, fetcher, now, timeoutMs, retryDelayMs),
    ),
  );

  const hasAnySuccess = sourceResults.some((result) => result.status.status === "success");

  if (!hasAnySuccess) {
    const cached = await loadCacheFallback(options.cacheUrl, fetcher, now, timeoutMs, sourceResults);
    if (cached) return cached;

    return {
      snapshot: null,
      sources: sourceResults.map((result) => result.status),
      warnings: warningDataStatus(sourceResults.map((result) => result.status)),
      degraded: true,
      fatal: true,
      cacheUsed: false,
    };
  }

  let payloads = resultsToPayloads(now, sourceResults);
  let sources = sourceResults.map((result) => result.status);
  let cacheUsed = false;

  if (options.cacheUrl !== null && sourceResults.some((result) => result.status.status === "error")) {
    const cached = await fetchCacheData(options.cacheUrl, fetcher, timeoutMs, now);
    if (cached) {
      const merged = mergeFailedSourcesFromCache(payloads, cached, sourceResults, now);
      if (merged) {
        payloads = merged.payloads;
        sources = merged.sources;
        cacheUsed = true;
      }
    }
  }

  const snapshot = buildObservationSnapshot(payloads, now);

  return {
    snapshot,
    sources,
    warnings: warningDataStatus(sources),
    degraded: sources.some((source) => source.status === "error" || source.stale),
    fatal: false,
    cacheUsed,
  };
}

export async function loadCachedRiskDashboardData(
  options: LoadRiskDashboardOptions = {},
): Promise<RiskDashboardLoadResult | null> {
  const fetcher = options.fetcher ?? fetch;
  const now = options.now?.() ?? new Date();
  const timeoutMs = options.timeoutMs ?? 8000;
  return loadCacheFallback(options.cacheUrl, fetcher, now, timeoutMs, []);
}

async function loadSource(
  key: CwaSourceKey,
  fetcher: Fetcher,
  now: Date,
  timeoutMs: number,
  retryDelayMs: number,
): Promise<SourceLoadResult> {
  const endpoint = CWA_ENDPOINTS[key];

  try {
    const payload = await fetchJsonWithRetry(endpoint.url, fetcher, timeoutMs, retryDelayMs);
    if (key === "warnings" && !hasValidWarningPayload(payload)) {
      throw new Error(INVALID_WARNING_PAYLOAD_ERROR);
    }
    if (key === "rainfall" && !hasUsableRainfallObservation(payload)) {
      throw new Error("No usable rainfall observations");
    }
    if (key === "weather" && !hasUsableWeatherObservation(payload)) {
      throw new Error("No usable weather observations");
    }
    const updatedAt = updatedAtForSource(key, payload, now);

    return {
      key,
      payload,
      status: {
        key,
        id: endpoint.id,
        label: endpoint.label,
        url: endpoint.url,
        status: "success",
        provenance: "live",
        updatedAt,
        fetchedAt: now.toISOString(),
        ...sourceFreshness(key, payload, updatedAt, now),
      },
    };
  } catch (error) {
    return {
      key,
      payload: null,
      status: {
        key,
        id: endpoint.id,
        label: endpoint.label,
        url: endpoint.url,
        status: "error",
        provenance: "none",
        fetchedAt: now.toISOString(),
        stale: true,
        error: error instanceof Error ? error.message : "Unknown source error",
      },
    };
  }
}

function hasUsableRainfallObservation(payload: unknown): boolean {
  return normalizeRainfallData(payload).some(
    (station) => station.past1h !== undefined || station.past3h !== undefined || station.past24h !== undefined,
  );
}

function hasUsableWeatherObservation(payload: unknown): boolean {
  return normalizeWeatherStationData(payload).some(
    (station) => station.temperature !== undefined || station.windSpeed !== undefined || station.gustSpeed !== undefined,
  );
}

async function fetchJsonWithRetry(
  url: string,
  fetcher: Fetcher,
  timeoutMs: number,
  retryDelayMs: number,
): Promise<unknown> {
  try {
    return await fetchJson(url, fetcher, timeoutMs);
  } catch (error) {
    if (!isTransientFetchError(error)) throw error;
    if (retryDelayMs > 0) await new Promise((resolve) => globalThis.setTimeout(resolve, retryDelayMs));
    return fetchJson(url, fetcher, timeoutMs);
  }
}

function isTransientFetchError(error: unknown): boolean {
  if (error instanceof TypeError) return true;
  if (error instanceof globalThis.DOMException && error.name === "AbortError") return true;
  return error instanceof Error && /^HTTP 5\d\d$/.test(error.message);
}

async function fetchJson(url: string, fetcher: Fetcher, timeoutMs: number): Promise<unknown> {
  const controller = new AbortController();
  const timeout = globalThis.setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetcher(url, { signal: controller.signal, cache: "no-store" });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    // Keep the abort timer active while the body is read as well as while
    // response headers are pending. A stalled JSON body must fail closed and
    // allow the bounded retry path to run.
    return await response.json();
  } finally {
    globalThis.clearTimeout(timeout);
  }
}

async function loadCacheFallback(
  cacheUrl: string | null | undefined,
  fetcher: Fetcher,
  now: Date,
  timeoutMs: number,
  failedSources: SourceLoadResult[],
): Promise<RiskDashboardLoadResult | null> {
  const cache = await fetchCacheData(cacheUrl, fetcher, timeoutMs, now);
  if (!cache) return null;

  try {
    const payloads: CwaPayloads = {
      generatedAt: now.toISOString(),
      warningPayload: payloadForSource("warnings", cache.payloads),
      rainfallPayload: payloadForSource("rainfall", cache.payloads),
      weatherPayload: payloadForSource("weather", cache.payloads),
      earthquakePayload: payloadForSource("earthquake", cache.payloads),
      typhoonPayload: payloadForSource("typhoon", cache.payloads),
    };
    const snapshot = buildObservationSnapshot(payloads, now);
    const sources = cacheSourcesToStatuses(cache.sources, payloads, cache.generatedAt, now, failedSources);

    return {
      snapshot,
      sources,
      warnings: warningDataStatus(sources),
      degraded: true,
      fatal: false,
      cacheUsed: true,
    };
  } catch {
    return null;
  }
}

async function fetchCacheData(
  cacheUrl: string | null | undefined,
  fetcher: Fetcher,
  timeoutMs: number,
  now: Date,
): Promise<CachedDashboardData | null> {
  if (cacheUrl === null) return null;

  try {
    const rawCache = await fetchJson(cacheUrl ?? "data/latest.json", fetcher, timeoutMs);
    if (!rawCache || typeof rawCache !== "object") return null;

    const cache = rawCache as Partial<CachedDashboardData>;
    if (!cache.payloads || typeof cache.payloads !== "object") return null;

    const generatedAt = optionalString(cache.generatedAt) ?? optionalString(cache.payloads.generatedAt);
    if (!generatedAt || !isCurrentCache(generatedAt, now)) return null;

    return {
      generatedAt,
      sources: Array.isArray(cache.sources) ? cache.sources : undefined,
      payloads: cache.payloads,
    };
  } catch {
    return null;
  }
}

function mergeFailedSourcesFromCache(
  livePayloads: CwaPayloads,
  cache: CachedDashboardData,
  results: SourceLoadResult[],
  now: Date,
): CacheMergeResult | null {
  const merged = { ...livePayloads };
  const cachedKeys = new Set<CwaSourceKey>();

  for (const result of results) {
    if (result.status.status !== "error") continue;

    const cachedPayload = payloadForSource(result.key, cache.payloads);
    if (cachedPayload === null) continue;

    if (result.key === "warnings") merged.warningPayload = cachedPayload;
    else if (result.key === "rainfall") merged.rainfallPayload = cachedPayload;
    else if (result.key === "weather") merged.weatherPayload = cachedPayload;
    else if (result.key === "earthquake") merged.earthquakePayload = cachedPayload;
    else merged.typhoonPayload = cachedPayload;

    cachedKeys.add(result.key);
  }

  if (cachedKeys.size === 0) return null;

  const sources = results.map((result) => {
    if (!cachedKeys.has(result.key)) return result.status;

    const cachedPayload = payloadForSource(result.key, cache.payloads);
    const updatedAt = cachedPayload === null ? undefined : updatedAtForSource(result.key, cachedPayload, now);
    return {
      ...result.status,
      provenance: "cache" as const,
      updatedAt,
      cacheGeneratedAt: cache.generatedAt,
      ...sourceFreshness(result.key, cachedPayload, updatedAt, now),
    };
  });

  return { payloads: merged, sources };
}

function cacheSourcesToStatuses(
  cachedSources: Array<Partial<SourceStatus> & { key?: CwaSourceKey }> | undefined,
  payloads: CwaPayloads,
  cacheGeneratedAt: string,
  now: Date,
  failedSources: SourceLoadResult[],
): SourceStatus[] {
  return (Object.keys(CWA_ENDPOINTS) as CwaSourceKey[]).map((key) =>
    statusForCachePayload(
      key,
      payloadForSource(key, payloads),
      now,
      cacheGeneratedAt,
      cachedSources?.find((source) => source.key === key),
      failedSources.find((result) => result.key === key)?.status,
    ),
  );
}

function payloadForSource(key: CwaSourceKey, payloads: Partial<CwaPayloads>): unknown | null {
  const payload =
    key === "warnings"
      ? payloads.warningPayload
      : key === "rainfall"
        ? payloads.rainfallPayload
        : key === "weather"
          ? payloads.weatherPayload
          : key === "earthquake"
            ? payloads.earthquakePayload
            : payloads.typhoonPayload;

  if (payload === null || payload === undefined) return null;
  if (key === "warnings" && !hasValidWarningPayload(payload)) return null;
  return payload;
}

function statusForCachePayload(
  key: CwaSourceKey,
  payload: unknown | null,
  now: Date,
  cacheGeneratedAt: string,
  cachedSource: (Partial<SourceStatus> & { key?: CwaSourceKey }) | undefined,
  liveFailure: SourceStatus | undefined,
): SourceStatus {
  const endpoint = CWA_ENDPOINTS[key];
  const payloadAvailable = payload !== null;
  const updatedAt = payloadAvailable ? updatedAtForSource(key, payload, now) : undefined;
  const reportedStatus = liveFailure?.status ?? cachedSource?.status ?? (payloadAvailable ? "success" : "error");
  const status = payloadAvailable ? reportedStatus : "error";
  const error =
    liveFailure?.error ??
    (!payloadAvailable
      ? cachedSource?.error ?? "Cache payload unavailable"
      : status === "error"
        ? cachedSource?.error
        : undefined);

  return {
    key,
    id: endpoint.id,
    label: endpoint.label,
    url: endpoint.url,
    status,
    provenance: payloadAvailable ? "cache" : "none",
    updatedAt,
    fetchedAt: liveFailure?.fetchedAt ?? cachedSource?.fetchedAt,
    cacheGeneratedAt: payloadAvailable ? cacheGeneratedAt : undefined,
    ...(payloadAvailable ? sourceFreshness(key, payload, updatedAt, now) : { stale: true }),
    error,
  };
}

function resultsToPayloads(now: Date, results: SourceLoadResult[]): CwaPayloads {
  const payloadFor = (key: CwaSourceKey) => results.find((result) => result.key === key)?.payload ?? null;

  return {
    generatedAt: now.toISOString(),
    warningPayload: payloadFor("warnings"),
    rainfallPayload: payloadFor("rainfall"),
    weatherPayload: payloadFor("weather"),
    earthquakePayload: payloadFor("earthquake"),
    typhoonPayload: payloadFor("typhoon"),
  };
}

function warningDataStatus(sources: SourceStatus[]): WarningDataStatus {
  const source = sources.find((candidate) => candidate.key === "warnings");
  const coverage: WarningDataStatus["coverage"] =
    source?.provenance === "live" && source.status === "success"
      ? "current"
      : source?.provenance === "cache"
        ? "cached"
        : "unavailable";
  const currentness: WarningDataStatus["currentness"] =
    coverage === "unavailable" ? "unknown" : source?.stale ? "stale" : "current";
  const status: WarningDataStatus = { coverage, currentness };

  if (source?.updatedAt) status.sourceUpdatedAt = source.updatedAt;
  if (source?.fetchedAt) status.fetchedAt = source.fetchedAt;
  if (source?.cacheGeneratedAt) status.cacheGeneratedAt = source.cacheGeneratedAt;

  return status;
}

function updatedAtForSource(key: CwaSourceKey, payload: unknown, now: Date): string | undefined {
  const raw = payload as any;

  if (key === "warnings") return optionalString(raw?.cwaopendata?.sent);
  if (key === "earthquake") return normalizeEarthquakeData(raw)?.occurredAt;
  if (key === "typhoon") return normalizeTyphoonData(raw)?.latestAt;
  if (key === "rainfall") {
    return latestDate(
      normalizeRainfallData(raw)
        .filter((station) => station.past1h !== undefined || station.past3h !== undefined || station.past24h !== undefined)
        .map((station) => station.observedAt)
        .filter((value): value is string => Boolean(value)),
      now,
    );
  }
  if (key === "weather") {
    return latestDate(
      normalizeWeatherStationData(raw)
        .filter((station) => station.temperature !== undefined || station.windSpeed !== undefined || station.gustSpeed !== undefined)
        .map((station) => station.observedAt)
        .filter((value): value is string => Boolean(value)),
      now,
    );
  }

  return undefined;
}

function buildObservationSnapshot(payloads: CwaPayloads, now: Date): RiskSnapshot {
  const input = createRiskInputFromCwaPayloads(payloads);
  const isPlausible = (observedAt: string | undefined, staleHours: number) => {
    if (!observedAt) return false;
    const timestamp = Date.parse(observedAt);
    return Number.isFinite(timestamp) &&
      timestamp >= now.getTime() - staleHours * 60 * 60 * 1000 &&
      timestamp <= now.getTime() + MAX_FUTURE_SKEW_MINUTES * 60 * 1000;
  };
  return buildRiskSnapshot({
    ...input,
    rainfallStations: input.rainfallStations.filter((station) => isPlausible(station.observedAt, SOURCE_STALE_HOURS.rainfall)),
    weatherStations: input.weatherStations.filter((station) => isPlausible(station.observedAt, SOURCE_STALE_HOURS.weather)),
  });
}

function latestDate(values: string[], now: Date): string | undefined {
  const latestAllowed = now.getTime() + MAX_FUTURE_SKEW_MINUTES * 60 * 1000;
  return values
    .filter((value) => {
      const timestamp = Date.parse(value);
      return Number.isFinite(timestamp) && timestamp <= latestAllowed;
    })
    .sort((a, b) => Date.parse(b) - Date.parse(a))[0];
}

function isStale(value: string | undefined, now: Date, staleHours: number): boolean {
  if (!value) return true;
  const timestamp = new Date(value).getTime();
  if (!Number.isFinite(timestamp)) return true;
  const diffHours = (now.getTime() - timestamp) / (1000 * 60 * 60);
  const futureSkewHours = MAX_FUTURE_SKEW_MINUTES / 60;
  return diffHours > staleHours || diffHours < -futureSkewHours;
}

function isSourcePayloadStale(key: CwaSourceKey, updatedAt: string | undefined, now: Date): boolean {
  // A warning feed may legitimately have an old sent time when no warning has
  // changed, but a sent time far ahead of our clock cannot confirm coverage.
  if (key === "warnings") {
    return !updatedAt || Date.parse(updatedAt) > now.getTime() + MAX_FUTURE_SKEW_MINUTES * 60 * 1000;
  }
  return isStale(updatedAt, now, SOURCE_STALE_HOURS[key]);
}

/**
 * Staleness of a loaded payload. Event feeds keep their last event long after it
 * ends: the tropical-cyclone feed its last storm's track, the significant
 * earthquake feed its last quake. An old event in a well-formed feed therefore
 * means "nothing recent" and is reported as quiet, not stale.
 */
function sourceFreshness(
  key: CwaSourceKey,
  payload: unknown,
  updatedAt: string | undefined,
  now: Date,
): Pick<SourceStatus, "stale" | "quiet"> {
  const stale = isSourcePayloadStale(key, updatedAt, now);
  if (!stale) return { stale };
  if (key === "typhoon" && hasObject(payload, "Dataset")) {
    // A well-formed cyclone feed may list no storm at all.
    if (updatedAt === undefined) return { stale: false, quiet: true };
    return isPast(updatedAt, now) ? { stale: false, quiet: true } : { stale };
  }
  if (key === "earthquake" && hasObject(payload, "Earthquake")) {
    // The earthquake feed always carries its latest quake, so a missing time is a format problem.
    return updatedAt !== undefined && isPast(updatedAt, now) ? { stale: false, quiet: true } : { stale };
  }
  return { stale };
}

/** Whether `cwaopendata[field]` is an object, i.e. the feed has its expected shape. */
function hasObject(payload: unknown, field: "Dataset" | "Earthquake"): boolean {
  const value = (payload as { cwaopendata?: Record<string, unknown> } | null)?.cwaopendata?.[field];
  return typeof value === "object" && value !== null;
}

/** Only a parseable past time can be "quiet"; an unparseable or future time stays an anomaly. */
function isPast(value: string, now: Date): boolean {
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && timestamp < now.getTime();
}

function isCurrentCache(generatedAt: string, now: Date): boolean {
  const generatedTime = new Date(generatedAt).getTime();
  const nowTime = now.getTime();
  if (!Number.isFinite(generatedTime) || !Number.isFinite(nowTime)) return false;

  const ageMs = nowTime - generatedTime;
  return ageMs >= 0 && ageMs <= CACHE_MAX_AGE_MS;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}
