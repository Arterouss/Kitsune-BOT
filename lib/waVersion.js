// lib/waVersion.js - Resolver versi WA Web terbaru agar tidak tertolak error 405 (Connection Failure)
import { fetchLatestWaWebVersion, fetchLatestBaileysVersion } from '@whiskeysockets/baileys';

const FALLBACK_WA_VERSION = [2, 3000, 1057656196];

/**
 * Mengambil versi WA Web terbaru dengan memeriksa status `isLatest` secara eksplisit
 * (karena Baileys mengembalikan versi lama tanpa melempar error jika fetch gagal).
 */
export async function resolveWaWebVersion() {
  try {
    const waWeb = await fetchLatestWaWebVersion({});
    if (waWeb?.isLatest && Array.isArray(waWeb.version)) {
      return { version: waWeb.version, isLatest: true, source: 'wa-web' };
    }
  } catch {}

  try {
    const baileys = await fetchLatestBaileysVersion({});
    if (baileys?.isLatest && Array.isArray(baileys.version)) {
      return { version: baileys.version, isLatest: true, source: 'baileys-github' };
    }
  } catch {}

  return { version: FALLBACK_WA_VERSION, isLatest: false, source: 'fallback' };
}
