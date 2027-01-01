/** A catalog may include duplicate codes and locale variants; do not infer missing languages. */
export function compactLanguageCodes(languages: readonly string[] | null | undefined, max = 4) {
  const codes = [...new Set((languages ?? []).map(code => code.trim().toLowerCase()).filter(Boolean))];
  const visible = codes.slice(0, max).map(code => code.toUpperCase());
  return { codes, visible, more: Math.max(0, codes.length - max) };
}
