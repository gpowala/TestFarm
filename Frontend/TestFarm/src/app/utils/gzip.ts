import * as pako from 'pako';

/**
 * Text the backend keeps gzip-compressed and sends as base64 (the output of a test): back to text.
 * Returns an empty string for nothing, and the value itself when it is not compressed after all.
 */
export function ungzipBase64(value: string | null | undefined): string {
  if (!value) {
    return '';
  }

  try {
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return pako.ungzip(bytes, { to: 'string' }) as string;
  } catch (error) {
    return value;
  }
}
