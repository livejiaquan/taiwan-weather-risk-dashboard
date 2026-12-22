import { describe, expect, it } from "vitest";
import { loadCachedRiskDashboardData, loadRiskDashboardData } from "../lib/cwaClient";
import { COUNTIES, normalizeWarningData } from "../lib/riskEngine";

function warningPayloadWithLocations(location: unknown, sent = "2026-05-30T00:00:00+08:00") {
  return {
    cwaopendata: {
      sent,
      dataset: { location },
    },
  };
}

function completeWarningLocations(hazardConditionsByCounty: Record<string, unknown> = {}) {
  return COUNTIES.map(({ countyName, geocode }) => ({
    locationName: countyName,
    geocode,
    hazardConditions: hazardConditionsByCounty[countyName] ?? null,
  }));
}

function completeWarningPayload(
  sent = "2026-05-30T00:00:00+08:00",
  hazardConditionsByCounty: Record<string, unknown> = {},
) {
  return warningPayloadWithLocations(completeWarningLocations(hazardConditionsByCounty), sent);
}

function heavyRainHazard(startTime: string, endTime: string, affectedAreas?: string[]) {
  const affectedLocations = affectedAreas?.map((locationName) => ({ locationName }));

  return {
    hazards: {
      info: { phenomena: "豪雨", significance: "特報" },
      validTime: { startTime, endTime },
      ...(affectedLocations
        ? {
            hazard: {
              info: {
                affectedAreas: {
                  location: affectedLocations.length === 1 ? affectedLocations[0] : affectedLocations,
                },
              },
            },
          }
        : {}),
    },
  };
}

function validPayloadFor(url: string) {
  if (url.includes("W-C0033-001")) {
    return completeWarningPayload("2026-05-20T00:00:00+08:00");
  }
  if (url.includes("O-A0002-001")) {
    return {
      cwaopendata: {
        dataset: {
          Station: [
            {
              StationName: "測試站",
              GeoInfo: { CountyName: "臺北市" },
              ObsTime: { DateTime: "2026-05-30T00:20:00+08:00" },
              RainfallElement: { Past1hr: { Precipitation: 0 } },
            },
          ],
        },
      },
    };
  }
  if (url.includes("O-A0001-001")) {
    return {
      cwaopendata: {
        dataset: {
          Station: [{
            StationName: "測試氣象站",
            GeoInfo: { CountyName: "臺北市" },
            ObsTime: { DateTime: "2026-05-30T00:20:00+08:00" },
            WeatherElement: { AirTemperature: 25, WindSpeed: 0 },
          }],
        },
      },
    };
  }
  return { cwaopendata: { dataset: { Station: [] } } };
}

describe("warning payload parser contract", () => {
  it("still normalizes a single location object without treating it as a complete feed", () => {
    expect(COUNTIES).toHaveLength(22);
    const payload = warningPayloadWithLocations({
      locationName: "花蓮縣",
      geocode: "10015",
      hazardConditions: heavyRainHazard(
        "2026-05-29T22:41:00+08:00",
        "2026-05-30T05:00:00+08:00",
        ["花蓮縣山區"],
      ),
    });

    expect(normalizeWarningData(payload)).toEqual([
      expect.objectContaining({ countyName: "花蓮縣", affectedAreas: ["花蓮縣山區"] }),
    ]);
  });
});

describe("loadRiskDashboardData", () => {
  it("does not present a future-dated warning feed as current coverage", async () => {
    const result = await loadRiskDashboardData({
      fetcher: async (url) => new Response(JSON.stringify(
        url.includes("W-C0033-001")
          ? completeWarningPayload("2026-05-30T01:00:00+08:00")
          : validPayloadFor(url),
      )),
      now: () => new Date("2026-05-30T00:30:00+08:00"),
      cacheUrl: null,
    });

    expect(result.sources.find((source) => source.key === "warnings")).toMatchObject({
      status: "success",
      stale: true,
    });
    expect(result.warnings).toMatchObject({ coverage: "current", currentness: "stale" });
    expect(result.degraded).toBe(true);
  });

  it.each([
    { label: "empty", stations: [] },
    { label: "invalid-value", stations: [{
      StationName: "測試氣象站",
      GeoInfo: { CountyName: "臺北市" },
      WeatherElement: { AirTemperature: "X", WindSpeed: "bad" },
    }] },
  ])("rejects HTTP-success weather feeds with $label measurements", async ({ stations }) => {
    const result = await loadRiskDashboardData({
      fetcher: async (url) => new Response(JSON.stringify(
        url.includes("O-A0001-001")
          ? { cwaopendata: { dataset: { Station: stations } } }
          : validPayloadFor(url),
      )),
      now: () => new Date("2026-05-30T00:30:00+08:00"),
      cacheUrl: null,
    });

    expect(result.sources.find((source) => source.key === "weather")).toMatchObject({
      status: "error",
      provenance: "none",
      stale: true,
      error: "No usable weather observations",
    });
    expect(result.degraded).toBe(true);
    expect(result.snapshot?.sections.temperature.hottest).toBeUndefined();
  });

  it("accepts a zero wind measurement as usable weather data", async () => {
    const result = await loadRiskDashboardData({
      fetcher: async (url) => new Response(JSON.stringify(
        url.includes("O-A0001-001")
          ? { cwaopendata: { dataset: { Station: [{
            StationName: "測試氣象站",
            GeoInfo: { CountyName: "臺北市" },
            ObsTime: { DateTime: "2026-05-30T00:20:00+08:00" },
            WeatherElement: { WindSpeed: 0 },
          }] } } }
          : validPayloadFor(url),
      )),
      now: () => new Date("2026-05-30T00:30:00+08:00"),
      cacheUrl: null,
    });

    expect(result.sources.find((source) => source.key === "weather")).toMatchObject({ status: "success", stale: false });
    expect(result.snapshot?.sections.wind.maxAverage?.value).toBe(0);
  });

  it("can load the static cache directly for a fast first paint", async () => {
    const result = await loadCachedRiskDashboardData({
      fetcher: async () =>
        new Response(
          JSON.stringify({
            payloads: {
              generatedAt: "2026-05-30T00:10:00+08:00",
              warningPayload: completeWarningPayload("2026-05-30T00:00:00+08:00", {
                花蓮縣: heavyRainHazard(
                  "2026-05-29T22:41:00+08:00",
                  "2026-05-30T05:00:00+08:00",
                  ["花蓮縣山區", "花蓮縣低窪地區"],
                ),
              }),
              rainfallPayload: { cwaopendata: { dataset: { Station: [] } } },
              weatherPayload: { cwaopendata: { dataset: { Station: [] } } },
              earthquakePayload: null,
              typhoonPayload: null,
            },
          }),
        ),
      now: () => new Date("2026-05-30T00:30:00+08:00"),
    });

    expect(result).not.toBeNull();
    expect(result?.cacheUsed).toBe(true);
    expect(result?.snapshot?.national.activeWarningCountyCount).toBe(1);
    expect(result?.warnings).toMatchObject({
      coverage: "cached",
      currentness: "current",
      cacheGeneratedAt: "2026-05-30T00:10:00+08:00",
    });
    expect(result?.sources.find((source) => source.key === "warnings")).toMatchObject({
      provenance: "cache",
      cacheGeneratedAt: "2026-05-30T00:10:00+08:00",
    });
  });

  it("rejects a direct cache older than seven days using top-level generatedAt as the authority", async () => {
    const result = await loadCachedRiskDashboardData({
      fetcher: async () =>
        new Response(
          JSON.stringify({
            generatedAt: "2026-05-22T22:00:00+08:00",
            payloads: {
              generatedAt: "2026-05-30T00:20:00+08:00",
              warningPayload: completeWarningPayload("2026-05-30T00:15:00+08:00"),
              rainfallPayload: null,
              weatherPayload: null,
              earthquakePayload: null,
              typhoonPayload: null,
            },
          }),
        ),
      now: () => new Date("2026-05-30T00:30:00+08:00"),
    });

    expect(result).toBeNull();
  });

  it("accepts a snapshot hours old so the page can show it with its age", async () => {
    const result = await loadCachedRiskDashboardData({
      fetcher: async () =>
        new Response(
          JSON.stringify({
            generatedAt: "2026-05-29T16:30:00+08:00",
            payloads: {
              generatedAt: "2026-05-29T16:30:00+08:00",
              warningPayload: completeWarningPayload("2026-05-29T16:00:00+08:00"),
              rainfallPayload: null,
              weatherPayload: null,
              earthquakePayload: null,
              typhoonPayload: null,
            },
          }),
        ),
      now: () => new Date("2026-05-30T00:30:00+08:00"),
    });

    expect(result?.warnings.coverage).toBe("cached");
    expect(result?.warnings.cacheGeneratedAt).toBe("2026-05-29T16:30:00+08:00");
  });

  it("labels a cached feed with no effective warnings as cached rather than a current no-warning confirmation", async () => {
    const result = await loadCachedRiskDashboardData({
      fetcher: async () =>
        new Response(
          JSON.stringify({
            generatedAt: "2026-05-30T00:10:00+08:00",
            payloads: {
              generatedAt: "2026-05-30T00:10:00+08:00",
              warningPayload: completeWarningPayload("2026-05-30T00:05:00+08:00", {
                花蓮縣: heavyRainHazard("2026-05-29T22:00:00+08:00", "2026-05-30T00:20:00+08:00"),
              }),
              rainfallPayload: null,
              weatherPayload: null,
              earthquakePayload: null,
              typhoonPayload: null,
            },
          }),
        ),
      now: () => new Date("2026-05-30T00:30:00+08:00"),
    });

    expect(result?.snapshot?.national.activeWarningCountyCount).toBe(0);
    expect(result?.warnings.coverage).toBe("cached");
    expect(result?.warnings.coverage).not.toBe("current");
  });

  it("does not present a future-dated cached warning feed as current coverage", async () => {
    const result = await loadCachedRiskDashboardData({
      fetcher: async () => new Response(JSON.stringify({
        generatedAt: "2026-05-30T00:10:00+08:00",
        payloads: {
          warningPayload: completeWarningPayload("2026-05-30T01:00:00+08:00"),
        },
      })),
      now: () => new Date("2026-05-30T00:30:00+08:00"),
    });

    expect(result?.sources.find((source) => source.key === "warnings")).toMatchObject({
      provenance: "cache",
      stale: true,
    });
    expect(result?.warnings).toMatchObject({ coverage: "cached", currentness: "stale" });
  });

  it("allows a five-minute warning publication clock skew", async () => {
    const result = await loadRiskDashboardData({
      fetcher: async (url) => new Response(JSON.stringify(
        url.includes("W-C0033-001")
          ? completeWarningPayload("2026-05-30T00:35:00+08:00")
          : validPayloadFor(url),
      )),
      now: () => new Date("2026-05-30T00:30:00+08:00"),
      cacheUrl: null,
    });

    expect(result.warnings).toMatchObject({ coverage: "current", currentness: "current" });
  });

  it("uses fresh cache generation time for warning currentness even when sent is old", async () => {
    const result = await loadCachedRiskDashboardData({
      fetcher: async () =>
        new Response(
          JSON.stringify({
            generatedAt: "2026-05-30T00:10:00+08:00",
            payloads: {
              generatedAt: "2026-05-30T00:10:00+08:00",
              warningPayload: completeWarningPayload("2026-05-20T00:00:00+08:00"),
              rainfallPayload: null,
              weatherPayload: null,
              earthquakePayload: null,
              typhoonPayload: null,
            },
          }),
        ),
      now: () => new Date("2026-05-30T00:30:00+08:00"),
    });

    expect(result?.sources.find((source) => source.key === "warnings")).toMatchObject({
      provenance: "cache",
      updatedAt: "2026-05-20T00:00:00+08:00",
      stale: false,
      cacheGeneratedAt: "2026-05-30T00:10:00+08:00",
    });
    expect(result?.warnings).toMatchObject({
      coverage: "cached",
      currentness: "current",
      sourceUpdatedAt: "2026-05-20T00:00:00+08:00",
    });
  });

  it("does not expose an invalid cached warning payload as cached coverage", async () => {
    const completeLocations = completeWarningLocations();
    const invalidCachedWarningPayloads = [
      warningPayloadWithLocations(completeLocations.slice(0, -1), "2026-05-30T00:05:00+08:00"),
      warningPayloadWithLocations(
        completeLocations.map((location, index) =>
          index === 0 ? { ...location, hazardConditions: { unexpected: true } } : location,
        ),
        "2026-05-30T00:05:00+08:00",
      ),
    ];

    for (const warningPayload of invalidCachedWarningPayloads) {
      const result = await loadCachedRiskDashboardData({
        fetcher: async () =>
          new Response(
            JSON.stringify({
              generatedAt: "2026-05-30T00:10:00+08:00",
              payloads: {
                generatedAt: "2026-05-30T00:10:00+08:00",
                warningPayload,
                rainfallPayload: { cwaopendata: { dataset: { Station: [] } } },
                weatherPayload: null,
                earthquakePayload: null,
                typhoonPayload: null,
              },
            }),
          ),
        now: () => new Date("2026-05-30T00:30:00+08:00"),
      });

      expect(result).not.toBeNull();
      expect(result?.snapshot?.national.activeWarningCountyCount).toBe(0);
      expect(result?.sources.find((source) => source.key === "warnings")).toMatchObject({
        status: "error",
        provenance: "none",
        stale: true,
      });
      expect(result?.warnings).toEqual({ coverage: "unavailable", currentness: "unknown" });
    }
  });

  it("uses a relative static cache URL by default for project Pages deployments", async () => {
    const requests: Array<{ url: string; cache: string | undefined }> = [];

    const result = await loadRiskDashboardData({
      fetcher: async (url, init) => {
        requests.push({ url, cache: init?.cache });

        if (url !== "data/latest.json") {
          throw new Error("live source unavailable");
        }

        return new Response(
          JSON.stringify({
            payloads: {
              generatedAt: "2026-05-30T00:10:00+08:00",
              warningPayload: null,
              rainfallPayload: { cwaopendata: { dataset: { Station: [] } } },
              weatherPayload: { cwaopendata: { dataset: { Station: [] } } },
              earthquakePayload: null,
              typhoonPayload: null,
            },
          }),
        );
      },
      now: () => new Date("2026-05-30T00:30:00+08:00"),
    });

    expect(requests.map(({ url }) => url)).toContain("data/latest.json");
    expect(requests.map(({ url }) => url)).not.toContain("/data/latest.json");
    expect(requests.some(({ url }) => url !== "data/latest.json")).toBe(true);
    expect(requests.every(({ cache }) => cache === "no-store")).toBe(true);
    expect(result.cacheUsed).toBe(true);
    expect(result.fatal).toBe(false);
  });

  it("allows small source clock skew without hiding implausible future observations", async () => {
    const loadRainfallAt = (observedAt: string) =>
      loadRiskDashboardData({
        fetcher: async (url) => {
          const payload = validPayloadFor(url);
          if (url.includes("O-A0002-001")) {
            const rainfallPayload = payload as {
              cwaopendata: { dataset: { Station: Array<{ ObsTime: { DateTime: string } }> } };
            };
            rainfallPayload.cwaopendata.dataset.Station[0].ObsTime.DateTime = observedAt;
          }
          return new Response(JSON.stringify(payload));
        },
        now: () => new Date("2026-05-30T00:30:00+08:00"),
        cacheUrl: null,
      });

    const withinTolerance = await loadRainfallAt("2026-05-30T00:33:00+08:00");
    const atTolerance = await loadRainfallAt("2026-05-30T00:35:00.000+08:00");
    const beyondTolerance = await loadRainfallAt("2026-05-30T00:35:00.001+08:00");
    const implausiblyFuture = await loadRainfallAt("2026-05-30T01:00:00+08:00");

    expect(withinTolerance.sources.find((source) => source.key === "rainfall")?.stale).toBe(false);
    expect(atTolerance.sources.find((source) => source.key === "rainfall")?.stale).toBe(false);
    expect(beyondTolerance.sources.find((source) => source.key === "rainfall")?.stale).toBe(true);
    expect(implausiblyFuture.sources.find((source) => source.key === "rainfall")?.status).toBe("success");
    expect(implausiblyFuture.sources.find((source) => source.key === "rainfall")?.stale).toBe(true);
    expect(implausiblyFuture.degraded).toBe(true);
  });

  it.each(["rainfall", "weather"])("does not let a fresh value-less %s station mask stale usable readings", async (source) => {
    const result = await loadRiskDashboardData({
      fetcher: async (url) => {
        const payload = validPayloadFor(url);
        const target = source === "rainfall" ? "O-A0002-001" : "O-A0001-001";
        if (url.includes(target)) {
          const observation = payload as { cwaopendata: { dataset: { Station: Array<Record<string, unknown>> } } };
          observation.cwaopendata.dataset.Station[0].ObsTime = { DateTime: "2026-05-29T20:00:00+08:00" };
          observation.cwaopendata.dataset.Station.push({
            StationName: "缺值新測站",
            GeoInfo: { CountyName: "臺北市" },
            ObsTime: { DateTime: "2026-05-30T00:25:00+08:00" },
            ...(source === "rainfall"
              ? { RainfallElement: { Past1hr: { Precipitation: "X" } } }
              : { WeatherElement: { AirTemperature: "X", WindSpeed: "X" } }),
          });
        }
        return new Response(JSON.stringify(payload));
      },
      now: () => new Date("2026-05-30T00:30:00+08:00"),
      cacheUrl: null,
    });

    expect(result.sources.find((status) => status.key === source)).toMatchObject({
      status: "success",
      updatedAt: "2026-05-29T20:00:00+08:00",
      stale: true,
    });
    expect(result.degraded).toBe(true);
  });

  it("does not let one future-dated station mask a fresh observation source", async () => {
    const result = await loadRiskDashboardData({
      fetcher: async (url) => {
        const payload = validPayloadFor(url);
        if (url.includes("O-A0002-001")) {
          const rainfall = payload as {
            cwaopendata: { dataset: { Station: Array<Record<string, unknown>> } };
          };
          rainfall.cwaopendata.dataset.Station.push({
            StationName: "時鐘異常站",
            GeoInfo: { CountyName: "臺北市" },
            ObsTime: { DateTime: "2026-05-30T02:00:00+08:00" },
            RainfallElement: { Past1hr: { Precipitation: 100 } },
          });
        }
        return new Response(JSON.stringify(payload));
      },
      now: () => new Date("2026-05-30T00:30:00+08:00"),
      cacheUrl: null,
    });

    expect(result.sources.find((source) => source.key === "rainfall")).toMatchObject({
      status: "success",
      updatedAt: "2026-05-30T00:20:00+08:00",
      stale: false,
    });
    expect(result.snapshot?.sections.rainfall.maxPast1h?.value).toBe(0);
  });

  it("does not rank a station without an observation time beside fresh readings", async () => {
    const result = await loadRiskDashboardData({
      fetcher: async (url) => {
        const payload = validPayloadFor(url);
        if (url.includes("O-A0002-001")) {
          const rainfall = payload as { cwaopendata: { dataset: { Station: unknown[] } } };
          rainfall.cwaopendata.dataset.Station.push({
            StationName: "無時間雨量站",
            GeoInfo: { CountyName: "臺北市" },
            RainfallElement: { Past1hr: { Precipitation: 100 } },
          });
        }
        return new Response(JSON.stringify(payload));
      },
      now: () => new Date("2026-05-30T00:30:00+08:00"),
      cacheUrl: null,
    });

    expect(result.sources.find((source) => source.key === "rainfall")?.stale).toBe(false);
    expect(result.snapshot?.sections.rainfall.maxPast1h?.value).toBe(0);
    expect(result.snapshot?.counties.find((county) => county.countyName === "臺北市")?.metrics.maxPast1h).toBe(0);
  });

  it("does not rank an old station reading beside fresh observations", async () => {
    const result = await loadRiskDashboardData({
      fetcher: async (url) => {
        const payload = validPayloadFor(url);
        if (url.includes("O-A0002-001")) {
          const rainfall = payload as { cwaopendata: { dataset: { Station: unknown[] } } };
          rainfall.cwaopendata.dataset.Station.push({
            StationName: "過期雨量站",
            GeoInfo: { CountyName: "臺北市" },
            ObsTime: { DateTime: "2026-05-29T20:00:00+08:00" },
            RainfallElement: { Past1hr: { Precipitation: 100 } },
          });
        }
        return new Response(JSON.stringify(payload));
      },
      now: () => new Date("2026-05-29T16:30:00Z"),
      cacheUrl: null,
    });

    expect(result.sources.find((source) => source.key === "rainfall")?.stale).toBe(false);
    expect(result.snapshot?.sections.rainfall.maxPast1h?.value).toBe(0);
    expect(result.snapshot?.counties.find((county) => county.countyName === "臺北市")?.metrics.maxPast1h).toBe(0);
  });

  it("retries a transient live-source failure before falling back to cache", async () => {
    const attempts = new Map<string, number>();

    const result = await loadRiskDashboardData({
      fetcher: async (url) => {
        const attempt = (attempts.get(url) ?? 0) + 1;
        attempts.set(url, attempt);

        if (url.includes("O-A0002-001") && attempt === 1) {
          throw new TypeError("temporary network failure");
        }

        return new Response(JSON.stringify(validPayloadFor(url)));
      },
      now: () => new Date("2026-05-30T00:30:00+08:00"),
      retryDelayMs: 0,
    });

    expect([...attempts.entries()].find(([url]) => url.includes("O-A0002-001"))?.[1]).toBe(2);
    expect(result.sources.find((source) => source.key === "rainfall")?.status).toBe("success");
    expect(result.cacheUsed).toBe(false);
    expect(result.warnings).toMatchObject({ coverage: "current", currentness: "current" });
  });

  it("treats a schema-valid live warning response as current even when sent is old", async () => {
    const result = await loadRiskDashboardData({
      fetcher: async (url) => {
        if (url.includes("W-C0033-001")) {
          return new Response(JSON.stringify(completeWarningPayload("2026-05-20T00:00:00+08:00")));
        }
        return new Response(JSON.stringify(validPayloadFor(url)));
      },
      now: () => new Date("2026-05-30T00:30:00+08:00"),
      cacheUrl: null,
    });

    expect(result.sources.find((source) => source.key === "warnings")).toMatchObject({
      status: "success",
      provenance: "live",
      updatedAt: "2026-05-20T00:00:00+08:00",
      stale: false,
    });
    expect(result.warnings).toMatchObject({
      coverage: "current",
      currentness: "current",
      sourceUpdatedAt: "2026-05-20T00:00:00+08:00",
    });
  });

  it("rejects HTTP 200 warning payloads that are malformed or do not cover all 22 counties", async () => {
    const completeLocations = completeWarningLocations();
    const invalidWarningPayloads = [
      {
        cwaopendata: {
          sent: "2026-05-30T00:00:00+08:00",
          dataset: { Station: [] },
        },
      },
      warningPayloadWithLocations(completeLocations, "not-a-date"),
      warningPayloadWithLocations("not-a-location-collection"),
      warningPayloadWithLocations([1]),
      warningPayloadWithLocations(null),
      warningPayloadWithLocations([]),
      warningPayloadWithLocations(completeLocations[0]),
      warningPayloadWithLocations(completeLocations.slice(0, -1)),
      warningPayloadWithLocations([...completeLocations.slice(0, -1), completeLocations[0]]),
      warningPayloadWithLocations(
        completeLocations.map((location, index) =>
          index === 0 ? { ...location, geocode: "99999" } : location,
        ),
      ),
      warningPayloadWithLocations(
        completeLocations.map((location, index) =>
          index === 0 ? { ...location, locationName: ` ${location.locationName}` } : location,
        ),
      ),
      warningPayloadWithLocations([
        ...completeLocations.slice(1),
        { locationName: "未知縣市", geocode: "99999", hazardConditions: null },
      ]),
      warningPayloadWithLocations(
        completeLocations.map(({ locationName, geocode }) => ({ locationName, geocode })),
      ),
      warningPayloadWithLocations(
        completeLocations.map((location, index) =>
          index === 0 ? { ...location, hazardConditions: { unexpected: true } } : location,
        ),
      ),
      warningPayloadWithLocations(
        completeLocations.map((location, index) =>
          index === 0 ? { ...location, hazardConditions: { hazards: [] } } : location,
        ),
      ),
      warningPayloadWithLocations(
        completeLocations.map((location, index) =>
          index === 0
            ? {
                ...location,
                hazardConditions: {
                  hazards: {
                    info: { phenomena: " ", significance: "特報" },
                    validTime: {
                      startTime: "2026-05-29T22:41:00+08:00",
                      endTime: "2026-05-30T05:00:00+08:00",
                    },
                  },
                },
              }
            : location,
        ),
      ),
      warningPayloadWithLocations(
        completeLocations.map((location, index) =>
          index === 0
            ? {
                ...location,
                hazardConditions: {
                  hazards: {
                    info: { phenomena: "豪雨", significance: "特報" },
                    validTime: {
                      startTime: "2026-05-29T22:41:00+08:00",
                      endTime: "not-a-date",
                    },
                  },
                },
              }
            : location,
        ),
      ),
      warningPayloadWithLocations(
        completeLocations.map((location, index) =>
          index === 0
            ? {
                ...location,
                hazardConditions: {
                  hazards: {
                    info: { phenomena: "豪雨", significance: "特報" },
                    validTime: { startTime: "2026-05-29T22:41:00+08:00" },
                  },
                },
              }
            : location,
        ),
      ),
      warningPayloadWithLocations(
        completeLocations.map((location, index) =>
          index === 0
            ? {
                ...location,
                hazardConditions: {
                  hazards: {
                    info: { phenomena: "豪雨", significance: "特報" },
                    validTime: {
                      startTime: "2026-05-30T05:00:00+08:00",
                      endTime: "2026-05-30T05:00:00+08:00",
                    },
                  },
                },
              }
            : location,
        ),
      ),
      warningPayloadWithLocations(
        completeLocations.map((location, index) =>
          index === 0
            ? {
                ...location,
                hazardConditions: {
                  hazards: {
                    info: { phenomena: "豪雨", significance: "特報" },
                    validTime: {
                      startTime: "2026-05-29T22:41:00+08:00",
                      endTime: "2026-05-30T05:00:00+08:00",
                    },
                    hazard: { unexpected: true },
                  },
                },
              }
            : location,
        ),
      ),
      warningPayloadWithLocations(
        completeLocations.map((location, index) =>
          index === 0
            ? {
                ...location,
                hazardConditions: {
                  hazards: {
                    info: { phenomena: "豪雨", significance: "特報" },
                    validTime: {
                      startTime: "2026-05-29T22:41:00+08:00",
                      endTime: "2026-05-30T05:00:00+08:00",
                    },
                    hazard: {
                      info: {
                        affectedAreas: { location: [{ unexpected: true }] },
                      },
                    },
                  },
                },
              }
            : location,
        ),
      ),
    ];

    for (const warningPayload of invalidWarningPayloads) {
      const result = await loadRiskDashboardData({
        fetcher: async (url) =>
          new Response(JSON.stringify(url.includes("W-C0033-001") ? warningPayload : validPayloadFor(url))),
        now: () => new Date("2026-05-30T00:30:00+08:00"),
        cacheUrl: null,
      });

      expect(result.fatal).toBe(false);
      expect(result.snapshot?.national.activeWarningCountyCount).toBe(0);
      expect(result.sources.find((source) => source.key === "warnings")).toMatchObject({
        status: "error",
        provenance: "none",
        stale: true,
        error: "Invalid warning payload schema",
      });
      expect(result.warnings.coverage).toBe("unavailable");
      expect(result.warnings.currentness).toBe("unknown");
    }
  });

  it("accepts a live warning payload with a non-empty array of validated hazard details", async () => {
    const hazardCondition = heavyRainHazard("2026-05-29T22:41:00+08:00", "2026-05-30T05:00:00+08:00");
    const warningPayload = completeWarningPayload("2026-05-30T00:00:00+08:00", {
      臺北市: {
        hazards: {
          ...hazardCondition.hazards,
          hazard: [
            { info: { affectedAreas: { location: [{ locationName: "臺北市山區" }] } } },
            { info: { affectedAreas: { location: { locationName: "臺北市平地" } } } },
          ],
        },
      },
    });

    const result = await loadRiskDashboardData({
      fetcher: async (url) =>
        new Response(JSON.stringify(url.includes("W-C0033-001") ? warningPayload : validPayloadFor(url))),
      now: () => new Date("2026-05-30T00:30:00+08:00"),
      cacheUrl: null,
    });

    expect(result.sources.find((source) => source.key === "warnings")).toMatchObject({
      status: "success",
      provenance: "live",
    });
    expect(result.warnings.coverage).toBe("current");
  });

  it.each([
    ["null", null],
    ["empty", []],
    ["a non-record detail", [null]],
    ["an invalid affected location", [{ info: { affectedAreas: { location: [{ locationName: " " }] } } }]],
  ])("rejects a live warning payload with %s in its hazard-detail array", async (_label, details) => {
    const hazardCondition = heavyRainHazard("2026-05-29T22:41:00+08:00", "2026-05-30T05:00:00+08:00");
    const warningPayload = completeWarningPayload("2026-05-30T00:00:00+08:00", {
      臺北市: { hazards: { ...hazardCondition.hazards, hazard: details } },
    });

    const result = await loadRiskDashboardData({
      fetcher: async (url) =>
        new Response(JSON.stringify(url.includes("W-C0033-001") ? warningPayload : validPayloadFor(url))),
      now: () => new Date("2026-05-30T00:30:00+08:00"),
      cacheUrl: null,
    });

    expect(result.sources.find((source) => source.key === "warnings")).toMatchObject({ status: "error" });
    expect(result.warnings.coverage).toBe("unavailable");
  });

  it("retries a transient HTTP server error", async () => {
    let rainfallAttempts = 0;

    const result = await loadRiskDashboardData({
      fetcher: async (url) => {
        if (url.includes("O-A0002-001")) {
          rainfallAttempts += 1;
          if (rainfallAttempts === 1) return new Response(null, { status: 503 });
        }
        return new Response(JSON.stringify(validPayloadFor(url)));
      },
      now: () => new Date("2026-05-30T00:30:00+08:00"),
      retryDelayMs: 0,
    });

    expect(rainfallAttempts).toBe(2);
    expect(result.sources.find((source) => source.key === "rainfall")?.status).toBe("success");
  });

  it("retries a timed-out live-source request", async () => {
    let rainfallAttempts = 0;

    const result = await loadRiskDashboardData({
      fetcher: async (url, init) => {
        if (url.includes("O-A0002-001")) {
          rainfallAttempts += 1;
          if (rainfallAttempts === 1) {
            return new Promise<Response>((_, reject) => {
              init?.signal?.addEventListener("abort", () => reject(new globalThis.DOMException("Timed out", "AbortError")));
            });
          }
        }
        return new Response(JSON.stringify(validPayloadFor(url)));
      },
      now: () => new Date("2026-05-30T00:30:00+08:00"),
      timeoutMs: 1,
      retryDelayMs: 0,
    });

    expect(rainfallAttempts).toBe(2);
    expect(result.sources.find((source) => source.key === "rainfall")?.status).toBe("success");
  });

  it("keeps the live-source timeout active while a response body is being read", async () => {
    let rainfallAttempts = 0;

    const result = await loadRiskDashboardData({
      fetcher: async (url, init) => {
        if (url.includes("O-A0002-001")) {
          rainfallAttempts += 1;
          if (rainfallAttempts === 1) {
            return {
              ok: true,
              status: 200,
              json: () =>
                new Promise<unknown>((_resolve, reject) => {
                  init?.signal?.addEventListener("abort", () =>
                    reject(new globalThis.DOMException("Timed out reading body", "AbortError")),
                  );
                }),
            } as Response;
          }
        }
        return new Response(JSON.stringify(validPayloadFor(url)));
      },
      now: () => new Date("2026-05-30T00:30:00+08:00"),
      timeoutMs: 1,
      retryDelayMs: 0,
    });

    expect(rainfallAttempts).toBe(2);
    expect(result.sources.find((source) => source.key === "rainfall")?.status).toBe("success");
  });

  it("rejects rainfall payloads that contain stations but no risk-bearing measurements", async () => {
    const result = await loadRiskDashboardData({
      fetcher: async (url) => {
        if (url.includes("W-C0033-001")) {
          return new Response(JSON.stringify(completeWarningPayload()));
        }
        if (url.includes("O-A0002-001")) {
          return new Response(
            JSON.stringify({
              cwaopendata: {
                dataset: {
                  Station: [
                    {
                      StationName: "測試站",
                      GeoInfo: { CountyName: "臺北市" },
                      ObsTime: { DateTime: "2026-05-30T00:20:00+08:00" },
                      RainfallElement: {},
                    },
                  ],
                },
              },
            }),
          );
        }
        throw new Error("source unavailable");
      },
      now: () => new Date("2026-05-30T00:30:00+08:00"),
      cacheUrl: null,
    });

    const rainfall = result.sources.find((source) => source.key === "rainfall");
    expect(rainfall?.status).toBe("error");
    expect(rainfall?.error).toBe("No usable rainfall observations");
    expect(result.degraded).toBe(true);
    expect(result.fatal).toBe(false);
  });

  it("returns a degraded snapshot when one official source fails but warning data succeeds", async () => {
    const fetcher = async (url: string) => {
      if (url.includes("O-A0002-001")) {
        throw new Error("rain source unavailable");
      }

      return new Response(
        JSON.stringify(
          url.includes("W-C0033-001")
            ? completeWarningPayload("2026-05-30T00:00:00+08:00", {
                花蓮縣: heavyRainHazard("2026-05-29T22:41:00+08:00", "2026-05-30T05:00:00+08:00"),
              })
            : { cwaopendata: { dataset: { Station: [] } } },
        ),
        { status: 200 },
      );
    };

    const result = await loadRiskDashboardData({
      fetcher,
      now: () => new Date("2026-05-30T00:30:00+08:00"),
    });

    expect(result.degraded).toBe(true);
    expect(result.fatal).toBe(false);
    expect(result.snapshot).not.toBeNull();
    const snapshot = result.snapshot!;
    expect(snapshot.national.activeWarningCountyCount).toBe(1);
    expect(snapshot.counties.find((county) => county.countyName === "花蓮縣")?.warnings).toEqual([
      expect.objectContaining({ phenomena: "豪雨" }),
    ]);
    expect(result.sources.find((source) => source.key === "warnings")?.status).toBe("success");
    expect(result.sources.find((source) => source.key === "warnings")?.provenance).toBe("live");
    expect(result.sources.find((source) => source.key === "rainfall")?.status).toBe("error");
    expect(result.warnings.coverage).toBe("current");
  });

  it("fills failed live sources from the static cache without hiding the source error", async () => {
    const requestedUrls: string[] = [];
    const warningPayload = completeWarningPayload("2026-05-30T00:00:00+08:00", {
      花蓮縣: heavyRainHazard("2026-05-29T22:41:00+08:00", "2026-05-30T05:00:00+08:00"),
    });

    const result = await loadRiskDashboardData({
      fetcher: async (url) => {
        requestedUrls.push(url);
        if (url === "data/latest.json") {
          return new Response(
            JSON.stringify({
              payloads: {
                generatedAt: "2026-05-30T00:10:00+08:00",
                warningPayload,
                rainfallPayload: null,
                weatherPayload: null,
                earthquakePayload: null,
                typhoonPayload: null,
              },
            }),
          );
        }
        if (url.includes("W-C0033-001")) {
          throw new Error("warning source unavailable");
        }
        return new Response(JSON.stringify({ cwaopendata: { dataset: { Station: [] } } }));
      },
      now: () => new Date("2026-05-30T00:30:00+08:00"),
    });

    expect(requestedUrls).toContain("data/latest.json");
    expect(result.cacheUsed).toBe(true);
    expect(result.degraded).toBe(true);
    expect(result.snapshot?.national.activeWarningCountyCount).toBe(1);
    expect(result.sources.find((source) => source.key === "warnings")).toMatchObject({
      status: "error",
      provenance: "cache",
      updatedAt: "2026-05-30T00:00:00+08:00",
      fetchedAt: "2026-05-29T16:30:00.000Z",
      cacheGeneratedAt: "2026-05-30T00:10:00+08:00",
      error: "warning source unavailable",
    });
    expect(result.warnings).toMatchObject({
      coverage: "cached",
      currentness: "current",
      sourceUpdatedAt: "2026-05-30T00:00:00+08:00",
      cacheGeneratedAt: "2026-05-30T00:10:00+08:00",
    });
  });

  it("does not merge an invalid cached warning payload into a partial live result", async () => {
    const truncatedWarningPayload = warningPayloadWithLocations(
      completeWarningLocations().slice(0, -1),
      "2026-05-30T00:05:00+08:00",
    );
    const result = await loadRiskDashboardData({
      fetcher: async (url) => {
        if (url === "data/latest.json") {
          return new Response(
            JSON.stringify({
              generatedAt: "2026-05-30T00:10:00+08:00",
              payloads: {
                generatedAt: "2026-05-30T00:10:00+08:00",
                warningPayload: truncatedWarningPayload,
                rainfallPayload: null,
                weatherPayload: null,
                earthquakePayload: null,
                typhoonPayload: null,
              },
            }),
          );
        }
        if (url.includes("W-C0033-001")) {
          throw new Error("warning source unavailable");
        }
        return new Response(JSON.stringify(validPayloadFor(url)));
      },
      now: () => new Date("2026-05-30T00:30:00+08:00"),
      retryDelayMs: 0,
    });

    expect(result.cacheUsed).toBe(false);
    expect(result.snapshot?.national.activeWarningCountyCount).toBe(0);
    expect(result.sources.find((source) => source.key === "warnings")).toMatchObject({
      status: "error",
      provenance: "none",
      error: "warning source unavailable",
    });
    expect(result.warnings.coverage).toBe("unavailable");
  });

  it("does not merge a cache older than seven days into a partial live result", async () => {
    const cachedWarningPayload = completeWarningPayload("2026-05-30T00:00:00+08:00", {
      花蓮縣: heavyRainHazard("2026-05-29T22:41:00+08:00", "2026-05-30T05:00:00+08:00"),
    });

    const result = await loadRiskDashboardData({
      fetcher: async (url) => {
        if (url === "data/latest.json") {
          return new Response(
            JSON.stringify({
              generatedAt: "2026-05-23T00:29:59+08:00",
              payloads: {
                generatedAt: "2026-05-30T00:20:00+08:00",
                warningPayload: cachedWarningPayload,
                rainfallPayload: null,
                weatherPayload: null,
                earthquakePayload: null,
                typhoonPayload: null,
              },
            }),
          );
        }
        if (url.includes("W-C0033-001")) {
          throw new Error("warning source unavailable");
        }
        return new Response(JSON.stringify(validPayloadFor(url)));
      },
      now: () => new Date("2026-05-30T00:30:00+08:00"),
      retryDelayMs: 0,
    });

    expect(result.cacheUsed).toBe(false);
    expect(result.snapshot?.national.activeWarningCountyCount).toBe(0);
    expect(result.sources.find((source) => source.key === "warnings")).toMatchObject({
      status: "error",
      provenance: "none",
      error: "warning source unavailable",
    });
    expect(result.sources.find((source) => source.key === "warnings")?.cacheGeneratedAt).toBeUndefined();
    expect(result.warnings).toEqual({
      coverage: "unavailable",
      currentness: "unknown",
      fetchedAt: "2026-05-29T16:30:00.000Z",
    });
  });

  it("marks the load as fatal when every official source fails and no cache is available", async () => {
    const result = await loadRiskDashboardData({
      fetcher: async () => {
        throw new Error("network down");
      },
      now: () => new Date("2026-05-30T00:30:00+08:00"),
      cacheUrl: null,
    });

    expect(result.fatal).toBe(true);
    expect(result.degraded).toBe(true);
    expect(result.snapshot).toBeNull();
    expect(result.sources.every((source) => source.status === "error")).toBe(true);
    expect(result.sources.every((source) => source.provenance === "none")).toBe(true);
    expect(result.warnings.coverage).toBe("unavailable");
  });
});

describe("tropical-cyclone feed freshness", () => {
  const NOW = "2026-05-30T00:30:00+08:00";

  function typhoonFeed(fixTimes: string[]) {
    return {
      cwaopendata: {
        Dataset: {
          TropicalCyclones:
            fixTimes.length === 0
              ? null
              : {
                  TropicalCyclone: {
                    TyphoonName: "CEMPAKA",
                    CwaTyphoonName: "查帕卡",
                    AnalysisData: {
                      Fix: fixTimes.map((DateTime) => ({ DateTime, CoordinateLatitude: "17.0", CoordinateLongitude: "150.5" })),
                    },
                  },
                },
        },
      },
    };
  }

  async function loadWithTyphoon(typhoonPayload: unknown) {
    const fetcher = async (url: string) => {
      const body = url.includes("W-C0034-005")
        ? typhoonPayload
        : url.includes("E-A0015-005")
          ? { cwaopendata: { Earthquake: { OriginTime: "2026-05-29T17:23:00+08:00", Magnitude: { MagnitudeValue: 4.1 } } } }
          : validPayloadFor(url);
      return new Response(JSON.stringify(body), { status: 200 });
    };
    const result = await loadRiskDashboardData({ fetcher, now: () => new Date(NOW), cacheUrl: null });
    return { result, typhoon: result.sources.find((source) => source.key === "typhoon")! };
  }

  it("treats a weeks-old last storm track as quiet, not as a stale source", async () => {
    const { result, typhoon } = await loadWithTyphoon(typhoonFeed(["2026-05-06T08:00:00+08:00", "2026-05-11T14:00:00+08:00"]));

    expect(typhoon.status).toBe("success");
    expect(typhoon.updatedAt).toBe("2026-05-11T14:00:00+08:00");
    expect(typhoon.stale).toBe(false);
    expect(typhoon.quiet).toBe(true);
    expect(result.degraded).toBe(false);
  });

  it("treats a well-formed feed with no tropical cyclone listed as quiet", async () => {
    const { result, typhoon } = await loadWithTyphoon(typhoonFeed([]));

    expect(typhoon.updatedAt).toBeUndefined();
    expect(typhoon.stale).toBe(false);
    expect(typhoon.quiet).toBe(true);
    expect(result.degraded).toBe(false);
  });

  it("keeps a storm tracked within the last 12 hours as an ordinary current source", async () => {
    const { typhoon } = await loadWithTyphoon(typhoonFeed(["2026-05-29T20:00:00+08:00"]));

    expect(typhoon.stale).toBe(false);
    expect(typhoon.quiet).toBeUndefined();
  });

  it("still flags a malformed feed or a future-dated fix as stale", async () => {
    const malformed = await loadWithTyphoon({ cwaopendata: { dataset: { Station: [] } } });
    expect(malformed.typhoon.stale).toBe(true);
    expect(malformed.typhoon.quiet).toBeUndefined();
    expect(malformed.result.degraded).toBe(true);

    const future = await loadWithTyphoon(typhoonFeed(["2026-05-30T06:00:00+08:00"]));
    expect(future.typhoon.stale).toBe(true);
    expect(future.typhoon.quiet).toBeUndefined();
    expect(future.result.degraded).toBe(true);
  });

  it("applies the same rule to a cyclone feed filled in from the static cache", async () => {
    const result = await loadCachedRiskDashboardData({
      fetcher: async () =>
        new Response(
          JSON.stringify({
            generatedAt: "2026-05-30T00:20:00+08:00",
            payloads: {
              generatedAt: "2026-05-30T00:20:00+08:00",
              warningPayload: completeWarningPayload("2026-05-30T00:00:00+08:00"),
              rainfallPayload: null,
              weatherPayload: null,
              earthquakePayload: null,
              typhoonPayload: typhoonFeed(["2026-05-11T14:00:00+08:00"]),
            },
          }),
          { status: 200 },
        ),
      now: () => new Date(NOW),
    });

    const typhoon = result?.sources.find((source) => source.key === "typhoon");
    expect(typhoon?.provenance).toBe("cache");
    expect(typhoon?.stale).toBe(false);
    expect(typhoon?.quiet).toBe(true);
  });
});

describe("significant earthquake feed freshness", () => {
  const NOW = "2026-05-30T00:30:00+08:00";

  async function loadWithEarthquake(earthquakePayload: unknown) {
    const fetcher = async (url: string) => {
      const body = url.includes("E-A0015-005")
        ? earthquakePayload
        : url.includes("W-C0034-005")
          ? { cwaopendata: { Dataset: { TropicalCyclones: null } } }
          : validPayloadFor(url);
      return new Response(JSON.stringify(body), { status: 200 });
    };
    const result = await loadRiskDashboardData({ fetcher, now: () => new Date(NOW), cacheUrl: null });
    return { result, earthquake: result.sources.find((source) => source.key === "earthquake")! };
  }
  const quake = (OriginTime?: string) => ({ cwaopendata: { Earthquake: { OriginTime, Magnitude: { MagnitudeValue: 5.0 } } } });

  it("treats a last significant quake older than 30 days as quiet, not stale", async () => {
    const { result, earthquake } = await loadWithEarthquake(quake("2026-03-02T03:10:00+08:00"));

    expect(earthquake.updatedAt).toBe("2026-03-02T03:10:00+08:00");
    expect(earthquake.stale).toBe(false);
    expect(earthquake.quiet).toBe(true);
    expect(result.degraded).toBe(false);
  });

  it("keeps a quake within 30 days as an ordinary current source", async () => {
    const { earthquake } = await loadWithEarthquake(quake("2026-05-29T17:23:00+08:00"));

    expect(earthquake.stale).toBe(false);
    expect(earthquake.quiet).toBeUndefined();
  });

  it("still flags a feed without a quake record, without a time, or dated in the future as stale", async () => {
    for (const payload of [
      { cwaopendata: { dataset: { Station: [] } } },
      quake(undefined),
      quake("2026-05-30T06:00:00+08:00"),
    ]) {
      const { result, earthquake } = await loadWithEarthquake(payload);
      expect(earthquake.stale).toBe(true);
      expect(earthquake.quiet).toBeUndefined();
      expect(result.degraded).toBe(true);
    }
  });
});
