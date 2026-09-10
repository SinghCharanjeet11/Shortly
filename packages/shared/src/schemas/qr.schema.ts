/**
 * QR code contract.
 */

import { z } from 'zod';

export const qrQuerySchema = z.object({
  /**
   * PNG for embedding and download; SVG for print, where it stays crisp at any
   * size. Both are generated on demand rather than stored — a QR code is a pure
   * function of the URL, so caching the bytes would be storing something we can
   * always recompute.
   */
  format: z.enum(['png', 'svg']).default('png'),

  /** Pixel width of the PNG. Ignored for SVG, which is resolution-independent. */
  size: z.coerce.number().int().min(64).max(1024).default(300),

  /**
   * Error-correction level: how much of the code can be damaged or obscured and
   * still scan. Higher levels add data, making the pattern denser.
   *
   * 'M' (~15%) is the default because it survives ordinary print wear while
   * staying readable at small sizes. 'H' (~30%) is the one to pick when placing
   * a logo over the centre.
   */
  errorCorrection: z.enum(['L', 'M', 'Q', 'H']).default('M'),
});

export type QrQuery = z.infer<typeof qrQuerySchema>;
