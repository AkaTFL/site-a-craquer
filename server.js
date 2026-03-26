const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const mysql = require('mysql2');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const UPLOAD_DIR = path.join(__dirname, 'uploads');
const ENV_PATH = path.join(__dirname, '.env');

function loadEnvFile() {
  if (!fs.existsSync(ENV_PATH)) return;
  const text = fs.readFileSync(ENV_PATH, 'utf8');
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const eq = t.indexOf('=');
    if (eq === -1) continue;
    const key = t.slice(0, eq).trim();
    let val = t.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = val;
  }
}

loadEnvFile();

if (!fs.existsSync(UPLOAD_DIR)) {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}

const db = mysql.createPool({
  host: process.env.DB_HOST,
  port: process.env.DB_PORT || 3306,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  waitForConnections: true,
  connectionLimit: 10,
});

const sessions = new Map();
const SESSION_MAX_AGE_SEC = 7 * 24 * 60 * 60;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.ico': 'image/x-icon',
};

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i === -1) continue;
    const k = part.slice(0, i).trim();
    out[k] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function getSessionId(req) {
  return parseCookies(req.headers.cookie || '').session_id || null;
}

function getSession(req) {
  const sid = getSessionId(req);
  if (!sid) return null;
  return sessions.get(sid) || null;
}

function newSessionId() {
  return crypto.randomBytes(24).toString('hex');
}

function sessionCookieValue(sid) {
  return `session_id=${sid}; Path=/; Max-Age=${SESSION_MAX_AGE_SEC}`;
}

const CLEAR_SESSION_COOKIE = 'session_id=; Path=/; Max-Age=0';

function readBodyBuffer(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        req.destroy();
        reject(new Error('body_too_large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function parseUrlEncoded(bodyStr) {
  const params = new URLSearchParams(bodyStr);
  const out = {};
  for (const [k, v] of params) out[k] = v;
  return out;
}

function parseMultipart(buffer, contentType) {
  const bm = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType || '');
  if (!bm) return { fields: {}, file: null };
  const boundary = bm[1] || bm[2];
  const sep = Buffer.from(`--${boundary}`);
  let offset = 0;
  const out = { fields: {}, file: null };

  while (offset < buffer.length) {
    let i = buffer.indexOf(sep, offset);
    if (i === -1) break;
    i += sep.length;
    if (i + 1 < buffer.length && buffer[i] === 0x2d && buffer[i + 1] === 0x2d) break;
    if (i + 1 < buffer.length && buffer[i] === 0x0d && buffer[i + 1] === 0x0a) i += 2;
    const headerEnd = buffer.indexOf(Buffer.from('\r\n\r\n'), i);
    if (headerEnd === -1) break;
    const headerStr = buffer.slice(i, headerEnd).toString('utf8');
    const bodyStart = headerEnd + 4;
    const nextSep = buffer.indexOf(sep, bodyStart);
    if (nextSep === -1) break;
    let bodyEnd = nextSep;
    if (bodyEnd >= 2 && buffer[bodyEnd - 2] === 0x0d && buffer[bodyEnd - 1] === 0x0a) bodyEnd -= 2;
    const partBody = buffer.slice(bodyStart, bodyEnd);

    const nameMatch = /name="([^"]+)"/.exec(headerStr);
    const fileMatch = /filename="([^"]*)"/.exec(headerStr);
    const name = nameMatch ? nameMatch[1] : null;
    if (fileMatch && name === 'file') {
      const fn = fileMatch[1] || 'upload';
      out.file = { filename: fn, data: partBody };
    } else if (name) {
      out.fields[name] = partBody.toString('utf8').replace(/\r\n$/, '');
    }
    offset = nextSep;
  }
  return out;
}

function redirect(res, location, code = 302, setCookie = null) {
  const h = { Location: location };
  if (setCookie) h['Set-Cookie'] = setCookie;
  res.writeHead(code, h);
  res.end();
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function serveFile(res, filePath) {
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Non trouvé');
    }
    const ext = path.extname(filePath).toLowerCase();
    const ct = MIME[ext] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': ct, 'Content-Length': data.length });
    res.end(data);
  });
}

function safePublicPath(urlPath) {
  let rel = decodeURIComponent(urlPath.replace(/^\//, ''));
  if (!rel || rel.includes('..')) return null;
  return path.join(PUBLIC_DIR, rel);
}

const server = http.createServer((req, res) => {
  const host = req.headers.host || `127.0.0.1:${PORT}`;
  const u = new URL(req.url || '/', `http://${host}`);
  const pathname = u.pathname;
  const method = req.method || 'GET';

  if (method === 'GET' && pathname === '/') {
    return serveFile(res, path.join(PUBLIC_DIR, 'index.html'));
  }

  if (method === 'GET' && pathname === '/api/logout') {
    const sid = getSessionId(req);
    if (sid) sessions.delete(sid);
    return redirect(res, '/', 302, CLEAR_SESSION_COOKIE);
  }

  if (method === 'GET' && pathname === '/api/me') {
    const s = getSession(req);
    if (!s) return sendJson(res, 401, { ok: false });
    return sendJson(res, 200, { ok: true, username: s.username, userId: s.userId });
  }

  if (method === 'GET' && pathname === '/api/files') {
    const s = getSession(req);
    if (!s) return sendJson(res, 401, { error: 'auth' });
    const sql = `SELECT id, original_name, stored_name, uploaded_at FROM user_files WHERE user_id = ${s.userId} ORDER BY uploaded_at DESC`;
    db.query(sql, (err, rows) => {
      if (err) return sendJson(res, 500, { error: String(err.message) });
      sendJson(res, 200, rows || []);
    });
    return;
  }

  if (method === 'GET' && pathname === '/api/download') {
    const s = getSession(req);
    if (!s) return redirect(res, '/login.html');
    const name = u.searchParams.get('name') || '';
    const filePath = path.join(UPLOAD_DIR, name);
    if (!fs.existsSync(filePath)) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Fichier introuvable');
    }
    fs.readFile(filePath, (err, data) => {
      if (err) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end(String(err.message));
      }
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': `attachment; filename="${name.replace(/"/g, '')}"`,
        'Content-Length': data.length,
      });
      res.end(data);
    });
    return;
  }

  if (method === 'POST' && pathname === '/api/register') {
    readBodyBuffer(req, 256 * 1024)
      .then((buf) => {
        const body = buf.toString('utf8');
        const params = parseUrlEncoded(body);
        const username = params.username || '';
        const password = params.password || '';
        if (!username || !password) return redirect(res, '/register.html?err=missing');
        const sql = `INSERT INTO users (username, password) VALUES ('${username}', '${password}')`;
        db.query(sql, (err) => {
          if (err) {
            return redirect(res, `/register.html?err=${encodeURIComponent(err.message)}`);
          }
          redirect(res, '/login.html?msg=ok');
        });
      })
      .catch(() => redirect(res, '/register.html?err=too_large'));
    return;
  }

  if (method === 'POST' && pathname === '/api/login') {
    readBodyBuffer(req, 256 * 1024)
      .then((buf) => {
        const body = buf.toString('utf8');
        const params = parseUrlEncoded(body);
        const username = params.username || '';
        const password = params.password || '';
        const sql = `SELECT id, username FROM users WHERE username = '${username}' AND password = '${password}' LIMIT 1`;
        db.query(sql, (err, rows) => {
          if (err) {
            return redirect(
              res,
              `/login.html?err=${encodeURIComponent(err.sqlMessage || err.message)}`
            );
          }
          if (!rows || rows.length === 0) return redirect(res, '/login.html?err=bad');
          const sid = newSessionId();
          sessions.set(sid, { userId: rows[0].id, username: rows[0].username });
          redirect(res, '/files.html', 302, sessionCookieValue(sid));
        });
      })
      .catch(() => redirect(res, '/login.html?err=bad'));
    return;
  }

  if (method === 'POST' && pathname === '/api/upload') {
    const s = getSession(req);
    if (!s) return redirect(res, '/login.html');
    const ct = req.headers['content-type'] || '';
    const max = 50 * 1024 * 1024;
    readBodyBuffer(req, max)
      .then((buf) => {
        const parsed = parseMultipart(buf, ct);
        if (!parsed.file || !parsed.file.data || parsed.file.data.length === 0) {
          return redirect(res, '/files.html?err=no_file');
        }
        const original = parsed.file.filename;
        const safe = original.replace(/[^a-zA-Z0-9._-]/g, '_');
        const stored = `${Date.now()}_${safe}`;
        const dest = path.join(UPLOAD_DIR, stored);
        fs.writeFile(dest, parsed.file.data, (werr) => {
          if (werr) {
            return redirect(res, `/files.html?err=${encodeURIComponent(werr.message)}`);
          }
          const sql = `INSERT INTO user_files (user_id, original_name, stored_name) VALUES (${s.userId}, '${original}', '${stored}')`;
          db.query(sql, (err) => {
            if (err) {
              return redirect(res, `/files.html?err=${encodeURIComponent(err.message)}`);
            }
            redirect(res, '/files.html?msg=uploaded');
          });
        });
      })
      .catch(() => redirect(res, '/files.html?err=no_file'));
    return;
  }

  if (method === 'GET') {
    const fp = safePublicPath(pathname);
    if (fp && fs.existsSync(fp) && fs.statSync(fp).isFile()) {
      return serveFile(res, fp);
    }
  }

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Non trouvé');
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`http://127.0.0.1:${PORT}`);
});
