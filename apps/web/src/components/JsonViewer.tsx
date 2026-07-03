/** Collapsible pretty-printed JSON block. */
export function JsonViewer({
  label,
  value,
  defaultOpen = false,
}: {
  label: string;
  value: unknown;
  defaultOpen?: boolean;
}) {
  const isEmpty =
    value === null ||
    value === undefined ||
    (typeof value === "object" && value !== null && Object.keys(value).length === 0);

  let text: string;
  try {
    text = JSON.stringify(value, null, 2) ?? "null";
  } catch {
    text = String(value);
  }

  return (
    <details className="json-viewer" open={defaultOpen && !isEmpty}>
      <summary>
        {label}
        {isEmpty ? " · empty" : ""}
      </summary>
      <pre>{isEmpty ? "(empty)" : text}</pre>
    </details>
  );
}
