// Admin panel: auth (login, wrong password, rate limit, session cookie, logout, cross-origin refusal) and each action
// (launch gate, Pons link, GitHub, toggles, banner, live status, X kit), through a real HTTP server on a random port.
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const PW = "correct horse battery staple 42";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "superstes-admin-"));
const salt = crypto.randomBytes(16);
process.env.ADMIN_HASH = `scrypt:${salt.toString("hex")}:${crypto.scryptSync(PW, salt, 64).toString("hex")}`;
process.env.SESSION_SECRET = crypto.randomBytes(32).toString("hex");
process.env.CONFIG_PATH = path.join(tmp, "site.json");
process.env.KIT_POSTS = path.join(tmp, "posts.json");
fs.writeFileSync(process.env.KIT_POSTS, JSON.stringify({ profile: { url: "https://x.com/superstesai" }, posts: [{ id: "A1", section: "A teaser", text: "One was left standing." }] }));
const admin = await import("../server/admin.mjs");
admin.setStatusProvider(async () => ({ chain: { forkHead: 123 }, killtest: { attempts: 3, reverted: 3, succeeded: 0 }, errors: [] }));

const server = http.createServer(async (req, res) => {
  const p = new URL(req.url, "http://x").pathname;
  if (!(await admin.handleAdmin(req, res, p))) { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const HOST = `127.0.0.1:${server.address().port}`;
const BASE = `http://${HOST}`;
test.after(() => server.close());

async function call(p, { body, cookie, origin = BASE, ip, method } = {}) {
  const headers = { origin };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (cookie) headers.cookie = cookie;
  if (ip) headers["x-forwarded-for"] = ip;
  const r = await fetch(BASE + p, { method: method || (body !== undefined ? "POST" : "GET"), headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, cookie: (r.headers.get("set-cookie") || "").split(";")[0], setCookie: r.headers.get("set-cookie") || "", j: await r.json().catch(() => null) };
}
let COOKIE = "";
async function login() {
  const r = await call("/api/admin/login", { body: { password: PW }, ip: "10.0.0.1" });
  assert.equal(r.status, 200);
  COOKIE = r.cookie;
  return r;
}

test("panel page is served with noindex and a strict CSP", async () => {
  const r = await fetch(BASE + "/admin");
  assert.equal(r.status, 200);
  assert.match(r.headers.get("x-robots-tag"), /noindex/);
  assert.match(r.headers.get("content-security-policy"), /frame-ancestors 'none'/);
});

test("login: wrong password 401, right one sets an HttpOnly SameSite=Strict cookie", async () => {
  const bad = await call("/api/admin/login", { body: { password: "nope" }, ip: "10.0.0.2" });
  assert.equal(bad.status, 401);
  const ok = await login();
  assert.match(ok.setCookie, /HttpOnly/);
  assert.match(ok.setCookie, /SameSite=Strict/);
  assert.doesNotMatch(ok.setCookie, /Secure/); // plain http locally
  const s = await call("/api/admin/session", { cookie: COOKIE });
  assert.equal(s.j.ok, true);
});

test("login over https (proxy header) marks the cookie Secure", async () => {
  const r = await fetch(BASE + "/api/admin/login", { method: "POST", headers: { origin: BASE, "content-type": "application/json", "x-forwarded-proto": "https", "x-forwarded-for": "10.0.0.9" }, body: JSON.stringify({ password: PW }) });
  assert.match(r.headers.get("set-cookie"), /Secure/);
});

test("login is rate limited per IP (5 per 15 min)", async () => {
  for (let i = 0; i < 5; i++) assert.equal((await call("/api/admin/login", { body: { password: "x" + i }, ip: "10.0.0.3" })).status, 401);
  const r = await call("/api/admin/login", { body: { password: PW }, ip: "10.0.0.3" });
  assert.equal(r.status, 429);
});

test("CSRF: cross-origin POST refused, form-encoded body refused, no cookie = 401", async () => {
  await login();
  const x = await call("/api/admin/config", { body: { banner: "evil" }, cookie: COOKIE, origin: "https://evil.example" });
  assert.equal(x.status, 403);
  const form = await fetch(BASE + "/api/admin/config", { method: "POST", headers: { origin: BASE, cookie: COOKIE, "content-type": "application/x-www-form-urlencoded" }, body: "banner=evil" });
  assert.equal(form.status, 400);
  const none = await call("/api/admin/config", { body: { banner: "x" } });
  assert.equal(none.status, 401);
  assert.equal((await call("/api/admin/status")).status, 401);
  assert.equal((await call("/api/admin/kit")).status, 401);
});

test("launch gate: CA required before launched; Pons link and GitHub must be https; public config hides the token before launch", async () => {
  await login();
  const early = await call("/api/admin/config", { body: { flags: { launched: true } }, cookie: COOKIE });
  assert.equal(early.status, 400);
  assert.match(early.j.error, /CA first/);
  assert.equal((await call("/api/admin/config", { body: { buyUrl: "http://pons.example" }, cookie: COOKIE })).status, 400);
  assert.equal((await call("/api/admin/config", { body: { github: "javascript:alert(1)" }, cookie: COOKIE })).status, 400);
  const ca = "0x" + "ab".repeat(20);
  const save = await call("/api/admin/config", { body: { ca, buyUrl: "https://pons.example/t/1", github: "https://github.com/superstesai/superstes" }, cookie: COOKIE });
  assert.equal(save.status, 200);
  let pub = await call("/api/config");
  assert.deepEqual(Object.keys(pub.j).sort(), ["banner", "launched"]);
  assert.equal(pub.j.launched, false);
  assert.equal(admin.ops().github, "https://github.com/superstesai/superstes");
  await call("/api/admin/config", { body: { flags: { launched: true } }, cookie: COOKIE });
  pub = await call("/api/config");
  assert.equal(pub.j.launched, true);
  assert.equal(pub.j.ca, ca);
  assert.equal(pub.j.buyUrl, "https://pons.example/t/1");
  await call("/api/admin/config", { body: { flags: { launched: false } }, cookie: COOKIE });
  assert.equal(admin.tokenLive(), false);
});

test("toggles: pause chat LLM and faucet reach ops() at once; unknown flags refused", async () => {
  await login();
  assert.equal(admin.ops().llmPaused, false);
  await call("/api/admin/config", { body: { flags: { chatLlmPaused: true, faucetPaused: true } }, cookie: COOKIE });
  assert.equal(admin.ops().llmPaused, true);
  assert.equal(admin.ops().faucetPaused, true);
  assert.equal((await call("/api/admin/config", { body: { flags: { root: true } }, cookie: COOKIE })).status, 400);
  assert.equal((await call("/api/admin/config", { body: { flags: { faucetPaused: "yes" } }, cookie: COOKIE })).status, 400);
  await call("/api/admin/config", { body: { flags: { chatLlmPaused: false, faucetPaused: false } }, cookie: COOKIE });
  assert.equal(admin.ops().faucetPaused, false);
});

test("banner: plain text only, 200 chars max, public in /api/config, empty turns it off", async () => {
  await login();
  await call("/api/admin/config", { body: { banner: "  The demo chain\nrestarts <b>soon</b>  " }, cookie: COOKIE });
  assert.equal(admin.ops().banner, "The demo chain restarts b soon /b");
  assert.equal((await call("/api/config")).j.banner, "The demo chain restarts b soon /b");
  assert.equal((await call("/api/admin/config", { body: { banner: "x".repeat(201) }, cookie: COOKIE })).status, 400);
  await call("/api/admin/config", { body: { banner: "" }, cookie: COOKIE });
  assert.equal(admin.ops().banner, "");
});

test("live status and X kit: logged in only; kit posts get x.com intent links", async () => {
  await login();
  const s = await call("/api/admin/status", { cookie: COOKIE });
  assert.equal(s.status, 200);
  assert.equal(s.j.chain.forkHead, 123);
  assert.equal(s.j.killtest.reverted, 3);
  assert.equal(typeof s.j.ops.llmPaused, "boolean");
  const k = await call("/api/admin/kit", { cookie: COOKIE });
  assert.equal(k.j.posts.length, 1);
  assert.equal(k.j.posts[0].intent, "https://x.com/intent/post?text=" + encodeURIComponent("One was left standing."));
});

test("logout ends the session", async () => {
  await login();
  const out = await call("/api/admin/logout", { body: {}, cookie: COOKIE });
  assert.equal(out.status, 200);
  assert.equal((await call("/api/admin/status", { cookie: COOKIE })).status, 401);
});

test("the saved file survives a restart (normalise drops unknown keys)", () => {
  const raw = JSON.parse(fs.readFileSync(process.env.CONFIG_PATH, "utf8"));
  const n = admin._test.normalise({ ...raw, evil: 1, flags: { ...raw.flags, root: true } });
  assert.equal("evil" in n, false);
  assert.equal("root" in n.flags, false);
  assert.equal(n.github, "https://github.com/superstesai/superstes");
});
