// A small local stand-in for Supabase, for testing only: auth (password), REST (via PostgREST), and
// storage (files on disk, access decided by the real storage.objects RLS policies in Postgres).
const http = require("http"), fs = require("fs"), path = require("path"), crypto = require("crypto");
const { Pool } = require("pg"), Busboy = require("busboy"), jwt = require("jsonwebtoken");
const SECRET = "local-test-secret-local-test-secret-123456";
const pool = new Pool({ host: "/tmp/pgt", port: 5499, user: "postgres", database: "wqe" });
const FILES = "/tmp/e2e/files"; fs.mkdirSync(FILES, { recursive: true });
const USERS = {}; // email -> { id, password, meta }
const log = (...a) => { if (process.env.QUIET !== "1") console.log(...a); };

function cors(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
  res.setHeader("Access-Control-Expose-Headers", "*");
}
const send = (res, code, obj) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(obj == null ? "" : JSON.stringify(obj)); };
const body = req => new Promise(r => { const c = []; req.on("data", d => c.push(d)); req.on("end", () => r(Buffer.concat(c))); });
function session(u) {
  const now = Math.floor(Date.now() / 1000);
  const token = jwt.sign({ sub: u.id, role: "authenticated", email: u.email, aud: "authenticated", exp: now + 3600 }, SECRET);
  const user = { id: u.id, email: u.email, aud: "authenticated", role: "authenticated", user_metadata: u.meta || {}, app_metadata: {}, created_at: new Date().toISOString() };
  return { access_token: token, token_type: "bearer", expires_in: 3600, expires_at: now + 3600, refresh_token: "r-" + u.id, user };
}
function whoami(req) {
  const h = req.headers.authorization || ""; const t = h.replace(/^Bearer /, "");
  try { return jwt.verify(t, SECRET).sub; } catch (e) { return null; }
}
async function asUser(uid, fn) {
  const c = await pool.connect();
  try {
    await c.query("begin");
    await c.query(uid ? "set local role authenticated" : "set local role anon");
    if (uid) await c.query("select set_config('request.jwt.claim.sub', $1, true)", [uid]);
    const r = await fn(c);
    await c.query("commit");
    return r;
  } catch (e) { await c.query("rollback").catch(() => {}); throw e; } finally { c.release(); }
}
const fileOf = (b, n) => path.join(FILES, b, n);
const signTok = (b, n) => crypto.createHmac("sha256", SECRET).update(b + "/" + n).digest("hex").slice(0, 32);

function proxyRest(req, res, raw) {
  const uid = whoami(req);
  const headers = Object.assign({}, req.headers);
  delete headers.host; delete headers.apikey;
  if (!uid) delete headers.authorization;
  const r2 = http.request({ host: "127.0.0.1", port: 3001, path: req.url.replace(/^\/rest\/v1/, ""), method: req.method, headers }, pr => {
    const h = Object.assign({}, pr.headers); delete h["access-control-allow-origin"];
    res.writeHead(pr.statusCode, h); pr.pipe(res);
  });
  r2.on("error", e => send(res, 502, { message: String(e) }));
  r2.end(raw);
}

http.createServer(async (req, res) => {
  cors(res);
  if (req.method === "OPTIONS") { res.writeHead(204); return res.end(); }
  const url = new URL(req.url, "http://x");
  const p = url.pathname;
  try {
    if (p.startsWith("/rest/v1")) { const raw = await body(req); return proxyRest(req, res, raw); }

    if (p === "/auth/v1/signup") {
      const b = JSON.parse((await body(req)).toString() || "{}");
      if (USERS[b.email]) return send(res, 422, { code: 422, error_code: "user_already_exists", msg: "User already registered" });
      const u = { id: crypto.randomUUID(), email: b.email, password: b.password, meta: (b.data || {}) };
      await pool.query("insert into auth.users(id) values ($1)", [u.id]);
      USERS[b.email] = u; log("signup", b.email, u.id);
      return send(res, 200, session(u));
    }
    if (p === "/auth/v1/token") {
      const b = JSON.parse((await body(req)).toString() || "{}");
      if (url.searchParams.get("grant_type") === "password") {
        const u = USERS[b.email];
        if (!u || u.password !== b.password) return send(res, 400, { error: "invalid_grant", error_description: "Invalid login credentials", msg: "Invalid login credentials" });
        return send(res, 200, session(u));
      }
      const id = String(b.refresh_token || "").replace(/^r-/, "");
      const u = Object.values(USERS).find(x => x.id === id);
      return u ? send(res, 200, session(u)) : send(res, 400, { error: "invalid_grant" });
    }
    if (p === "/auth/v1/user") {
      const id = whoami(req); const u = Object.values(USERS).find(x => x.id === id);
      if (!u) return send(res, 401, { msg: "no" });
      if (req.method === "PUT") { const b = JSON.parse((await body(req)).toString() || "{}"); if (b.password) u.password = b.password; if (b.data) Object.assign(u.meta, b.data); }
      return send(res, 200, session(u).user);
    }
    if (p === "/auth/v1/logout") return send(res, 204, null);
    if (p === "/__users") { // test helper: create a user directly
      const b = JSON.parse((await body(req)).toString() || "{}");
      const u = { id: crypto.randomUUID(), email: b.email, password: b.password, meta: {} };
      await pool.query("insert into auth.users(id) values ($1)", [u.id]); USERS[b.email] = u;
      return send(res, 200, session(u));
    }

    // ---- storage ----
    let m;
    const uid = whoami(req);
    if ((m = p.match(/^\/storage\/v1\/object\/list\/([^/]+)$/))) {
      const b = JSON.parse((await body(req)).toString() || "{}"), bucket = m[1], prefix = (b.prefix || "").replace(/\/$/, "");
      const rows = await asUser(uid, c => c.query("select name from storage.objects where bucket_id=$1 and name like $2 order by name", [bucket, prefix ? prefix + "/%" : "%"]));
      const names = rows.rows.map(r => r.name.slice(prefix ? prefix.length + 1 : 0)).filter(n => !n.includes("/"));
      log("list", bucket, prefix, "as", uid && uid.slice(0, 6), "->", names.length);
      return send(res, 200, names.map(n => ({ name: n, id: n, metadata: {} })));
    }
    if ((m = p.match(/^\/storage\/v1\/object\/sign\/([^/]+)$/)) && req.method === "POST") {
      const b = JSON.parse((await body(req)).toString() || "{}"), bucket = m[1];
      const out = [];
      for (const n of b.paths || []) {
        const r = await asUser(uid, c => c.query("select 1 from storage.objects where bucket_id=$1 and name=$2", [bucket, n]));
        out.push(r.rowCount ? { path: n, signedURL: `/object/sign/${bucket}/${n}?token=${signTok(bucket, n)}`, error: null } : { path: n, signedURL: null, error: "Either the object does not exist or you do not have access to it" });
      }
      log("sign", bucket, "as", uid && uid.slice(0, 6), out.map(o => !!o.signedURL));
      return send(res, 200, out);
    }
    if ((m = p.match(/^\/storage\/v1\/object\/sign\/([^/]+)\/(.+)$/)) && req.method === "GET") {
      const [bucket, n] = [m[1], decodeURIComponent(m[2])];
      if (url.searchParams.get("token") !== signTok(bucket, n) || !fs.existsSync(fileOf(bucket, n))) return send(res, 400, { message: "bad token" });
      res.writeHead(200, { "Content-Type": "image/jpeg" }); return fs.createReadStream(fileOf(bucket, n)).pipe(res);
    }
    if ((m = p.match(/^\/storage\/v1\/object\/([^/]+)$/)) && req.method === "DELETE") {
      const b = JSON.parse((await body(req)).toString() || "{}"), bucket = m[1];
      const r = await asUser(uid, c => c.query("delete from storage.objects where bucket_id=$1 and name = any($2) returning name", [bucket, b.prefixes || []]));
      r.rows.forEach(x => { try { fs.unlinkSync(fileOf(bucket, x.name)); } catch (e) {} });
      log("remove", bucket, "as", uid && uid.slice(0, 6), r.rows.map(x => x.name));
      return send(res, 200, r.rows.map(x => ({ name: x.name })));
    }
    if ((m = p.match(/^\/storage\/v1\/object\/(?:authenticated\/)?([^/]+)\/(.+)$/))) {
      const [bucket, n] = [m[1], decodeURIComponent(m[2])];
      if (req.method === "GET") {
        const r = await asUser(uid, c => c.query("select 1 from storage.objects where bucket_id=$1 and name=$2", [bucket, n]));
        if (!r.rowCount || !fs.existsSync(fileOf(bucket, n))) return send(res, 400, { statusCode: "404", error: "not_found", message: "Object not found" });
        res.writeHead(200, { "Content-Type": "image/jpeg" }); return fs.createReadStream(fileOf(bucket, n)).pipe(res);
      }
      if (req.method === "POST" || req.method === "PUT") {
        let data = null;
        if (/multipart/.test(req.headers["content-type"] || "")) {
          data = await new Promise((resolve, reject) => {
            const bb = Busboy({ headers: req.headers }); let buf = null;
            bb.on("file", (_n, s) => { const c = []; s.on("data", d => c.push(d)); s.on("end", () => { buf = Buffer.concat(c); }); });
            bb.on("close", () => resolve(buf)); bb.on("error", reject); req.pipe(bb);
          });
        } else data = await body(req);
        const bucketRow = (await pool.query("select file_size_limit from storage.buckets where id=$1", [bucket])).rows[0];
        if (bucketRow && bucketRow.file_size_limit && data.length > bucketRow.file_size_limit) return send(res, 413, { statusCode: "413", error: "Payload too large", message: "The object exceeded the maximum allowed size" });
        await asUser(uid, async c => {
          const ex = await c.query("select 1 from storage.objects where bucket_id=$1 and name=$2", [bucket, n]);
          if (ex.rowCount) await c.query("update storage.objects set owner=$3 where bucket_id=$1 and name=$2", [bucket, n, uid]);
          else await c.query("insert into storage.objects(bucket_id,name,owner) values ($1,$2,$3)", [bucket, n, uid]);
        });
        fs.mkdirSync(path.dirname(fileOf(bucket, n)), { recursive: true });
        fs.writeFileSync(fileOf(bucket, n), data);
        log("upload", bucket, n, data.length, "as", uid && uid.slice(0, 6));
        return send(res, 200, { Id: n, Key: bucket + "/" + n });
      }
    }
    log("UNHANDLED", req.method, req.url);
    send(res, 404, { message: "not handled in test gateway" });
  } catch (e) {
    log("ERR", req.method, req.url, e.message);
    send(res, 400, { statusCode: "403", error: "Unauthorized", message: e.message });
  }
}).listen(54321, () => log("gateway on 54321"));
