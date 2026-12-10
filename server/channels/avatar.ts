export const maxAvatarBytes = 256 * 1024;

export function trustedAvatarUrl(value: unknown, hosts: readonly string[]) {
  const url = typeof value === 'string' && value.length <= 4096 ? URL.parse(value) : null;
  if (!url || url.protocol !== 'https:' || url.port || url.username || url.password) return;
  if (!hosts.some((host) => host.startsWith('.') ? url.hostname.endsWith(host) : url.hostname === host)) return;
  return url.href;
}

function rasterMime(image: Buffer) {
  if (image.length < 12) return;
  if (image.readUInt32BE(0) === 0x89504e47 && image.readUInt32BE(4) === 0x0d0a1a0a) return 'image/png';
  if (image[0] === 0xff && image[1] === 0xd8 && image[2] === 0xff) return 'image/jpeg';
  const gif = image.toString('latin1', 0, 6);
  if (gif === 'GIF87a' || gif === 'GIF89a') return 'image/gif';
  if (image.toString('latin1', 0, 4) === 'RIFF' && image.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
}

export async function downloadAvatar(fetcher: typeof fetch, url: string, signal: AbortSignal) {
  let response: Response;
  try {
    response = await fetcher(url, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
      redirect: 'error',
    });
  } catch {
    // The URL may carry a bot token or a short-lived signature.
    return;
  }
  if (!response.body) return;
  if (!response.ok || Number(response.headers.get('content-length')) > maxAvatarBytes) {
    void response.body.cancel().catch(() => {});
    return;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > maxAvatarBytes) return;
      chunks.push(value);
    }
  } catch {
    return;
  } finally {
    void reader.cancel().catch(() => {});
  }
  const image = Buffer.concat(chunks, bytes);
  const mime = rasterMime(image);
  const declared = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (mime && (!declared || declared === 'application/octet-stream' || declared === mime))
    return `data:${mime};base64,${image.toString('base64')}`;
}
