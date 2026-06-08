'use strict';

const express   = require('express');
const http      = require('http');
const fs        = require('fs');
const path      = require('path');
const multer    = require('multer');
const axios     = require('axios');
const cors      = require('cors');
const morgan    = require('morgan');
const rateLimit = require('express-rate-limit');

// ─── Config ───────────────────────────────────────────────────────────────────
const CONFIG = {
  SERVER_PORT      : process.env.PORT         || 3000,
  API_SECRET       : process.env.API_SECRET   || 'CHANGE_THIS_SECRET_KEY',
  STORAGE_PATH     : process.env.STORAGE_PATH || path.join(__dirname, '..', 'storage'),
  MAX_FILE_SIZE    : parseInt(process.env.MAX_FILE_SIZE || '524288000'), // 500 MB
  PHONE_TIMEOUT_MS : parseInt(process.env.PHONE_TIMEOUT || '30000'),
};

// ─── App ──────────────────────────────────────────────────────────────────────
const app = express();

// Registry: deviceId → { ip, port, deviceName, lastSeen }
const phoneRegistry = new Map();

fs.mkdirSync(CONFIG.STORAGE_PATH, { recursive: true });

// ─── Middleware ───────────────────────────────────────────────────────────────
app.use(cors());
app.use(morgan('combined'));
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(rateLimit({ windowMs: 60_000, max: 300 }));
app.use(express.static(path.join(__dirname, '..', 'public')));

// ─── Auth ─────────────────────────────────────────────────────────────────────
function requireSecret(req, res, next) {
  const token = req.headers['x-api-secret'] || req.query.secret;
  if (token !== CONFIG.API_SECRET) return res.status(401).json({ error: 'Unauthorized' });
  next();
}

// ─── Multer ───────────────────────────────────────────────────────────────────
const storage = multer.diskStorage({
  destination: (req, _file, cb) => {
    const dest = path.join(CONFIG.STORAGE_PATH, sanitizePath(req.query.dir || ''));
    fs.mkdirSync(dest, { recursive: true });
    cb(null, dest);
  },
  filename: (_req, file, cb) => cb(null, file.originalname),
});
const upload = multer({ storage, limits: { fileSize: CONFIG.MAX_FILE_SIZE } });

// ─── Helpers ──────────────────────────────────────────────────────────────────
function sanitizePath(p) {
  return path.normalize(p).replace(/^(\.\.(\/|\\|$))+/, '');
}

function getPhone(deviceId) {
  const phone = phoneRegistry.get(deviceId);
  if (!phone) throw new Error(`Phone "${deviceId}" not connected`);
  return phone;
}

async function proxyGet(deviceId, endpoint, res, stream = false) {
  try {
    const phone    = getPhone(deviceId);
    const url      = `http://${phone.ip}:${phone.port}${endpoint}`;
    const response = await axios.get(url, {
      timeout      : CONFIG.PHONE_TIMEOUT_MS,
      responseType : stream ? 'stream' : 'json',
      headers      : { 'X-Server-Secret': CONFIG.API_SECRET },
    });
    if (stream) {
      res.setHeader('Content-Type', response.headers['content-type'] || 'application/octet-stream');
      if (response.headers['content-length'])
        res.setHeader('Content-Length', response.headers['content-length']);
      response.data.pipe(res);
    } else {
      res.json(response.data);
    }
  } catch (err) {
    console.error('[proxyGet]', err.message);
    res.status(502).json({ error: 'Cannot reach phone', detail: err.message });
  }
}

async function proxyPost(deviceId, endpoint, body, res) {
  try {
    const phone    = getPhone(deviceId);
    const url      = `http://${phone.ip}:${phone.port}${endpoint}`;
    const response = await axios.post(url, body, {
      timeout : CONFIG.PHONE_TIMEOUT_MS,
      headers : { 'X-Server-Secret': CONFIG.API_SECRET },
    });
    res.json(response.data);
  } catch (err) {
    console.error('[proxyPost]', err.message);
    res.status(502).json({ error: 'Cannot reach phone', detail: err.message });
  }
}

// ─── Phone Registration ───────────────────────────────────────────────────────
// APK calls this every 30s as heartbeat
app.post('/phone/register', requireSecret, (req, res) => {
  const { deviceId, port, deviceName } = req.body;
  if (!deviceId || !port) return res.status(400).json({ error: 'deviceId and port required' });

  const ip = req.headers['x-forwarded-for']?.split(',')[0].trim()
           || req.socket.remoteAddress;

  phoneRegistry.set(deviceId, {
    ip,
    port       : parseInt(port),
    deviceName : deviceName || deviceId,
    lastSeen   : Date.now(),
  });

  console.log(`[REGISTER] ${deviceName || deviceId} → ${ip}:${port}`);
  res.json({ ok: true, serverTime: Date.now() });
});

// Remove phones silent for more than 2 minutes
setInterval(() => {
  const cutoff = Date.now() - 120_000;
  for (const [id, info] of phoneRegistry) {
    if (info.lastSeen < cutoff) {
      console.log(`[CLEANUP] Stale phone removed: ${id}`);
      phoneRegistry.delete(id);
    }
  }
}, 30_000);

// ─── API: Devices ─────────────────────────────────────────────────────────────
app.get('/api/devices', requireSecret, (_req, res) => {
  const list = [];
  for (const [id, info] of phoneRegistry)
    list.push({ deviceId: id, deviceName: info.deviceName, lastSeen: info.lastSeen });
  res.json(list);
});

// ─── API: Phone Files ─────────────────────────────────────────────────────────
app.get('/api/phone/:id/files', requireSecret, async (req, res) => {
  const p = req.query.path || '/sdcard';
  await proxyGet(req.params.id, `/files?path=${encodeURIComponent(p)}`, res);
});

app.get('/api/phone/:id/download', requireSecret, async (req, res) => {
  const p = req.query.path;
  if (!p) return res.status(400).json({ error: 'path required' });
  res.setHeader('Content-Disposition', `attachment; filename="${path.basename(p)}"`);
  await proxyGet(req.params.id, `/download?path=${encodeURIComponent(p)}`, res, true);
});

app.post('/api/phone/:id/upload', requireSecret, async (req, res) => {
  const { serverPath, phonePath } = req.body;
  if (!serverPath || !phonePath)
    return res.status(400).json({ error: 'serverPath and phonePath required' });

  const abs = path.join(CONFIG.STORAGE_PATH, sanitizePath(serverPath));
  if (!fs.existsSync(abs)) return res.status(404).json({ error: 'File not found on server' });

  try {
    const phone      = getPhone(req.params.id);
    const stat       = fs.statSync(abs);
    const response   = await axios.post(
      `http://${phone.ip}:${phone.port}/upload`,
      fs.createReadStream(abs),
      {
        timeout : CONFIG.PHONE_TIMEOUT_MS + stat.size / 100_000,
        headers : {
          'X-Server-Secret': CONFIG.API_SECRET,
          'X-Phone-Path'   : phonePath,
          'Content-Type'   : 'application/octet-stream',
          'Content-Length' : stat.size,
        },
      }
    );
    res.json(response.data);
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

app.delete('/api/phone/:id/delete', requireSecret, async (req, res) => {
  const p = req.query.path;
  if (!p) return res.status(400).json({ error: 'path required' });
  await proxyPost(req.params.id, '/delete', { path: p }, res);
});

app.post('/api/phone/:id/mkdir', requireSecret, async (req, res) => {
  await proxyPost(req.params.id, '/mkdir', req.body, res);
});

// ─── API: Server Storage ──────────────────────────────────────────────────────
app.get('/api/server/files', requireSecret, (req, res) => {
  const rel = sanitizePath(req.query.dir || '');
  const abs = path.join(CONFIG.STORAGE_PATH, rel);
  if (!fs.existsSync(abs)) return res.status(404).json({ error: 'Directory not found' });

  const entries = fs.readdirSync(abs, { withFileTypes: true }).map(e => ({
    name    : e.name,
    isDir   : e.isDirectory(),
    path    : path.join(rel, e.name).replace(/\\/g, '/'),
    size    : e.isDirectory() ? null : fs.statSync(path.join(abs, e.name)).size,
    modTime : fs.statSync(path.join(abs, e.name)).mtimeMs,
  }));

  res.json({ dir: rel, entries });
});

app.post('/api/server/upload', requireSecret, upload.array('files'), (req, res) => {
  res.json({ uploaded: req.files.map(f => f.filename) });
});

app.get('/api/server/download', requireSecret, (req, res) => {
  const abs = path.join(CONFIG.STORAGE_PATH, sanitizePath(req.query.path || ''));
  if (!fs.existsSync(abs)) return res.status(404).json({ error: 'File not found' });
  res.download(abs);
});

app.delete('/api/server/delete', requireSecret, (req, res) => {
  const abs = path.join(CONFIG.STORAGE_PATH, sanitizePath(req.query.path || ''));
  if (!fs.existsSync(abs)) return res.status(404).json({ error: 'File not found' });
  fs.rmSync(abs, { recursive: true });
  res.json({ ok: true });
});

app.post('/api/server/mkdir', requireSecret, (req, res) => {
  const abs = path.join(CONFIG.STORAGE_PATH, sanitizePath(req.body.dir || ''));
  fs.mkdirSync(abs, { recursive: true });
  res.json({ ok: true });
});

// ─── Health ───────────────────────────────────────────────────────────────────
app.get('/health', (_req, res) =>
  res.json({ status: 'ok', uptime: Math.floor(process.uptime()) })
);

// ─── Start ────────────────────────────────────────────────────────────────────
http.createServer(app).listen(CONFIG.SERVER_PORT, '0.0.0.0', () => {
  console.log(`[BOOT] Phone-Bridge running on http://0.0.0.0:${CONFIG.SERVER_PORT}`);
  console.log(`[BOOT] Storage: ${CONFIG.STORAGE_PATH}`);
});

process.on('uncaughtException',  err => console.error('[FATAL]', err));
process.on('unhandledRejection', err => console.error('[UNHANDLED]', err));
