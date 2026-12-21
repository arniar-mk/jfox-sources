// Shared HLS validation, quality selection, liveness probe, and HMAC-SHA1 helper.

export function isHlsUrl(url: URL | null): url is URL {
  return url !== null && /\.m3u8$/i.test(url.pathname);
}

/** Picks the highest resolution <= wanted, or the best available when all are higher. */
export function selectPreferredQuality(sources: Array<{ quality: number; url: string }>, wanted: number): number {
  const sorted = [...sources].sort((a, b) => b.quality - a.quality);
  const match = sorted.find((source) => source.quality <= wanted);
  return (match ?? sorted[0]).quality;
}

/**
 * Verifies an HLS URL is actually playable by fetching its playlist (following the
 * first variant if it is a master playlist) and probing bytes 0..15 of its first segment.
 */
export async function probePlayableHls(
  ctx: ParkPluginContext,
  url: string,
  headers?: Record<string, string>,
): Promise<string | null> {
  const readPlaylist = async (target: string): Promise<string> => {
    const response = await ctx.http.request({
      url: target,
      mode: 'native',
      timeout: 15_000,
      ...(headers ? { headers } : {}),
    });
    return response.ok && /^\uFEFF?#EXTM3U/.test(response.body) ? response.body : '';
  };

  const firstUri = (text: string): string | undefined =>
    text
      .split('\n')
      .map((line) => line.trim())
      .find((line) => line !== '' && !line.startsWith('#'));

  let playlistUrl = url;
  let text = await readPlaylist(url);
  if (!text) return null;

  if (/#EXT-X-STREAM-INF/.test(text)) {
    const variant = firstUri(text);
    if (!variant) return null;
    playlistUrl = new URL(variant, playlistUrl).href;
    text = await readPlaylist(playlistUrl);
    if (!text) return null;
  }

  const segment = /#EXTINF/.test(text) ? firstUri(text) : undefined;
  if (!segment) return null;

  const probe = await ctx.http.request({
    url: new URL(segment, playlistUrl).href,
    mode: 'native',
    timeout: 15_000,
    headers: { ...(headers ?? {}), Range: 'bytes=0-15' },
    responseType: 'base64',
  });
  return probe.status === 200 || probe.status === 206 ? url : null;
}

/** Pure HMAC-SHA1 hex digest over Park.crypto.digestBytes('sha1', ...). */
export async function hmacSha1Hex(key: string, text: string): Promise<string> {
  const encoder = new TextEncoder();
  const toArray = (value: string): number[] => Array.from(encoder.encode(value));

  let keyBytes = toArray(key);
  if (keyBytes.length > 64) {
    keyBytes = await Park.crypto.digestBytes('sha1', keyBytes);
  }
  const block = keyBytes.concat(new Array(64 - keyBytes.length).fill(0));
  const inner = await Park.crypto.digestBytes(
    'sha1',
    block.map((b) => b ^ 0x36).concat(toArray(text)),
  );
  const outer = await Park.crypto.digestBytes(
    'sha1',
    block.map((b) => b ^ 0x5c).concat(inner),
  );
  return outer.map((b) => b.toString(16).padStart(2, '0')).join('');
}
