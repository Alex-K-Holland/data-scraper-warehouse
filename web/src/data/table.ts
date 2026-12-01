// Turn the export's {columns, rows} tables into typed records: column i -> row[i].
type Rec<C extends readonly string[], R extends readonly unknown[]> = {
  [K in Extract<keyof C, `${number}`> as C[K] & string]: K extends keyof R ? R[K] : never;
};

export function records<C extends readonly string[], R extends readonly unknown[]>(table: {
  columns: C;
  rows: R[];
}): Rec<C, R>[] {
  const cols = table.columns;
  return table.rows.map((row) => {
    const o: Record<string, unknown> = {};
    cols.forEach((c, i) => {
      o[c] = row[i];
    });
    return o as Rec<C, R>;
  });
}
