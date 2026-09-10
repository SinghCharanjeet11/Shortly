/**
 * QR code generation.
 *
 * Codes are generated on demand and never stored. A QR code is a pure function
 * of the URL it encodes, so persisting the bytes would mean maintaining a cache
 * of something we can always recompute in a millisecond — with the added
 * liability of it going stale if a custom alias changes.
 */

import QRCode from 'qrcode';
import type { QrQuery } from '@shortly/shared';

/** PNG buffer, for embedding and download. */
export async function generateQrPng(url: string, options: QrQuery): Promise<Buffer> {
  return QRCode.toBuffer(url, {
    type: 'png',
    width: options.size,
    errorCorrectionLevel: options.errorCorrection,
    /**
     * The quiet zone — the mandatory blank border. The spec requires 4 modules;
     * scanners genuinely fail without it, because they cannot tell where the
     * pattern ends and the surrounding page begins.
     */
    margin: 4,
    color: { dark: '#000000ff', light: '#ffffffff' },
  });
}

/** SVG string, for print — resolution-independent, so it stays crisp at any size. */
export async function generateQrSvg(url: string, options: QrQuery): Promise<string> {
  return QRCode.toString(url, {
    type: 'svg',
    width: options.size,
    errorCorrectionLevel: options.errorCorrection,
    margin: 4,
  });
}
