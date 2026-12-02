/** Expand `${NAME}` and `${NAME:-fallback}` references from process.env. */
const envReference = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g;

/**
 * Expand environment references in string values. Referenced values are not
 * rescanned. `${NAME}` requires the variable to be set; `${NAME:-fallback}`
 * uses the trimmed fallback when the variable is unset or empty.
 */
export function expandEnvReferences(value: unknown, path: string): unknown {
  if (typeof value === "string") {
    return value.replace(
      envReference,
      (_match, name: string, fallback: string | undefined) => {
        const resolved = process.env[name];
        if (fallback !== undefined)
          return resolved !== undefined && resolved !== ""
            ? resolved
            : fallback.trim();
        if (resolved === undefined)
          throw new Error(
            `Missing environment variable ${name} referenced at ${path}`,
          );
        return resolved;
      },
    );
  }
  if (Array.isArray(value))
    return value.map((item, i) => expandEnvReferences(item, `${path}[${i}]`));
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        expandEnvReferences(item, `${path}.${key}`),
      ]),
    );
  return value;
}

/** Split comma-separated items in a list field (e.g. `models: "${MODELS}"`). */
export function splitEnvList(value: unknown): unknown {
  const split = (item: string) =>
    item
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part.length > 0);
  if (typeof value === "string") return split(value);
  if (Array.isArray(value))
    return value.flatMap((item) => (typeof item === "string" ? split(item) : [item]));
  return value;
}
