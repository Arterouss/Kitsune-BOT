// index.js - Titik Masuk dan Pengelola Koneksi Bot WhatsApp Baileys
import { makeWASocket, useMultiFileAuthState, DisconnectReason, Browsers } from '@whiskeysockets/baileys';
import { Boom } from '@hapi/boom';
import pino from 'pino';
import readline from 'readline';
import qrcode from 'qrcode-terminal';
import { config } from './config.js';
import { messageHandler, isBotActiveNow } from './handler.js';
import { initMongo } from './lib/rpg.js';
import { syncAiConfigFromMongo } from './lib/ai.js';
import { patchSoundStickerProto } from './lib/soundStickerProto.js';
import { resolveWaWebVersion } from './lib/waVersion.js';

patchSoundStickerProto();

import http from 'http';
import fs from 'fs';
import path from 'path';

// Inisialisasi Database Cloud MongoDB Atlas jika tersedia di Environment
initMongo().then(() => {
  syncAiConfigFromMongo().catch(() => {});
}).catch(() => {});

// Flag untuk menandai jika sesi lama di-logout sehingga tidak memulihkan sesi mati
let sessionInvalidated = false;

// Pulihkan sesi WhatsApp dari Environment Variable jika tersedia di Cloud (Render)
function restoreSession() {
  if (sessionInvalidated) return;
  if (process.env.SESSION_DATA) {
    try {
      const sessionDir = path.resolve('./session');
      if (!fs.existsSync(sessionDir)) {
        fs.mkdirSync(sessionDir, { recursive: true });
      }
      const credsPath = path.join(sessionDir, 'creds.json');
      if (!fs.existsSync(credsPath)) {
        const decoded = Buffer.from(process.env.SESSION_DATA, 'base64').toString('utf-8');
        fs.writeFileSync(credsPath, decoded);
        console.log('🔑 [SESSION RESTORED] Berhasil memulihkan sesi login WhatsApp dari Environment Variable!');
      }
    } catch (err) {
      console.error('Error saat memulihkan session dari SESSION_DATA:', err.message);
    }
  }
}
restoreSession();

// Pulihkan YouTube Cookies dari Environment Variable jika tersedia di Cloud (Render)
if (process.env.YOUTUBE_COOKIES || process.env.COOKIES_DATA) {
  try {
    const raw = process.env.YOUTUBE_COOKIES || process.env.COOKIES_DATA;
    const cookiesPath = path.resolve('./cookies.txt');
    if (!fs.existsSync(cookiesPath)) {
      const decoded = raw.startsWith('#')
        ? raw
        : Buffer.from(raw, 'base64').toString('utf-8');
      fs.writeFileSync(cookiesPath, decoded);
      console.log('🍪 [COOKIES RESTORED] Berhasil memulihkan cookies YouTube dari Environment Variable!');
    }
  } catch (err) {
    console.error('Error saat memulihkan cookies YouTube:', err.message);
  }
}

// Setup Interface Input Terminal
const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout
});
const question = (query) => new Promise((resolve) => rl.question(query, resolve));

let currentSock = null;

// Server Health Check untuk Cloud Hosting (Koyeb / Render / Railway) & Uptime Monitor
const PORT = process.env.PORT || 8080;
const server = http.createServer((req, res) => {
  const schedule = isBotActiveNow();
  const startStr = String(schedule.startHour ?? 5).padStart(2, '0') + ':00';
  const endStr = String(schedule.endHour ?? 23).padStart(2, '0') + ':00';

  const statusBadge = schedule.active
    ? `<div style="display: inline-block; padding: 10px 24px; background: #22c55e; color: #022c22; font-weight: bold; border-radius: 999px; margin-top: 20px;">
         🟢 BOT IS ACTIVE & HEALTHY (${startStr} - ${endStr} WIB)
       </div>`
    : `<div style="display: inline-block; padding: 10px 24px; background: #38bdf8; color: #082f49; font-weight: bold; border-radius: 999px; margin-top: 20px;">
         🌙 BOT IS IN SLEEP MODE (Offline ${endStr} - ${startStr} WIB)
       </div>`;

  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(`
    <!DOCTYPE html>
    <html>
      <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <title>Kitsune Bot Status</title>
      </head>
      <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; text-align: center; padding: 60px 20px; background: #0f172a; color: #f8fafc;">
        <h1 style="font-size: 2.8rem; margin-bottom: 10px;">🦊 ${config.botName}</h1>
        <p style="font-size: 1.1rem; color: #94a3b8; margin-top: 0;">Private Multi-Device WhatsApp Bot by <strong>${config.ownerName}</strong></p>
        ${statusBadge}
        <p style="margin-top: 24px; font-size: 0.95rem; color: #64748b;">
          HTTP 200 OK • Timezone: ${schedule.timezone || 'Asia/Jakarta'} • Uptime Monitor Keep-Alive
        </p>
      </body>
    </html>
  `);
});

server.listen(PORT, () => {
  console.log(`🌐 Server Web Health Check aktif di port ${PORT}`);
});

let consecutiveFailures = 0;

/**
 * Fungsi Utama Memulai Bot WhatsApp
 */
async function startBot() {
  if (currentSock) {
    try {
      currentSock.ev.removeAllListeners();
      currentSock.end(new Error('Reconnecting'));
    } catch {}
    currentSock = null;
  }

  console.log('====================================================');
  console.log(`🚀 Menjalankan ${config.botName}...`);
  console.log('====================================================');

  // 1. Inisialisasi Sesi Multi-File Auth (Bersihkan creds setengah jadi agar pairing tidak loop 401)
  const sessionCredsPath = path.resolve('./session/creds.json');
  if (fs.existsSync(sessionCredsPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(sessionCredsPath, 'utf-8'));
      if (!parsed?.registered && !parsed?.account) {
        fs.unlinkSync(sessionCredsPath);
      }
    } catch {}
  }

  const { state, saveCreds } = await useMultiFileAuthState('./session');
  const { version, isLatest, source } = await resolveWaWebVersion();
  console.log(`ℹ️ Menggunakan WA Web versi v${version.join('.')} (Latest: ${isLatest}, Source: ${source})`);

  // 2. Setup Socket Baileys
  const sock = makeWASocket({
    version,
    logger: pino({ level: 'silent' }), // Log hening agar terminal bersih dan rapi
    printQRInTerminal: !config.usePairingCode,
    auth: state,
    browser: Browsers.ubuntu('Chrome'),
    qrTimeout: 180_000,
    generateHighQualityLinkPreview: true,
    syncFullHistory: false,
    getMessage: async () => undefined
  });
  currentSock = sock;

  // 3. Login Menggunakan Pairing Code (Jika diaktifkan & belum login)
  if (config.usePairingCode && !sock.authState.creds.registered && !sock.authState.creds.account) {
    let phoneNumber = process.env.PHONE_NUMBER || config.phoneNumber;

    if (!phoneNumber) {
      console.log('\n[LOGIN PAIRING CODE]');
      console.log('Masukkan nomor WhatsApp Anda yang ingin dijadikan bot.');
      console.log('Format: gunakan kode negara tanpa spasi atau tanda + (Contoh: 6281234567890)');
      phoneNumber = await question('👉 Masukkan Nomor WhatsApp: ');
    }

    phoneNumber = (phoneNumber || '').replace(/[^0-9]/g, '');

    const requestPairing = async (retry = 0) => {
      try {
        await new Promise(r => setTimeout(r, 4000));
        if (sock !== currentSock || sock.authState.creds.registered || sock.authState.creds.account) return;
        console.log(`⏳ Meminta kode pairing untuk nomor ${phoneNumber}...`);
        const code = await sock.requestPairingCode(phoneNumber);
        if (sock !== currentSock) return;
        const formattedCode = code?.match(/.{1,4}/g)?.join('-') || code;
        console.log('\n┌──────────────────────────────────────────────┐');
        console.log(`│   KODE PAIRING ANDA:  \x1b[32m${formattedCode}\x1b[0m       │`);
        console.log('└──────────────────────────────────────────────┘');
        console.log('Cara menghubungkan:');
        console.log('1. Buka aplikasi WhatsApp di HP Anda');
        console.log('2. Buka menu titik tiga (⋮) > Perangkat Tertaut');
        console.log('3. Klik "Tautkan Perangkat"');
        console.log('4. Pilih opsi "Tautkan dengan nomor telepon saja" di bagian bawah');
        console.log(`5. Masukkan 8 digit kode di atas: ${formattedCode}\n`);
      } catch (err) {
        if (sock !== currentSock) return;
        if (retry < 5) {
          console.log(`⏳ Menunggu socket WhatsApp siap (${err.message}). Mencoba lagi dalam 4 detik...`);
          setTimeout(() => requestPairing(retry + 1), 4000);
        } else {
          console.error('❌ Gagal mendapatkan kode pairing:', err.message);
        }
      }
    };

    requestPairing();
  }

  // 4. Pantau Status Koneksi
  sock.ev.on('connection.update', (update) => {
    if (sock !== currentSock) return;
    const { connection, lastDisconnect, qr } = update;

    if (qr && !config.usePairingCode) {
      console.log('Silakan scan QR code di bawah menggunakan WhatsApp di HP:');
      qrcode.generate(qr, { small: true });
    }

    if (connection === 'close') {
      const statusCode = (lastDisconnect?.error instanceof Boom)
        ? lastDisconnect.error.output.statusCode
        : null;
      
      const isLoggedOut = statusCode === DisconnectReason.loggedOut;
      console.log(`⚠️ Koneksi terputus (Alasan: ${lastDisconnect?.error?.message || statusCode} | Kode: ${statusCode ?? '-'}). Reconnect: ${!isLoggedOut}`);

      if (isLoggedOut) {
        consecutiveFailures = 0;
        console.log('❌ Sesi WhatsApp telah kedaluwarsa atau di-logout dari HP.');
        console.log('🧹 Menghapus sesi lama dan membuat kode pairing baru...');
        try {
          fs.rmSync(path.resolve('./session'), { recursive: true, force: true });
        } catch {}
        sessionInvalidated = true;
        setTimeout(() => {
          console.log('🔄 Memulai ulang bot untuk meminta kode pairing baru...');
          startBot();
        }, 3000);
      } else {
        consecutiveFailures = statusCode === DisconnectReason.restartRequired ? 0 : consecutiveFailures + 1;
        const delayMs = statusCode === DisconnectReason.restartRequired
          ? 1500
          : Math.min(30000, 3000 * consecutiveFailures);
        console.log(`🔄 Menyambungkan ulang ke server WhatsApp dalam ${Math.round(delayMs / 1000)} detik...`);
        setTimeout(() => startBot(), delayMs);
      }
    } else if (connection === 'open') {
      consecutiveFailures = 0;
      saveCreds().catch(() => {});
      console.log('\n====================================================');
      console.log(`✅ BERHASIL TERHUBUNG! ${config.botName} siap digunakan.`);
      console.log(`📱 Coba kirim pesan ".menu" ke nomor bot.`);
      console.log('====================================================\n');

      // Tampilkan base64 creds untuk memudahkan update SESSION_DATA di Render
      try {
        const credsPath = path.resolve('./session/creds.json');
        if (fs.existsSync(credsPath)) {
          const credsBase64 = Buffer.from(fs.readFileSync(credsPath)).toString('base64');
          console.log('🔑 [KODE SESSION_DATA BARU UNTUK RENDER]:');
          console.log('Simpan kode di bawah ini ke Environment Variable SESSION_DATA di Render agar sesi permanen:');
          console.log('----------------------------------------------------');
          console.log(credsBase64);
          console.log('----------------------------------------------------\n');
        }
      } catch {}
    }
  });

  // 5. Simpan Kredensial Sesi Otomatis (hanya jika sudah berhasil pair/register)
  sock.ev.on('creds.update', () => {
    if (sock.authState.creds.registered || sock.authState.creds.account) {
      saveCreds();
    }
  });

  // 6. Tangani Pesan Masuk (Upsert) - Mendukung pesan masuk (notify) dan chat mandiri (append / self-chat)
  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify' && type !== 'append') return;

    for (const msg of messages) {
      await messageHandler(sock, msg);
    }
  });

  // 7. PROTEKSI KEAMANAN: Anti-Call (Otomatis Tolak Panggilan Suara & Video)
  sock.ev.on('call', async (callEvents) => {
    for (const call of callEvents) {
      if (call.status === 'offer') {
        try {
          await sock.rejectCall(call.id, call.from);
          await sock.sendMessage(call.from, {
            text: `⚠️ *PEMBERITAHUAN KEAMANAN:*\nNomor ini adalah *${config.botName}* dan tidak dapat menerima panggilan suara ataupun video.\n\nSilakan gunakan perintah chat WhatsApp (contoh: *.menu*).`
          });
          console.log(`🛡️ [ANTI-CALL] Panggilan dari ${call.from} otomatis ditolak.`);
        } catch (e) {
          console.error('Error saat menolak panggilan:', e.message);
        }
      }
    }
  });
}

// Menangani Error yang Tidak Tertangkap agar Bot Tidak Mati (Anti-Crash)
process.on('uncaughtException', (err) => {
  if (err?.message?.includes('Bad MAC')) {
    console.warn('⚠️ [SIGNAL DECRYPT] Kunci sesi enkripsi chat tidak sinkron (Bad MAC). Pesan dilewati dengan aman.');
    return;
  }
  console.error('[UNCAUGHT EXCEPTION]:', err);
});
process.on('unhandledRejection', (reason, promise) => {
  console.error('[UNHANDLED REJECTION]:', reason);
});

// Jalankan Bot
startBot();
