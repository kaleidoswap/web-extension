import { decodeQR } from "qr/decode.js";
import { log } from "@/lib/log";

/**
 * Decode a QR code from an image blob (e.g. one pasted from the clipboard).
 *
 * Draws the image to an offscreen canvas, reads the pixel data, and runs the
 * `qr` package's decoder (the same dependency used to render QR codes). Returns
 * the decoded text, or null if the image holds no readable QR code.
 */
export async function decodeQrFromImage(file: Blob): Promise<string | null> {
  try {
    const bitmap = await createImageBitmap(file);
    try {
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      ctx.drawImage(bitmap, 0, 0);
      const { data, width, height } = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
      const decoded = decodeQR({ width, height, data });
      return decoded?.trim() || null;
    } finally {
      bitmap.close();
    }
  } catch (err) {
    // No QR found, unreadable image, or unsupported format — treat as "no code".
    log.debug?.("[qr] failed to decode pasted image", err);
    return null;
  }
}
