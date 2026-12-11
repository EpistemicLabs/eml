/** Lowercased, whitespace-separated words of a query (empty for a blank query). */
export function queryWords(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean);
}

/** Every word occurs in the text, case-insensitively. No words matches everything. */
export function matchesWords(words: string[], ...fields: Array<string | null | undefined>): boolean {
  if (words.length === 0) return true;
  const haystack = fields.filter(Boolean).join(' ').toLowerCase();
  return words.every((word) => haystack.includes(word));
}

/** macOS (Cmd-based shortcuts) vs. everything else (Ctrl-based). */
export function detectMac(): boolean {
  if (typeof navigator === 'undefined') return false;
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const platform = nav.userAgentData?.platform || nav.platform || nav.userAgent || '';
  return /mac|iphone|ipad|ipod/i.test(platform);
}
