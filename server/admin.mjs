// Admin panel (OBSIGN pattern). Log in once, then every save uses the session cookie.
//   GET  /api/config            public: launched, CA, Pons link (after launch only), maintenance banner text.
//   GET  /api/admin/status      live status (fork/chain block, relayer gas, agents, kill test, LLM use, error tail)
//   GET  /api/admin/kit         the X kit posts with x.com intent links (kit/posts.json)
// Saved fields: launch gate (launched, CA, Pons link, GitHub), toggles (pause the chat LLM, pause the fork faucet),
// maintenance banner text. POSTs: session cookie (HttpOnly, SameSite=Strict, Secure behind https), same-origin
// check, JSON bodies only (a cross-site form cannot send one without a CORS preflight, which is never granted).
//   GET  /admin                 admin page (login screen first). Not linked anywhere, noindex.
//   POST /api/admin/login       {password} -> signed HttpOnly session cookie (12 h). Rate limited.
//   GET  /api/admin/session     is this browser logged in?
//   POST /api/admin/config      save fields (session cookie only, no password per edit)
//   POST /api/admin/logout      ends the session
// Secrets come from the environment (systemd EnvironmentFile=/etc/<site>/site.env, or .env locally):
//   ADMIN_HASH=scrypt:<salt hex>:<hash hex>   SESSION_SECRET=<64 hex>   CONFIG_PATH=/var/lib/<site>/site.json
// Make both with `node scripts/admin-hash.mjs <password>`. Without them the panel stays locked.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(HERE, "..", "admin");
const CONFIG_PATH = process.env.CONFIG_PATH || path.join(HERE, "..", "data", "site.json");
const SESSION_HOURS = 12;
const SESSION_MS = SESSION_HOURS * 3600_000;
const COOKIE = "site_admin";
const MAX_SESSIONS = 20;
const LOGIN_WINDOW_MS = 15 * 60_000;
const LOGIN_MAX_PER_IP = 5;
const LOGIN_MAX_GLOBAL = 40;
const MAX_BODY = 8_000;
const CONFIG_TTL_MS = 2000;

const DEFAULTS = Object.freeze({
  ca: "",
  buyUrl: "", // the Pons / LOCKEY page of the token
  github: "",
  banner: "", // maintenance line shown on top of every page (plain text)
  flags: Object.freeze({ launched: false, chatLlmPaused: false, faucetPaused: false }),
});
const FLAG_NAMES = Object.keys(DEFAULTS.flags);
const URL_FIELDS = ["buyUrl", "github"];
const BANNER_MAX = 200;
const isCa = (v) => /^0x[0-9a-fA-F]{40}$/.test(v);
/** Stand-ins baked into web-launched/ by scripts/build-web.mjs; serve.mjs swaps in the saved CA and buy URL. */
export const LAUNCH_PLACEHOLDER = Object.freeze({ ca: "0xca11ca11ca11ca11ca11ca11ca11ca11ca11ca11", buy: "https://launch.invalid/buy-url" });

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8" };
const ADMIN_CSP = "default-src 'self'; script-src 'self' ; style-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
const PUBLIC_FILES = { "/admin": "admin.html", "/admin/admin.js": "admin.js", "/admin/admin.css": "admin.css" };

// ---------------------------------------------------------------- config store
let cached = { t: 0, v: null };
/** The saved settings, re-read from disk at most every 2 s. */
export function siteConfig() {
  if (!cached.v || Date.now() - cached.t > CONFIG_TTL_MS) cached = { t: Date.now(), v: readConfig() };
  return cached.v;
}
/** Token UI (ticker, CA, buy button) is on only when launched is set and the CA is valid. */
export const tokenLive = (cfg = siteConfig()) => cfg.flags.launched && isCa(cfg.ca);

function readConfig() {
  try {
    return normalise(JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8")));
  } catch {
    return { ...DEFAULTS, flags: { ...DEFAULTS.flags }, updatedAt: null };
  }
}
function normalise(raw) {
  const flags = { ...DEFAULTS.flags };
  for (const f of FLAG_NAMES) if (typeof raw?.flags?.[f] === "boolean") flags[f] = raw.flags[f];
  const out = { ...DEFAULTS, flags, updatedAt: typeof raw?.updatedAt === "string" ? raw.updatedAt : null };
  for (const k of ["ca", "banner", ...URL_FIELDS]) if (typeof raw?.[k] === "string") out[k] = raw[k];
  return out;
}
/** Operator switches the rest of the server reads (chat, compiler, faucet, page header). */
export function ops(cfg = siteConfig()) {
  return { llmPaused: !!cfg.flags.chatLlmPaused, faucetPaused: !!cfg.flags.faucetPaused, banner: cfg.banner || "", github: cfg.github || "" };
}
const cleanBanner = (v) => {
  const s = String(v ?? "").replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim();
  if (s.length > BANNER_MAX) throw new Error(`banner: ${BANNER_MAX} characters max`);
  return s;
};
function writeConfig(cfg) {
  fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
  const tmp = `${CONFIG_PATH}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), { mode: 0o640 });
  fs.renameSync(tmp, CONFIG_PATH);
  cached = { t: Date.now(), v: cfg };
}

function cleanUrl(v, field) {
  const s = String(v ?? "").trim();
  if (!s) return "";
  if (s.length > 300) throw new Error(`${field}: too long`);
  let u;
  try { u = new URL(s); } catch { throw new Error(`${field}: not a valid URL`); }
  if (u.protocol !== "https:") throw new Error(`${field}: must start with https://`);
  if (u.username || u.password) throw new Error(`${field}: no credentials in URLs`);
  return u.toString();
}
// returns a new config with the submitted fields applied; throws with a readable message on bad input
function applyChanges(current, body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("send a JSON object");
  const next = { ...current, flags: { ...current.flags } };
  if ("ca" in body) {
    const ca = String(body.ca ?? "").trim();
    if (ca && !isCa(ca)) throw new Error("CA: must be 0x followed by 40 hex characters (or empty)");
    next.ca = ca;
  }
  for (const f of URL_FIELDS) if (f in body) next[f] = cleanUrl(body[f], f);
  if ("banner" in body) next.banner = cleanBanner(body.banner);
  if ("flags" in body) {
    if (!body.flags || typeof body.flags !== "object") throw new Error("flags: send an object");
    for (const [k, v] of Object.entries(body.flags)) {
      if (!FLAG_NAMES.includes(k)) throw new Error(`flags: unknown flag ${k}`);
      if (typeof v !== "boolean") throw new Error(`flags.${k}: must be true or false`);
      next.flags[k] = v;
    }
  }
  if (next.flags.launched && !isCa(next.ca)) throw new Error("launched: fill in the CA first");
  next.updatedAt = new Date().toISOString();
  return next;
}

// ---------------------------------------------------------------- auth
const SECRET = process.env.SESSION_SECRET || "";
const ADMIN_HASH = process.env.ADMIN_HASH || "";
const adminReady = () => /^[0-9a-f]{64,}$/i.test(SECRET) && /^scrypt:[0-9a-f]{32}:[0-9a-f]{128}$/i.test(ADMIN_HASH);
const sessions = new Map(); // id -> expiry ms (in memory: a restart logs everyone out)

function verifyPassword(pw) {
  if (!adminReady() || typeof pw !== "string" || !pw || pw.length > 200) return false;
  const [, saltHex, hashHex] = ADMIN_HASH.split(":");
  const want = Buffer.from(hashHex, "hex");
  const got = crypto.scryptSync(pw, Buffer.from(saltHex, "hex"), want.length);
  return crypto.timingSafeEqual(got, want);
}
const sign = (s) => crypto.createHmac("sha256", Buffer.from(SECRET, "hex")).update(s).digest("hex");

function newSession() {
  const now = Date.now();
  for (const [id, exp] of sessions) if (exp <= now) sessions.delete(id);
  while (sessions.size >= MAX_SESSIONS) sessions.delete(sessions.keys().next().value);
  const id = crypto.randomBytes(24).toString("hex");
  const exp = now + SESSION_MS;
  sessions.set(id, exp);
  return `${id}.${exp}.${sign(`${id}.${exp}`)}`;
}
function readCookie(req) {
  for (const part of String(req.headers.cookie || "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === COOKIE) return v.join("=");
  }
  return "";
}
function session(req) {
  const [id, expStr, mac] = readCookie(req).split(".");
  if (!id || !expStr || !mac || !adminReady()) return null;
  const want = sign(`${id}.${expStr}`);
  if (mac.length !== want.length || !crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(want))) return null;
  const exp = Number(expStr);
  if (!(exp > Date.now()) || sessions.get(id) !== exp) return null;
  return { id, exp };
}
// Secure only over https (nginx sets X-Forwarded-Proto), so the panel also works on http://127.0.0.1 locally
const cookieHeader = (req, value, maxAge) =>
  `${COOKIE}=${value}; Path=/; HttpOnly;${req.headers["x-forwarded-proto"] === "https" ? " Secure;" : ""} SameSite=Strict; Max-Age=${maxAge}`;

// login rate limit: per client IP and overall, fixed 15 minute window
const attempts = new Map();
let globalWindow = { start: 0, count: 0 };
// nginx sets X-Forwarded-For to $remote_addr; the last entry is the one the proxy added
const clientIp = (req) => String(req.headers["x-forwarded-for"] || "").split(",").pop().trim() || req.socket.remoteAddress || "?";
function rateLimited(ip) {
  const now = Date.now();
  if (now - globalWindow.start > LOGIN_WINDOW_MS) globalWindow = { start: now, count: 0 };
  const a = attempts.get(ip);
  if (a && now - a.start > LOGIN_WINDOW_MS) attempts.delete(ip);
  const cur = attempts.get(ip);
  if (cur && cur.count >= LOGIN_MAX_PER_IP) return Math.ceil((cur.start + LOGIN_WINDOW_MS - now) / 1000);
  if (globalWindow.count >= LOGIN_MAX_GLOBAL) return Math.ceil((globalWindow.start + LOGIN_WINDOW_MS - now) / 1000);
  return 0;
}
function noteFailure(ip) {
  const now = Date.now();
  const cur = attempts.get(ip);
  attempts.set(ip, cur ? { start: cur.start, count: cur.count + 1 } : { start: now, count: 1 });
  globalWindow = { ...globalWindow, count: globalWindow.count + 1 };
  if (attempts.size > 5000) attempts.clear();
}

// ---------------------------------------------------------------- http helpers
function reply(res, status, body, headers = {}) {
  res.writeHead(status, { "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", ...headers });
  res.end(body);
  return true;
}
const json = (res, status, v, headers = {}) =>
  reply(res, status, JSON.stringify(v), { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers });

async function readJson(req) {
  if (!/^application\/json/.test(req.headers["content-type"] || "")) throw new Error("send application/json");
  let body = "";
  for await (const d of req) { body += d; if (body.length > MAX_BODY) throw new Error("request too large"); }
  try { return JSON.parse(body || "{}"); } catch { throw new Error("bad JSON"); }
}
// cookies are SameSite=Strict; this also refuses any POST whose Origin is another site
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return req.headers["sec-fetch-site"] ? req.headers["sec-fetch-site"] === "same-origin" : true;
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}

function servePublic(req, res, rel) {
  const file = path.join(PUBLIC, rel);
  let data;
  try { data = fs.readFileSync(file); } catch { return reply(res, 404, "not found"); }
  return reply(res, 200, req.method === "HEAD" ? undefined : data, {
    "content-type": TYPES[path.extname(file)] || "application/octet-stream",
    "cache-control": "no-store",
    "content-length": data.length,
    "x-robots-tag": "noindex, nofollow",
    "content-security-policy": ADMIN_CSP,
    "x-frame-options": "DENY",
  });
}

// live status for the panel: serve.mjs plugs in a function that reads the fork, relayer, agents, kill test, LLM use
let statusProvider = async () => ({ note: "no status provider on this server" });
export const setStatusProvider = (fn) => { statusProvider = fn; };
// the X kit (kit/posts.json, made with the kit): each post with an x.com intent link, for the owner only
const KIT_PATH = process.env.KIT_POSTS || path.join(HERE, "..", "kit", "posts.json");
function kitPosts() {
  let raw;
  try { raw = JSON.parse(fs.readFileSync(KIT_PATH, "utf8")); } catch { return { posts: [], note: "kit/posts.json not found on this server" }; }
  const posts = (Array.isArray(raw.posts) ? raw.posts : []).slice(0, 200).map((p) => ({
    id: String(p.id || ""), section: String(p.section || ""), text: String(p.text || ""), card: String(p.card || ""),
    intent: "https://x.com/intent/post?text=" + encodeURIComponent(String(p.text || "")),
  }));
  return { posts, profile: raw.profile || null };
}

/** Handles the routes above. Returns true when the request was answered. */
export async function handleAdmin(req, res, pathname) {
  const m = req.method;
  if ((m === "GET" || m === "HEAD") && PUBLIC_FILES[pathname]) return servePublic(req, res, PUBLIC_FILES[pathname]);
  if (pathname === "/api/config" && (m === "GET" || m === "HEAD")) {
    const cfg = siteConfig();
    // before launch the public answer carries nothing token-related; the logged-in admin also gets the saved draft
    const out = tokenLive(cfg) ? { launched: true, ca: cfg.ca, buyUrl: cfg.buyUrl, updatedAt: cfg.updatedAt } : { launched: false };
    out.banner = cfg.banner || "";
    if (session(req)) out.admin = cfg;
    return json(res, 200, out);
  }
  if (!pathname.startsWith("/api/admin/")) return false;

  const noindex = { "x-robots-tag": "noindex, nofollow" };
  if (pathname === "/api/admin/session" && m === "GET") {
    const s = session(req);
    return json(res, 200, { ok: !!s, ready: adminReady(), expiresAt: s ? new Date(s.exp).toISOString() : null }, noindex);
  }
  if ((pathname === "/api/admin/status" || pathname === "/api/admin/kit") && m === "GET") {
    if (!session(req)) return json(res, 401, { ok: false, error: "log in first" }, noindex);
    if (pathname === "/api/admin/kit") return json(res, 200, { ok: true, ...kitPosts() }, noindex);
    let status;
    try { status = await statusProvider(); } catch (e) { status = { error: String(e.message || e).slice(0, 200) }; }
    return json(res, 200, { ok: true, at: new Date().toISOString(), ops: ops(), ...status }, noindex);
  }
  if (m !== "POST") return json(res, 405, { ok: false, error: "method not allowed" }, noindex);
  if (!sameOrigin(req)) return json(res, 403, { ok: false, error: "cross-origin request refused" }, noindex);

  try {
    if (pathname === "/api/admin/login") {
      if (!adminReady()) return json(res, 503, { ok: false, error: "admin is not configured on this server" }, noindex);
      const ip = clientIp(req);
      const wait = rateLimited(ip);
      if (wait) return json(res, 429, { ok: false, error: `too many attempts, try again in ${Math.ceil(wait / 60)} min` }, { ...noindex, "retry-after": String(wait) });
      const { password } = await readJson(req);
      if (!verifyPassword(password)) {
        noteFailure(ip);
        console.warn(new Date().toISOString(), "admin login failed from", ip);
        return json(res, 401, { ok: false, error: "wrong password" }, noindex);
      }
      attempts.delete(ip);
      console.log(new Date().toISOString(), "admin login from", ip);
      return json(res, 200, { ok: true, expiresAt: new Date(Date.now() + SESSION_MS).toISOString() }, { ...noindex, "set-cookie": cookieHeader(req, newSession(), SESSION_HOURS * 3600) });
    }
    if (pathname === "/api/admin/logout") {
      const s = session(req);
      if (s) sessions.delete(s.id);
      return json(res, 200, { ok: true }, { ...noindex, "set-cookie": cookieHeader(req, "", 0) });
    }
    if (pathname === "/api/admin/config") {
      if (!session(req)) return json(res, 401, { ok: false, error: "session expired, log in again" }, noindex);
      const next = applyChanges(siteConfig(), await readJson(req));
      writeConfig(next);
      console.log(new Date().toISOString(), "site config saved by admin", tokenLive(next) ? "(token UI on)" : "(pre-launch)");
      return json(res, 200, { ok: true, config: next }, noindex);
    }
  } catch (e) {
    return json(res, 400, { ok: false, error: String(e.message || e).slice(0, 200) }, noindex);
  }
  return json(res, 404, { ok: false, error: "not found" }, noindex);
}

export const _test = { applyChanges, cleanUrl, cleanBanner, normalise, DEFAULTS };
