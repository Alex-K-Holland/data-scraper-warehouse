/** Swatch legend for CountyMap fills; colors come from the same CSS tokens as the canvas. */
export function MapLegend({
  title,
  bins,
  few,
  none = "No claims",
  gap,
  start = 0,
}: {
  title: string;
  bins: string[];
  /** Color step of the first label (bins skipped at the low end). */
  start?: number;
  few?: string;
  none?: string;
  gap?: boolean;
}) {
  return (
    <div className="map-legend">
      <p className="map-legend-title">{title}</p>
      <ul>
        {bins.map((b, i) => (
          <li key={b}>
            <span className={`map-sw sw-seq-${i + start}`} aria-hidden="true" />
            {b}
          </li>
        ))}
        {few && (
          <li>
            <span className="map-sw sw-few" aria-hidden="true" />
            {few}
          </li>
        )}
        <li>
          <span className="map-sw sw-none" aria-hidden="true" />
          {none}
        </li>
        {gap && (
          <li>
            <span className="map-sw sw-hatch" aria-hidden="true" />
            Designation gap (hatched)
          </li>
        )}
      </ul>
    </div>
  );
}
