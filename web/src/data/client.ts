// Data client: /data/manifest.json first, then immutable run files /data/<run_id>/<path>.
// The public manifest is slim (schema_version, run_id, generated_at, data_as_of); the file list
// with sizes and checksums is in the run's own manifest (/data/<run_id>/manifest.json).
// Run files never change, so each is fetched at most once per run (promise cache). The manifest
// is read once per session; if a run file 404s (the run was pruned while the tab stayed open),
// the manifest is re-read once and the file fetched from the current run.
import type {
  Counties,
  CountyPeriod,
  CountyPeriodIndex,
  CountyYear,
  CountyYearIndex,
  DeclarationLag,
  Disaster,
  DisastersIndex,
  Events,
  Headline,
  Manifest,
  RunManifest,
} from "./types";

export const SCHEMA_VERSION = 1;

export type RunPath =
  | "manifest.json"
  | "headline.json"
  | "counties.json"
  | "events.json"
  | "county_year/index.json"
  | `county_year/${number}.json`
  | "county_period/index.json"
  | `county_period/${CountyPeriod["period"]}.json`
  | "declaration_lag.json"
  | "disasters/index.json"
  | `disasters/${number}.json`;

export class DataError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "DataError";
    this.status = status;
  }
}

export interface DataClientOptions {
  base?: string;
  fetchImpl?: typeof fetch;
}

export interface DataClient {
  manifest(): Promise<Manifest>;
  /** The current run's full manifest (file list, sizes, sha256, rows). */
  runManifest(): Promise<RunManifest>;
  file<T>(path: RunPath): Promise<T>;
  headline(): Promise<Headline>;
  counties(): Promise<Counties>;
  countyYearIndex(): Promise<CountyYearIndex>;
  countyYear(year: number): Promise<CountyYear>;
  /** Multi-year map periods (exports from 2026-12-02 on; older runs 404). */
  countyPeriodIndex(): Promise<CountyPeriodIndex>;
  countyPeriod(period: CountyPeriod["period"]): Promise<CountyPeriod>;
  declarationLag(): Promise<DeclarationLag>;
  disastersIndex(): Promise<DisastersIndex>;
  disaster(n: number): Promise<Disaster>;
  events(): Promise<Events>;
}

export function createDataClient({ base = "/data", fetchImpl }: DataClientOptions = {}): DataClient {
  const doFetch = fetchImpl ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  let manifestP: Promise<Manifest> | null = null;
  const files = new Map<string, Promise<unknown>>();

  async function getJson<T>(url: string): Promise<T> {
    let res: Response;
    try {
      res = await doFetch(url, { headers: { Accept: "application/json" } });
    } catch (e) {
      throw new DataError(`${url}: ${(e as Error).message}`);
    }
    if (!res.ok) throw new DataError(`${url}: HTTP ${res.status}`, res.status);
    return (await res.json()) as T;
  }

  function loadManifest(): Promise<Manifest> {
    const p = getJson<Manifest>(`${base}/manifest.json`).then((m) => {
      if (m.schema_version !== SCHEMA_VERSION) {
        throw new DataError(`unsupported data schema_version ${String(m.schema_version)}`);
      }
      if (!/^[0-9]{8}T[0-9]{6}Z-[a-z0-9]+$/.test(m.run_id)) {
        throw new DataError(`invalid run_id ${JSON.stringify(m.run_id)}`);
      }
      return m;
    });
    manifestP = p;
    p.catch(() => {
      if (manifestP === p) manifestP = null; // retry on the next call
    });
    return p;
  }

  function manifest(): Promise<Manifest> {
    return manifestP ?? loadManifest();
  }

  function fileForRun<T>(runId: string, path: RunPath): Promise<T> {
    const key = `${runId}/${path}`;
    let p = files.get(key) as Promise<T> | undefined;
    if (!p) {
      p = getJson<T>(`${base}/${key}`);
      files.set(key, p);
      p.catch(() => files.delete(key));
    }
    return p;
  }

  async function file<T>(path: RunPath): Promise<T> {
    const m = await manifest();
    try {
      return await fileForRun<T>(m.run_id, path);
    } catch (e) {
      if (!(e instanceof DataError) || e.status !== 404) throw e;
      const fresh = await loadManifest();
      if (fresh.run_id === m.run_id) throw e;
      for (const k of files.keys()) if (!k.startsWith(`${fresh.run_id}/`)) files.delete(k);
      return fileForRun<T>(fresh.run_id, path);
    }
  }

  return {
    manifest,
    runManifest: () => file<RunManifest>("manifest.json"),
    file,
    headline: () => file<Headline>("headline.json"),
    counties: () => file<Counties>("counties.json"),
    countyYearIndex: () => file<CountyYearIndex>("county_year/index.json"),
    countyYear: (y) => file<CountyYear>(`county_year/${y}.json`),
    countyPeriodIndex: () => file<CountyPeriodIndex>("county_period/index.json"),
    countyPeriod: (p) => file<CountyPeriod>(`county_period/${p}.json`),
    declarationLag: () => file<DeclarationLag>("declaration_lag.json"),
    disastersIndex: () => file<DisastersIndex>("disasters/index.json"),
    disaster: (n) => file<Disaster>(`disasters/${n}.json`),
    events: () => file<Events>("events.json"),
  };
}

/** The app's shared client. */
export const data = createDataClient();
