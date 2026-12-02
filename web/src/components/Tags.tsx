/** Inline tags after a name ("designation gap", "before 1986"). Readable text, not color only. */
export function Tags({ tags }: { tags: string[] }) {
  return (
    <>
      {tags.map((t) => (
        <span key={t} className="tag">
          {t}
        </span>
      ))}
    </>
  );
}
