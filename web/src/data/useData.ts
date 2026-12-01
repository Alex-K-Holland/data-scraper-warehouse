import { useEffect, useState } from "react";

export type Loadable<T> =
  | { state: "loading" }
  | { state: "error"; error: Error }
  | { state: "ready"; value: T };

/** Run an async loader once per `key`; the client caches, so remounts are cheap. */
export function useData<T>(key: string, load: () => Promise<T>): Loadable<T> {
  const [result, setResult] = useState<{ key: string; value: Loadable<T> }>({
    key,
    value: { state: "loading" },
  });
  useEffect(() => {
    let live = true;
    load().then(
      (value) => live && setResult({ key, value: { state: "ready", value } }),
      (error: unknown) =>
        live &&
        setResult({
          key,
          value: { state: "error", error: error instanceof Error ? error : new Error(String(error)) },
        }),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` identifies the loader
  }, [key]);
  return result.key === key ? result.value : { state: "loading" };
}
