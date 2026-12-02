export type Dir = "asc" | "desc";

/** Toggle direction on the same key; a new key starts descending (ascending for text keys). */
export function nextSort<K extends string>(s: { key: K; dir: Dir }, k: K, ascFirst: readonly K[] = []): { key: K; dir: Dir } {
  if (s.key === k) return { key: k, dir: s.dir === "asc" ? "desc" : "asc" };
  return { key: k, dir: ascFirst.includes(k) ? "asc" : "desc" };
}
