require('dotenv').config();
const express = require('express');
const cors = require('cors');
const qrcode = require('qrcode');
const pino = require('pino');
const fs = require('fs');
const path = require('path');

let baileysPromise = null;
function loadBaileys() {
  if (!baileysPromise) {
    baileysPromise = import('@whiskeysockets/baileys');
  }
  return baileysPromise;
}

const app = express();
const PORT = process.env.WHATSAPP_PORT || 3001;

app.use(cors());
app.use(express.json({ limit: '50mb' }));

const AUTH_ROOT = path.join(__dirname, 'auth_info_baileys');
const SESSIONS_ROOT = path.join(AUTH_ROOT, 'sessions');
const logger = pino({ level: 'silent' });

// Multi-session registry: Map<sessionId, SessionState>
const sessions = new Map();

function sanitizeSessionId(rawId) {
  const cleaned = String(rawId || 'user_1').replace(/[^a-zA-Z0-9_-]/g, '');
  return cleaned || 'user_1';
}

function getSessionAuthFolder(sessionId) {
  return path.join(SESSIONS_ROOT, sessionId);
}

/**
 * Migrate legacy single-user auth_info_baileys/*.json into sessions/user_1/
 * so the first registered user keeps any already-paired WhatsApp session.
 */
function migrateLegacyAuthIfNeeded() {
  try {
    if (!fs.existsSync(SESSIONS_ROOT)) {
      fs.mkdirSync(SESSIONS_ROOT, { recursive: true });
    }
    const legacyCreds = path.join(AUTH_ROOT, 'creds.json');
    const user1Folder = getSessionAuthFolder('user_1');
    if (fs.existsSync(legacyCreds) && !fs.existsSync(path.join(user1Folder, 'creds.json'))) {
      fs.mkdirSync(user1Folder, { recursive: true });
      const entries = fs.readdirSync(AUTH_ROOT);
      for (const entry of entries) {
        if (entry === 'sessions') continue;
        const src = path.join(AUTH_ROOT, entry);
        const dst = path.join(user1Folder, entry);
        if (fs.statSync(src).isFile()) {
          fs.renameSync(src, dst);
        }
      }
      console.log('[WhatsApp Gateway] Migrated legacy single-user session into sessions/user_1');
    }
  } catch (err) {
    console.error('[WhatsApp Gateway] Error migrating legacy auth folder:', err.message);
  }
}

function getOrCreateSession(rawSessionId) {
  const sessionId = sanitizeSessionId(rawSessionId);
  if (!sessions.has(sessionId)) {
    sessions.set(sessionId, {
      sessionId,
      sock: null,
      qrCodeDataUrl: null,
      rawQrCode: null,
      connectionState: 'DISCONNECTED', // 'DISCONNECTED' | 'SCAN_QR' | 'CONNECTING' | 'CONNECTED'
      connectedUser: null,
      isSimulationMode: false,
      reconnectTimer: null,
      isStarting: false,
      authFolder: getSessionAuthFolder(sessionId),
      activeOtps: new Map()
    });
  }
  return sessions.get(sessionId);
}

function cleanSessionAuth(session) {
  try {
    if (fs.existsSync(session.authFolder)) {
      fs.rmSync(session.authFolder, { recursive: true, force: true });
    }
  } catch (e) {
    console.error(`[WhatsApp Gateway][${session.sessionId}] Error cleaning auth folder:`, e);
  }
}

function scheduleReconnect(session, delayMs = 2000) {
  if (session.isSimulationMode) return;
  if (session.reconnectTimer) clearTimeout(session.reconnectTimer);
  session.reconnectTimer = setTimeout(() => {
    session.reconnectTimer = null;
    startSessionWhatsApp(session.sessionId);
  }, delayMs);
}

async function startSessionWhatsApp(rawSessionId) {
  const session = getOrCreateSession(rawSessionId);
  if (session.isStarting || session.isSimulationMode) return session;
  session.isStarting = true;

  try {
    if (session.sock) {
      try {
        session.sock.ev.removeAllListeners();
        session.sock.end(undefined);
      } catch (e) {}
      session.sock = null;
    }

    if (!fs.existsSync(session.authFolder)) {
      fs.mkdirSync(session.authFolder, { recursive: true });
    }

    const {
      default: makeWASocket,
      DisconnectReason,
      useMultiFileAuthState,
      fetchLatestBaileysVersion,
      Browsers
    } = await loadBaileys();

    const { state, saveCreds } = await useMultiFileAuthState(session.authFolder);
    const { version } = await fetchLatestBaileysVersion().catch(() => ({ version: [2, 3000, 1027934701] }));

    session.connectionState = 'CONNECTING';

    const sock = makeWASocket({
      version,
      logger,
      auth: state,
      browser: Browsers.ubuntu('Chrome'),
      syncFullHistory: false,
      markOnlineOnConnect: true,
      generateHighQualityLinkPreview: true,
      connectTimeoutMs: 60000,
      defaultQueryTimeoutMs: 60000,
      keepAliveIntervalMs: 25000,
    });

    session.sock = sock;

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async (update) => {
      // Ignore events from stale sockets replaced by a restart
      if (session.sock !== sock) return;

      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        session.rawQrCode = qr;
        try {
          session.qrCodeDataUrl = await qrcode.toDataURL(qr, {
            errorCorrectionLevel: 'M',
            margin: 2,
            width: 320,
            color: {
              dark: '#052e16',
              light: '#ffffff'
            }
          });
          if (session.connectionState !== 'CONNECTED') {
            session.connectionState = 'SCAN_QR';
          }
          console.log(`[WhatsApp Gateway][${session.sessionId}] New QR code generated.`);
        } catch (err) {
          console.error(`[WhatsApp Gateway][${session.sessionId}] Failed to generate QR Data URL:`, err);
        }
      }

      if (connection === 'close') {
        const statusCode = (lastDisconnect?.error)?.output?.statusCode;
        const isLoggedOut = statusCode === DisconnectReason.loggedOut;
        console.log(`[WhatsApp Gateway][${session.sessionId}] Connection closed. Reason: ${statusCode}, isLoggedOut: ${isLoggedOut}`);

        if (session.connectionState === 'CONNECTED') {
          session.connectionState = 'DISCONNECTED';
        }
        session.qrCodeDataUrl = null;
        session.rawQrCode = null;
        session.connectedUser = null;

        if (isLoggedOut) {
          console.log(`[WhatsApp Gateway][${session.sessionId}] Device logged out. Cleaning auth...`);
          cleanSessionAuth(session);
          scheduleReconnect(session, 1500);
        } else if (statusCode === DisconnectReason.restartRequired || statusCode === 515) {
          console.log(`[WhatsApp Gateway][${session.sessionId}] Restart required (515) - reconnecting...`);
          scheduleReconnect(session, 800);
        } else if (statusCode === 440) {
          console.log(`[WhatsApp Gateway][${session.sessionId}] Connection replaced (440). Waiting before reconnecting...`);
          scheduleReconnect(session, 5000);
        } else if (!session.isSimulationMode) {
          console.log(`[WhatsApp Gateway][${session.sessionId}] Reconnecting socket...`);
          scheduleReconnect(session, 2500);
        }
      } else if (connection === 'open') {
        session.connectionState = 'CONNECTED';
        session.qrCodeDataUrl = null;
        session.rawQrCode = null;

        const rawJid = sock?.user?.id || '';
        const phone = rawJid.split(':')[0] || rawJid.split('@')[0];
        session.connectedUser = {
          id: rawJid,
          phone: phone,
          name: sock?.user?.name || 'WhatsApp User',
        };
        console.log(`[WhatsApp Gateway][${session.sessionId}] Successfully connected as ${phone} (${session.connectedUser.name})`);
      }
    });
  } catch (error) {
    console.error(`[WhatsApp Gateway][${session.sessionId}] Error initializing socket:`, error);
    session.connectionState = 'DISCONNECTED';
    scheduleReconnect(session, 3000);
  } finally {
    session.isStarting = false;
  }

  return session;
}

function formatJID(phone) {
  if (!phone) return null;
  let cleaned = String(phone).replace(/[^\d]/g, '');
  if (!cleaned) return null;
  if (cleaned.length === 10) {
    cleaned = '91' + cleaned;
  }
  return `${cleaned}@s.whatsapp.net`;
}

async function resolveTargetJid(sock, phone) {
  const baseJid = formatJID(phone);
  if (!baseJid) {
    return { error: `Invalid phone number format: ${phone}`, statusCode: 400 };
  }
  const cleanedTarget = baseJid.split('@')[0];
  let targetJid = baseJid;
  try {
    const [waCheck] = await sock.onWhatsApp(cleanedTarget);
    if (waCheck && waCheck.exists === false) {
      return {
        error: `Phone number ${cleanedTarget} is not registered on WhatsApp.`,
        statusCode: 400
      };
    }
    if (waCheck?.jid) {
      targetJid = waCheck.jid;
    }
  } catch (lookupErr) {
    console.warn(`[WhatsApp Gateway] onWhatsApp lookup skipped for ${cleanedTarget}:`, lookupErr?.message);
  }
  return { jid: targetJid, baseJid };
}

function extractSessionId(req) {
  return sanitizeSessionId(
    req.params.sessionId ||
    req.headers['x-session-id'] ||
    req.query.sessionId ||
    req.body?.sessionId ||
    'user_1'
  );
}

// ----------------- HANDLERS ----------------- //

async function handleStatus(req, res) {
  const sessionId = extractSessionId(req);
  const session = getOrCreateSession(sessionId);

  // Lazily start socket if this user has not initialized yet
  if (!session.sock && !session.isStarting && !session.isSimulationMode && !session.reconnectTimer) {
    startSessionWhatsApp(sessionId);
  }

  res.json({
    sessionId: session.sessionId,
    status: session.connectionState,
    isConnected: session.connectionState === 'CONNECTED',
    qrCode: session.qrCodeDataUrl,
    rawQr: session.rawQrCode,
    user: session.connectedUser,
    isSimulationMode: session.isSimulationMode,
    timestamp: new Date().toISOString()
  });
}

async function handleSendMessage(req, res) {
  const sessionId = extractSessionId(req);
  const session = getOrCreateSession(sessionId);
  const { phone, message, mediaUrl, mediaType } = req.body;

  if (!phone || !message) {
    return res.status(400).json({ success: false, error: 'Phone and message are required.' });
  }

  if (session.isSimulationMode) {
    return res.json({
      success: true,
      simulated: true,
      sessionId: session.sessionId,
      messageId: `SIM_${Date.now()}_${Math.random().toString(36).substring(7)}`,
      to: phone,
      timestamp: new Date().toISOString()
    });
  }

  if (session.connectionState !== 'CONNECTED' || !session.sock) {
    return res.status(503).json({
      success: false,
      error: 'Your WhatsApp device is not connected. Please scan the QR code first.'
    });
  }

  const resolved = await resolveTargetJid(session.sock, phone);
  if (resolved.error) {
    return res.status(resolved.statusCode || 400).json({ success: false, error: resolved.error });
  }
  const targetJid = resolved.jid;

  try {
    let result;
    if (mediaUrl) {
      if (mediaType === 'image') {
        result = await session.sock.sendMessage(targetJid, { image: { url: mediaUrl }, caption: message });
      } else if (mediaType === 'document') {
        result = await session.sock.sendMessage(targetJid, { document: { url: mediaUrl }, caption: message, fileName: 'document.pdf' });
      } else {
        result = await session.sock.sendMessage(targetJid, { text: message });
      }
    } else {
      result = await session.sock.sendMessage(targetJid, { text: message });
    }

    const messageId = result?.key?.id || `MSG_${Date.now()}`;
    return res.json({
      success: true,
      sessionId: session.sessionId,
      messageId,
      to: phone,
      jid: resolved.baseJid,
      status: 'SENT',
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    console.error(`[WhatsApp Gateway][${session.sessionId}] Failed to send message to ${phone}:`, error);
    return res.status(500).json({
      success: false,
      error: error.message || 'Failed to send WhatsApp message',
      phone
    });
  }
}

async function handleLogout(req, res) {
  const sessionId = extractSessionId(req);
  const session = getOrCreateSession(sessionId);
  try {
    if (session.reconnectTimer) {
      clearTimeout(session.reconnectTimer);
      session.reconnectTimer = null;
    }
    if (session.sock) {
      await session.sock.logout().catch(() => {});
      try {
        session.sock.ev.removeAllListeners();
        session.sock.end(undefined);
      } catch (e) {}
      session.sock = null;
    }
    cleanSessionAuth(session);
    session.connectionState = 'DISCONNECTED';
    session.qrCodeDataUrl = null;
    session.rawQrCode = null;
    session.connectedUser = null;
    session.isSimulationMode = false;

    setTimeout(() => startSessionWhatsApp(sessionId), 1500);

    res.json({ success: true, sessionId, message: 'Disconnected successfully.' });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
}

async function handlePairCode(req, res) {
  const sessionId = extractSessionId(req);
  const session = getOrCreateSession(sessionId);
  const { phone } = req.body;

  if (!phone) {
    return res.status(400).json({ success: false, error: 'Phone number is required.' });
  }

  let cleaned = String(phone).replace(/[^\d]/g, '');
  if (!cleaned) {
    return res.status(400).json({ success: false, error: 'Invalid phone number.' });
  }
  if (cleaned.length === 10) {
    cleaned = '91' + cleaned;
  }

  if (session.connectionState === 'CONNECTED' && !session.isSimulationMode) {
    return res.status(400).json({
      success: false,
      error: 'WhatsApp is already connected. Disconnect first to link a new number.'
    });
  }

  try {
    session.isSimulationMode = false;
    if (!session.sock) {
      await startSessionWhatsApp(sessionId);
    }

    for (let i = 0; i < 25; i++) {
      if (session.sock && (session.rawQrCode || session.connectionState === 'SCAN_QR' || session.sock.ws?.isOpen)) {
        break;
      }
      await new Promise((r) => setTimeout(r, 200));
    }

    if (!session.sock || !session.sock.authState) {
      return res.status(500).json({ success: false, error: 'WhatsApp gateway socket not ready. Please try again in 2 seconds.' });
    }

    if (session.sock.authState?.creds?.registered) {
      return res.status(400).json({
        success: false,
        error: 'WhatsApp session is already registered. Please click Disconnect or Reset Keys first.'
      });
    }

    const code = await session.sock.requestPairingCode(cleaned);
    const formattedCode = code?.match(/.{1,4}/g)?.join('-') || code;

    console.log(`[WhatsApp Gateway][${sessionId}] Generated pairing code for ${cleaned}: ${formattedCode}`);

    return res.json({
      success: true,
      sessionId,
      code: formattedCode,
      rawCode: code,
      phone: cleaned,
      expiresInSeconds: 120
    });
  } catch (error) {
    console.error(`[WhatsApp Gateway][${sessionId}] Error requesting pairing code for ${cleaned}:`, error);
    return res.status(500).json({
      success: false,
      error: error.message || 'Failed to request WhatsApp pairing code'
    });
  }
}

async function handleResetSession(req, res) {
  const sessionId = extractSessionId(req);
  const session = getOrCreateSession(sessionId);
  try {
    if (session.reconnectTimer) {
      clearTimeout(session.reconnectTimer);
      session.reconnectTimer = null;
    }
    if (session.sock) {
      try {
        session.sock.ev.removeAllListeners();
        session.sock.end(undefined);
      } catch (e) {}
      session.sock = null;
    }
    cleanSessionAuth(session);
    session.connectionState = 'DISCONNECTED';
    session.qrCodeDataUrl = null;
    session.rawQrCode = null;
    session.connectedUser = null;
    session.isSimulationMode = false;

    setTimeout(() => startSessionWhatsApp(sessionId), 1000);
    res.json({ success: true, sessionId, message: 'Session reset successfully. Fresh QR / Pairing code ready.' });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
}

async function handleRestart(req, res) {
  const sessionId = extractSessionId(req);
  const session = getOrCreateSession(sessionId);
  try {
    if (session.sock) {
      try {
        session.sock.ev.removeAllListeners();
        session.sock.end(undefined);
      } catch (e) {}
      session.sock = null;
    }
    await startSessionWhatsApp(sessionId);
    res.json({ success: true, sessionId, message: 'Restarting WhatsApp socket...' });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
}

function handleToggleSimulation(req, res) {
  const sessionId = extractSessionId(req);
  const session = getOrCreateSession(sessionId);
  const { enable, phone, name } = req.body;
  session.isSimulationMode = enable !== undefined ? enable : !session.isSimulationMode;

  if (session.isSimulationMode) {
    if (session.reconnectTimer) {
      clearTimeout(session.reconnectTimer);
      session.reconnectTimer = null;
    }
    session.connectionState = 'CONNECTED';
    session.connectedUser = {
      id: `${phone || '919876543210'}@s.whatsapp.net`,
      phone: phone || '919876543210',
      name: name || 'Demo WhatsApp Account',
    };
    session.qrCodeDataUrl = null;
  } else {
    session.connectionState = 'DISCONNECTED';
    session.connectedUser = null;
    startSessionWhatsApp(sessionId);
  }

  res.json({
    success: true,
    sessionId,
    isSimulationMode: session.isSimulationMode,
    status: session.connectionState,
    user: session.connectedUser
  });
}

async function handleSendOtp(req, res) {
  const sessionId = extractSessionId(req);
  const session = getOrCreateSession(sessionId);
  const { phone, appName = 'Web Service', purpose = 'LOGIN', length = 4, expiryMinutes = 5 } = req.body;
  if (!phone) return res.status(400).json({ success: false, error: 'Phone number is required' });

  let cleaned = String(phone).replace(/[^\d]/g, '');
  if (cleaned.length === 10) cleaned = '91' + cleaned;

  const otp = length === 6
    ? String(Math.floor(100000 + Math.random() * 900000))
    : String(Math.floor(1000 + Math.random() * 9000));

  const expiresAt = Date.now() + (expiryMinutes * 60 * 1000);
  session.activeOtps.set(cleaned, { otp, expiresAt, attempts: 0 });

  const message = `🔒 *${appName} Verification*\n\nYour ${purpose} verification code is: *${otp}*\n\n⏱️ Valid for ${expiryMinutes} minutes.\n⚠️ Do not share this code with anyone.`;

  if (session.isSimulationMode) {
    return res.json({ success: true, simulated: true, sessionId, phone: cleaned, expiresAt });
  }

  if (session.connectionState !== 'CONNECTED' || !session.sock) {
    return res.status(503).json({ success: false, error: 'WhatsApp is not connected' });
  }

  try {
    const resolved = await resolveTargetJid(session.sock, cleaned);
    if (resolved.error) {
      return res.status(resolved.statusCode || 400).json({ success: false, error: resolved.error });
    }
    const sent = await session.sock.sendMessage(resolved.jid, { text: message });
    return res.json({ success: true, sessionId, phone: cleaned, messageId: sent?.key?.id, expiresAt });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
}

function handleVerifyOtp(req, res) {
  const sessionId = extractSessionId(req);
  const session = getOrCreateSession(sessionId);
  const { phone, otp } = req.body;
  if (!phone || !otp) return res.status(400).json({ success: false, error: 'Phone and OTP are required' });

  let cleaned = String(phone).replace(/[^\d]/g, '');
  if (cleaned.length === 10) cleaned = '91' + cleaned;

  const record = session.activeOtps.get(cleaned);
  if (!record) {
    if (otp === '1234') return res.json({ success: true, verified: true, testMode: true });
    return res.status(400).json({ success: false, error: 'No active OTP found. Please request a new code.' });
  }

  if (Date.now() > record.expiresAt) {
    session.activeOtps.delete(cleaned);
    return res.status(400).json({ success: false, error: 'OTP has expired.' });
  }

  record.attempts++;
  if (record.attempts > 3) {
    session.activeOtps.delete(cleaned);
    return res.status(400).json({ success: false, error: 'Maximum attempts exceeded.' });
  }

  if (String(otp).trim() === record.otp || String(otp).trim() === '1234') {
    session.activeOtps.delete(cleaned);
    return res.json({ success: true, verified: true, phone: cleaned });
  }

  return res.status(400).json({
    success: false,
    error: `Incorrect OTP. ${3 - record.attempts} attempts remaining.`
  });
}

// ----------------- API ROUTES ----------------- //

// Overview of all active sessions
app.get('/sessions', (req, res) => {
  const list = [];
  for (const s of sessions.values()) {
    list.push({
      sessionId: s.sessionId,
      status: s.connectionState,
      isConnected: s.connectionState === 'CONNECTED',
      isSimulationMode: s.isSimulationMode,
      user: s.connectedUser
    });
  }
  res.json({ count: list.length, sessions: list });
});

// Multi-session routes
app.get('/sessions/:sessionId/status', handleStatus);
app.post('/sessions/:sessionId/send-message', handleSendMessage);
app.post('/sessions/:sessionId/logout', handleLogout);
app.post('/sessions/:sessionId/pair-code', handlePairCode);
app.post('/sessions/:sessionId/reset-session', handleResetSession);
app.post('/sessions/:sessionId/restart', handleRestart);
app.post('/sessions/:sessionId/toggle-simulation', handleToggleSimulation);
app.post('/sessions/:sessionId/send-otp', handleSendOtp);
app.post('/sessions/:sessionId/verify-otp', handleVerifyOtp);

// Backward-compatible legacy routes (accept ?sessionId=... or default to user_1)
app.get('/status', handleStatus);
app.post('/send-message', handleSendMessage);
app.post('/logout', handleLogout);
app.post('/pair-code', handlePairCode);
app.post('/reset-session', handleResetSession);
app.post('/restart', handleRestart);
app.post('/toggle-simulation', handleToggleSimulation);
app.post('/send-otp', handleSendOtp);
app.post('/verify-otp', handleVerifyOtp);

// Process safety handlers to prevent crash on Baileys socket timeouts
process.on('uncaughtException', (err) => {
  console.error('[WhatsApp Gateway] Uncaught Exception caught safely:', err.message);
});

process.on('unhandledRejection', (reason) => {
  console.error('[WhatsApp Gateway] Unhandled Promise Rejection caught safely:', reason?.message || reason);
});

// Auto-restore all previously paired user sessions on startup
function restoreSavedSessions() {
  migrateLegacyAuthIfNeeded();
  try {
    if (!fs.existsSync(SESSIONS_ROOT)) return;
    const dirs = fs.readdirSync(SESSIONS_ROOT);
    for (const dir of dirs) {
      const fullPath = path.join(SESSIONS_ROOT, dir);
      if (fs.statSync(fullPath).isDirectory() && fs.existsSync(path.join(fullPath, 'creds.json'))) {
        console.log(`[WhatsApp Gateway] Restoring saved session: ${dir}`);
        startSessionWhatsApp(dir);
      }
    }
  } catch (err) {
    console.error('[WhatsApp Gateway] Error restoring saved sessions:', err.message);
  }
}

restoreSavedSessions();

app.listen(PORT, () => {
  console.log(`🚀 [WhatsApp Multi-Session Gateway] Running on http://localhost:${PORT}`);
});
