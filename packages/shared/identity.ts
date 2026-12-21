// Unified JAV work code & edition extractor shared across all adapters.
// Guarantees that equivalent items from Jable, MissAV, 123AV, and SupJav
// emit the exact same workCode and normalized edition labels so JFox can
// deduplicate and merge them cleanly.

import type { WorkIdentity } from './schema';

const STANDARD_CODE_RE = /^(?:\d{0,4}[a-z]{2,12}-\d{2,8}[a-z]?|fc2-ppv-\d{2,12})$/i;
const ID_EDITION_SUFFIX_RE = /(?:-(?:uncensored-leaked|uncensored-leak|uncensored|chinese-subtitle|english-subtitle|c))+$/i;
const TITLE_CODE_RE = /^\s*(?:\[[^\]]{1,40}\]\s*|【[^】]{1,40}】\s*)*(FC2[- _]?PPV[- _]?\d{2,12}|\d{0,4}[a-z]{2,12}-\d{2,8}[a-z]?)(?=\s|$|[-_])/i;

export function normalizeWorkCode(raw: string): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/^FC2[- _]?PPV[- _]?/i, 'FC2-PPV-')
    .toUpperCase();
  return STANDARD_CODE_RE.test(cleaned) ? cleaned : '';
}

export function extractEditions(rawText: string, options?: { id?: string; strictCensored?: string }): string[] {
  const editions: string[] = [];
  const text = String(rawText || '');
  const id = String(options?.id || '');

  if (/uncensored-leaked|uncensored-leak|无码流出|無碼流出/i.test(text)) {
    editions.push('无码流出');
  } else if (/uncensored-jav|uncensored|无码破解|無碼破解|reducing-mosaic|无码|無碼|無修正/i.test(text)) {
    editions.push('无码');
  } else if (options?.strictCensored && /有码|有碼|^censored$|censored-jav/i.test(options.strictCensored.trim())) {
    editions.push('有码');
  }

  const hasChineseIdSuffix = id !== '' && /-c$/i.test(id) && STANDARD_CODE_RE.test(id.replace(/-c$/i, ''));
  if (hasChineseIdSuffix || /chinese-subtitles?|中文字幕|中文\s*字幕/i.test(text)) {
    editions.push('中文字幕');
  }

  if (/english-subtitles?|英文字幕/i.test(text)) {
    editions.push('英文字幕');
  }

  return editions;
}

export function identityFromId(id: string, labels = ''): WorkIdentity {
  const normalizedId = String(id || '').toLowerCase();
  const baseCode = normalizedId.replace(ID_EDITION_SUFFIX_RE, '');
  const workCode = normalizeWorkCode(baseCode);
  const editions = extractEditions(normalizedId + ' ' + labels, {
    id: normalizedId,
    strictCensored: labels,
  });
  return { workCode, editions };
}

export function identityFromTitle(title: string, labels = ''): WorkIdentity {
  const rawTitle = String(title || '');
  const match = TITLE_CODE_RE.exec(rawTitle);
  const workCode = match ? normalizeWorkCode(match[1]) : '';
  const prefix = match ? rawTitle.slice(0, match.index + match[0].length - match[1].length) : rawTitle;
  const editions = extractEditions(prefix + ' ' + labels, { strictCensored: labels });
  return { workCode, editions };
}
