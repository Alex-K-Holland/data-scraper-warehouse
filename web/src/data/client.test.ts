import { describe, expect, it, vi } from "vitest";
import { createDataClient, DataError } from "./client";
import { records } from "./table";

const RUN1 = "20261201T124017Z-local";
const RUN2 = "20261202T033000Z-e41";

function manifest(run_id: string, schema_version = 1) {
  return {
    schema_version,
    run_id,
    generated_at: "2026-12-01T12:40:17Z",
    data_as_of: { last_successful_transform: null, datasets: [] },
  };
}

/** A fake fetch over a map of URL -> body (or status code). Records every call. */
function fakeFetch(routes: Record<string, unknown>) {
  const calls: string[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    const v = routes[url];
    if (v === undefined) return new Response("nope", { status: 404 });
    if (typeof v === "number") return new Response("err", { status: v });
    return new Response(JSON.stringify(v), { status: 200 });
  });
  return { fetchImpl: fn as unknown as typeof fetch, calls, routes };
}

describe("data client", () => {
  it("reads the manifest, then run files by run_id", async () => {
    const f = fakeFetch({
      "/data/manifest.json": manifest(RUN1),
      [`/data/${RUN1}/headline.json`]: { schema_version: 1, rows: [] },
    });
    const c = createDataClient({ fetchImpl: f.fetchImpl });
    expect((await c.headline()) as unknown).toEqual({ schema_version: 1, rows: [] });
    expect(f.calls).toEqual(["/data/manifest.json", `/data/${RUN1}/headline.json`]);
  });

  it("accepts a legacy manifest that still lists files", async () => {
    const f = fakeFetch({ "/data/manifest.json": { ...manifest(RUN1), files: [] } });
    const c = createDataClient({ fetchImpl: f.fetchImpl });
    expect((await c.manifest()).run_id).toBe(RUN1);
  });

  it("reads the full run manifest from the run", async () => {
    const full = { ...manifest(RUN1), files: [{ path: "headline.json", bytes: 1, sha256: "0".repeat(64), rows: 0 }] };
    const f = fakeFetch({ "/data/manifest.json": manifest(RUN1), [`/data/${RUN1}/manifest.json`]: full });
    const c = createDataClient({ fetchImpl: f.fetchImpl });
    expect((await c.runManifest()).files).toHaveLength(1);
    expect(f.calls).toEqual(["/data/manifest.json", `/data/${RUN1}/manifest.json`]);
  });

  it("caches the manifest and each run file (one request each)", async () => {
    const f = fakeFetch({
      "/data/manifest.json": manifest(RUN1),
      [`/data/${RUN1}/events.json`]: { rows: [1] },
      [`/data/${RUN1}/county_year/1995.json`]: { year: 1995 },
    });
    const c = createDataClient({ fetchImpl: f.fetchImpl });
    await Promise.all([c.events(), c.events(), c.countyYear(1995)]);
    await c.events();
    expect(f.calls.filter((u) => u.endsWith("manifest.json"))).toHaveLength(1);
    expect(f.calls.filter((u) => u.endsWith("events.json"))).toHaveLength(1);
    expect(f.calls).toContain(`/data/${RUN1}/county_year/1995.json`);
  });

  it("uses a custom base path", async () => {
    const f = fakeFetch({ "/x/manifest.json": manifest(RUN1), [`/x/${RUN1}/disasters/1049.json`]: {} });
    const c = createDataClient({ base: "/x", fetchImpl: f.fetchImpl });
    await c.disaster(1049);
    expect(f.calls).toEqual(["/x/manifest.json", `/x/${RUN1}/disasters/1049.json`]);
  });

  it("rejects an unsupported schema_version", async () => {
    const f = fakeFetch({ "/data/manifest.json": manifest(RUN1, 2) });
    const c = createDataClient({ fetchImpl: f.fetchImpl });
    await expect(c.manifest()).rejects.toThrow(/schema_version 2/);
  });

  it("rejects a malformed run_id", async () => {
    const f = fakeFetch({ "/data/manifest.json": manifest("../site") });
    await expect(createDataClient({ fetchImpl: f.fetchImpl }).manifest()).rejects.toThrow(/run_id/);
  });

  it("surfaces HTTP errors as DataError with the status, and retries after a failure", async () => {
    const f = fakeFetch({ "/data/manifest.json": 503 });
    const c = createDataClient({ fetchImpl: f.fetchImpl });
    const err = await c.manifest().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DataError);
    expect((err as DataError).status).toBe(503);
    f.routes["/data/manifest.json"] = manifest(RUN1);
    await expect(c.manifest()).resolves.toMatchObject({ run_id: RUN1 });
  });

  it("does not cache a failed run file", async () => {
    const f = fakeFetch({ "/data/manifest.json": manifest(RUN1), [`/data/${RUN1}/events.json`]: 500 });
    const c = createDataClient({ fetchImpl: f.fetchImpl });
    await expect(c.events()).rejects.toThrow(/HTTP 500/);
    f.routes[`/data/${RUN1}/events.json`] = { ok: true };
    await expect(c.events()).resolves.toEqual({ ok: true });
  });

  it("on a 404 (run pruned), re-reads the manifest once and uses the new run", async () => {
    const f = fakeFetch({
      "/data/manifest.json": manifest(RUN1),
      [`/data/${RUN1}/headline.json`]: { run: 1 },
    });
    const c = createDataClient({ fetchImpl: f.fetchImpl });
    await c.headline();
    // RUN1 is pruned; the manifest now points at RUN2.
    f.routes["/data/manifest.json"] = manifest(RUN2);
    f.routes[`/data/${RUN2}/events.json`] = { run: 2 };
    await expect(c.events()).resolves.toEqual({ run: 2 });
    await expect(c.manifest()).resolves.toMatchObject({ run_id: RUN2 });
  });

  it("a 404 with an unchanged manifest is a real error", async () => {
    const f = fakeFetch({ "/data/manifest.json": manifest(RUN1) });
    const c = createDataClient({ fetchImpl: f.fetchImpl });
    await expect(c.events()).rejects.toMatchObject({ status: 404 });
    expect(f.calls.filter((u) => u.endsWith("manifest.json"))).toHaveLength(2);
  });

  it("network failures become DataError", async () => {
    const c = createDataClient({
      fetchImpl: (async () => {
        throw new TypeError("Failed to fetch");
      }) as unknown as typeof fetch,
    });
    await expect(c.manifest()).rejects.toBeInstanceOf(DataError);
  });
});

describe("records", () => {
  it("maps columns onto rows", () => {
    const t = {
      columns: ["fips5", "claims"] as const,
      rows: [
        ["22071", 3],
        ["48001", 5],
      ] as [string, number][],
    };
    const r = records(t);
    expect(r).toEqual([
      { fips5: "22071", claims: 3 },
      { fips5: "48001", claims: 5 },
    ]);
    const claims: number = r[0]!.claims; // typed per column
    expect(claims).toBe(3);
  });
});
