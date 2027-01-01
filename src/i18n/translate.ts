function lookup(dictionary: unknown, path: string): string | undefined {
  let current = dictionary;
  for (const key of path.split(".")) {
    if (!current || typeof current !== "object" || !Object.hasOwn(current, key)) return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return typeof current === "string" ? current : undefined;
}

export function resolveTranslation(dictionary: unknown, fallback: unknown, path: string): string {
  return lookup(dictionary, path) ?? lookup(fallback, path) ?? path;
}
