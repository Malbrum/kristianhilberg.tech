// Lesevisning av SD-anlegget (EcoStruxure Building Operation) for 360.005.
// Kun lesing: koden sender bare GetWebServiceInformation, GetContainerItems og GetValues.
// Innlogging til SD-anlegget ligger i miljøvariabler på serveren og sendes aldri til nettleseren.
//
// Miljøvariabler (settes i Vercel):
//   EBO_USER          brukernavn til Bracloud
//   EBO_PASS          passord til Bracloud
//   SD_VIEW_PASSWORD  passordet de som skal se siden skriver inn
//   EBO_URL           (valgfri) standard https://bracloud1.bravida.no

const crypto = require('crypto');

const BASE = (process.env.EBO_URL || 'https://bracloud1.bravida.no').replace(/\/+$/, '');
const PATH = '/EcoStruxure/DataExchange';
const NS = 'http://www.schneider-electric.com/common/dataexchange/2011/05';
const HINT = /r[øo]a|360\.?0?05/i;          // mapper vi går inn i
const PASS_THROUGH = /^(servers|no|kunder|avd\.? ?oslo|es\d*)$/i; // mapper på veien dit
const SKIP = /^(system|bacnet interface)$/i; // store systemmapper uten måleverdier
const MAX_CALLS = 160, MAX_DEPTH = 9, BATCH = 60, MAX_MS = 40000;
const AUTH_PAUSE_MS = 15 * 60 * 1000;

const state = globalThis.__sd || (globalThis.__sd = {
  digest: null, enc: null, points: null, pointsAt: 0, last: null, lastAt: 0,
  authFailedAt: 0, logins: new Map(),
});

const md5 = (b) => crypto.createHash('md5').update(b).digest('hex');
const esc = (s) => String(s).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));
const unesc = (s) => String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&amp;/g, '&');

function configured() {
  const need = ['EBO_USER', 'EBO_PASS', 'SD_VIEW_PASSWORD', 'SD_USERS'];
  if (!process.env.SD_LOCAL_STORE) need.push('BLOB_READ_WRITE_TOKEN');
  return need.filter((k) => !process.env[k]);
}

// ---------- brukere som får se siden ----------
// SD_USERS: e-postadresser med tilgang, adskilt med komma.
// Første gang setter brukeren sitt eget passord. Da kreves oppstartskoden (SD_VIEW_PASSWORD),
// slik at ingen andre kan ta kontoen bare ved å kjenne e-postadressen.
const USERS_BLOB = 'sd/users.json';
const allowed = () => String(process.env.SD_USERS || '').toLowerCase().split(/[\s,;]+/).filter(Boolean);
const normEmail = (e) => String(e || '').trim().toLowerCase();
async function loadUsers() {
  if (process.env.SD_LOCAL_STORE) { try { return JSON.parse(require('fs').readFileSync(process.env.SD_LOCAL_STORE, 'utf8')); } catch { return {}; } }
  const { get } = require('@vercel/blob');
  const r = await get(USERS_BLOB, { access: 'private' });
  if (!r || r.statusCode !== 200) return {};
  try { return JSON.parse(await new Response(r.stream).text()); } catch { return {}; }
}
async function saveUsers(u) {
  const body = JSON.stringify(u);
  if (process.env.SD_LOCAL_STORE) return require('fs').writeFileSync(process.env.SD_LOCAL_STORE, body);
  const { put } = require('@vercel/blob');
  await put(USERS_BLOB, body, { access: 'private', allowOverwrite: true, addRandomSuffix: false, contentType: 'application/json' });
}
const scrypt = (pw, salt) => new Promise((ok, no) => crypto.scrypt(String(pw), salt, 64, (e, k) => (e ? no(e) : ok(k))));
function key() {
  return crypto.createHash('sha256').update('sd|' + process.env.SD_VIEW_PASSWORD + '|' + process.env.EBO_PASS).digest();
}
function sign(email, exp) {
  const body = Buffer.from(email).toString('base64url') + '.' + exp;
  return body + '.' + crypto.createHmac('sha256', key()).update(body).digest('hex');
}
function authed(req) {
  const m = /(?:^|;\s*)sd=([^;]+)/.exec(req.headers.cookie || '');
  if (!m) return null;
  const [e, exp, mac] = m[1].split('.');
  if (!e || !exp || !mac || +exp < Date.now()) return null;
  const email = Buffer.from(e, 'base64url').toString();
  const good = sign(email, exp).split('.')[2];
  if (mac.length !== good.length || !crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(good))) return null;
  return allowed().includes(email) ? email : null;
}
function sameCode(given) {
  const a = crypto.createHash('sha256').update(String(given || '')).digest();
  const b = crypto.createHash('sha256').update(process.env.SD_VIEW_PASSWORD).digest();
  return crypto.timingSafeEqual(a, b);
}
function cookie(res, email) {
  const exp = Date.now() + 30 * 24 * 3600 * 1000;
  res.setHeader('Set-Cookie', `sd=${sign(email, exp)}; Path=/; Max-Age=${30 * 24 * 3600}; HttpOnly; Secure; SameSite=Strict`);
}

// ---------- EWS med digest ----------
function parseChallenge(h) {
  const o = {};
  String(h || '').replace(/(\w+)=(?:"([^"]*)"|([^,\s]+))/g, (_, k, a, b) => { o[k.toLowerCase()] = a !== undefined ? a : b; });
  return /^digest/i.test(String(h || '')) && o.nonce ? o : null;
}
function authHeader(enc) {
  const d = state.digest;
  const user = Buffer.from(process.env.EBO_USER, enc);
  const ha1 = md5(Buffer.concat([user, Buffer.from(':' + d.realm + ':', 'latin1'), Buffer.from(process.env.EBO_PASS, enc)]));
  const ha2 = md5('POST:' + PATH);
  d.nc = (d.nc || 0) + 1;
  const nc = d.nc.toString(16).padStart(8, '0');
  const cnonce = crypto.randomBytes(8).toString('hex');
  const qop = d.qop ? 'auth' : null;
  const response = qop ? md5(`${ha1}:${d.nonce}:${nc}:${cnonce}:${qop}:${ha2}`) : md5(`${ha1}:${d.nonce}:${ha2}`);
  let h = `Digest username="${user.toString('latin1').replace(/(["\\])/g, '\\$1')}", realm="${d.realm}", nonce="${d.nonce}", uri="${PATH}", response="${response}"`;
  if (qop) h += `, qop=${qop}, nc=${nc}, cnonce="${cnonce}"`;
  if (d.opaque) h += `, opaque="${d.opaque}"`;
  if (d.algorithm) h += `, algorithm=${d.algorithm}`;
  return h;
}
async function post(op, inner, headers) {
  const body = `<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope" xmlns:ns="${NS}"><soap:Body>${inner}</soap:Body></soap:Envelope>`;
  const r = await fetch(BASE + PATH, {
    method: 'POST',
    headers: { 'Content-Type': `application/soap+xml; charset=utf-8; action="${NS}/DataExchangeInterface/${op}"`, ...headers },
    body, signal: AbortSignal.timeout(20000),
  });
  return { status: r.status, www: r.headers.get('www-authenticate'), text: await r.text() };
}
class AuthError extends Error {}
async function ews(op, inner, { manual = false } = {}) {
  if (!manual && state.authFailedAt && Date.now() - state.authFailedAt < AUTH_PAUSE_MS) {
    throw new AuthError('Innloggingen til SD-anlegget ble avvist. Nye forsøk er satt på vent i 15 minutter for ikke å låse brukeren.');
  }
  const ascii = /^[\x00-\x7f]*$/.test(process.env.EBO_USER + process.env.EBO_PASS);
  const encs = state.enc ? [state.enc] : ascii ? ['utf8'] : ['utf8', 'latin1'];
  let r;
  for (const enc of encs) {
    if (!state.digest) {
      r = await post(op, inner, {});
      if (r.status !== 401) return done(r, op);
      state.digest = parseChallenge(r.www);
      if (!state.digest) throw new Error('Serveren ba om en innloggingsmetode jeg ikke støtter: ' + (r.www || 'ukjent'));
    }
    for (let i = 0; i < 2; i++) {
      r = await post(op, inner, { Authorization: authHeader(enc) });
      if (r.status !== 401) { state.enc = enc; state.authFailedAt = 0; return done(r, op); }
      const c = parseChallenge(r.www);
      if (c && /true/i.test(c.stale || '')) { state.digest = c; continue; } // utløpt nonce, ikke feil passord
      state.digest = c;
      break;
    }
    if (!state.digest) break;
  }
  state.authFailedAt = Date.now();
  state.enc = null; state.digest = null;
  throw new AuthError('Innloggingen til SD-anlegget ble avvist (feil brukernavn/passord, eller brukeren har ikke EWS-tilgang).');
}
function done(r, op) {
  if (r.status >= 400 || /<(?:\w+:)?Fault\b/.test(r.text)) {
    const reason = (/<(?:\w+:)?(?:Text|faultstring)\b[^>]*>([\s\S]*?)</.exec(r.text) || [])[1];
    const e = new Error(`${op}: HTTP ${r.status}${reason ? ' – ' + unesc(reason) : ''}`);
    e.raw = r.text.slice(0, 1500);
    throw e;
  }
  return r.text;
}

// ---------- tolking av svar ----------
const child = (xml, name) => {
  const m = new RegExp(`<(?:\\w+:)?${name}\\b[^>]*?(?:/>|>([\\s\\S]*?)</(?:\\w+:)?${name}>)`).exec(xml);
  return m ? unesc((m[1] || '').trim()) : '';
};
function items(xml, tag) {
  const out = [];
  const re = new RegExp(`<(?:\\w+:)?${tag}\\b[^>]*>([\\s\\S]*?)</(?:\\w+:)?${tag}>`, 'g');
  let m;
  while ((m = re.exec(xml))) out.push(m[1]);
  return out;
}
function parseContainers(xml) {
  // Svaret har ett ytre ContainerItem per forespurt id, med barn som ...Simple.
  const outer = [];
  const re = /<(?:\w+:)?ContainerItem\b[^>]*>([\s\S]*?)<\/(?:\w+:)?ContainerItem>/g;
  let m;
  while ((m = re.exec(xml))) {
    const b = m[1];
    const head = b.split(/<(?:\w+:)?Items\b/)[0];
    outer.push({
      id: child(head, 'Id'), name: child(head, 'Name'), type: child(head, 'Type'),
      containers: items(b, 'ContainerItemSimple').map((c) => ({ id: child(c, 'Id'), name: child(c, 'Name'), type: child(c, 'Type') })),
      values: items(b, 'ValueItemSimple').map((v) => ({ id: child(v, 'Id'), name: child(v, 'Name'), type: child(v, 'Type'), value: child(v, 'Value'), unit: child(v, 'Unit'), desc: child(v, 'Description') })),
    });
  }
  return outer;
}
const idList = (wrap, ids) => `<ns:${wrap}>${ids.map((i) => `<ns:Id>${esc(i)}</ns:Id>`).join('')}</ns:${wrap}>`;

async function getContainers(ids, opt) {
  const xml = await ews('GetContainerItems', `<ns:GetContainerItemsRequest>${idList('GetContainerItemsIds', ids)}</ns:GetContainerItemsRequest>`, opt);
  return { xml, list: parseContainers(xml) };
}
async function getRoot(opt) {
  const tries = [
    `<ns:GetContainerItemsRequest><ns:GetContainerItemsIds/></ns:GetContainerItemsRequest>`,
    `<ns:GetContainerItemsRequest/>`,
    `<ns:GetContainerItemsRequest><ns:GetContainerItemsIds><ns:Id></ns:Id></ns:GetContainerItemsIds></ns:GetContainerItemsRequest>`,
  ];
  let lastErr;
  for (const t of tries) {
    try {
      const xml = await ews('GetContainerItems', t, opt);
      const list = parseContainers(xml);
      if (list.length) return { xml, list };
      lastErr = Object.assign(new Error('Tomt svar på rot-oppslag'), { raw: xml.slice(0, 1500) });
    } catch (e) { if (e instanceof AuthError) throw e; lastErr = e; }
  }
  throw lastErr;
}

// ---------- finn punktene ----------
async function discover(opt) {
  let calls = 0;
  const t0 = Date.now();
  const points = [], seen = new Set(), log = [];
  const root = await getRoot(opt); calls++;
  let queue = [];
  const take = (node, path, inside, depth) => {
    for (const v of node.values) if (v.id && !seen.has(v.id)) { seen.add(v.id); points.push({ id: v.id, path: path + '/' + v.name, unit: v.unit, type: v.type, value: v.value }); }
    for (const c of node.containers) {
      const p = path + '/' + c.name;
      const hit = inside || HINT.test(c.name);
      if (inside && SKIP.test(c.name)) continue;
      if ((hit || PASS_THROUGH.test(c.name) || depth === 0) && depth < MAX_DEPTH && c.id && !seen.has(c.id)) { seen.add(c.id); queue.push({ id: c.id, path: p, inside: hit, depth: depth + 1 }); }
    }
  };
  for (const n of root.list) { log.push('rot: ' + (n.name || n.id)); take(n, n.name ? '/' + n.name : '', HINT.test(n.name), 0); }
  while (queue.length && calls < MAX_CALLS && Date.now() - t0 < MAX_MS) {
    const wave = queue.splice(0, 4);
    const res = await Promise.all(wave.map((q) => getContainers([q.id], opt).then((r) => ({ q, r }), (e) => ({ q, e }))));
    calls += wave.length;
    for (const { q, r, e } of res) {
      if (e) { if (e instanceof AuthError) throw e; log.push('feil i ' + q.path + ': ' + e.message); continue; }
      for (const n of r.list) take(n, q.path, q.inside, q.depth);
    }
  }
  if (queue.length) log.push(`stoppet etter ${calls} oppslag, ${queue.length} mapper ikke lest`);
  return { points, calls, log, rootXml: root.xml.slice(0, 1200) };
}

async function readValues(points, opt) {
  const out = new Map();
  for (let i = 0; i < points.length; i += BATCH) {
    const ids = points.slice(i, i + BATCH).map((p) => p.id);
    const xml = await ews('GetValues', `<ns:GetValuesRequest>${idList('GetValuesIds', ids)}</ns:GetValuesRequest>`, opt);
    for (const v of items(xml, 'ValueItem')) out.set(child(v, 'Id'), { value: child(v, 'Value'), state: child(v, 'State') });
  }
  return out;
}

async function snapshot(opt = {}) {
  const now = Date.now();
  if (!opt.fresh && state.last && now - state.lastAt < 30000) return state.last;
  let pts = state.points, viaDiscover = false;
  if (!pts || opt.rediscover || now - state.pointsAt > 6 * 3600 * 1000) {
    const d = await discover(opt);
    pts = d.points.map(({ id, path, unit, type }) => ({ id, path, unit, type }));
    if (pts.length) { state.points = pts; state.pointsAt = now; }
    viaDiscover = d;
  }
  let vals;
  if (viaDiscover) vals = new Map(viaDiscover.points.map((p) => [p.id, { value: p.value, state: '' }]));
  else vals = await readValues(pts, opt);
  const snap = {
    at: new Date().toISOString(),
    points: pts.map((p) => ({ path: p.path, unit: p.unit, type: p.type, value: (vals.get(p.id) || {}).value ?? null, state: (vals.get(p.id) || {}).state || '' })),
    note: viaDiscover ? { calls: viaDiscover.calls, log: viaDiscover.log } : undefined,
  };
  state.last = snap; state.lastAt = now;
  return snap;
}

async function diagnose() {
  const steps = [];
  const step = async (name, fn) => {
    const t = Date.now();
    try { const r = await fn(); steps.push({ name, ok: true, ms: Date.now() - t, ...r }); return true; }
    catch (e) { steps.push({ name, ok: false, ms: Date.now() - t, error: e.message, raw: e.raw }); return !(e instanceof AuthError); }
  };
  state.digest = null; state.enc = null;
  const opt = { manual: true };
  if (!(await step('Kontakt og innlogging', async () => {
    const xml = await ews('GetWebServiceInformation', '<ns:GetWebServiceInformationRequest/>', opt);
    return { info: 'tegnsett ' + state.enc, raw: xml.replace(/\s+/g, ' ').slice(0, 900) };
  }))) return steps;
  let d;
  await step('Finn punktene', async () => {
    d = await discover(opt);
    state.points = d.points.map(({ id, path, unit, type }) => ({ id, path, unit, type })); state.pointsAt = Date.now(); state.last = null;
    return { info: `${d.points.length} verdier funnet med ${d.calls} oppslag`, log: d.log, sample: d.points.slice(0, 25).map((p) => `${p.path} = ${p.value} ${p.unit}`), raw: d.points.length ? undefined : d.rootXml };
  });
  if (d && d.points.length) await step('Les verdier', async () => {
    const m = await readValues(state.points.slice(0, 5), opt);
    return { info: [...m.values()].map((v) => v.value).join(' · ') };
  });
  return steps;
}

// ---------- HTTP ----------
module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  const send = (code, obj) => { res.statusCode = code; res.setHeader('Content-Type', 'application/json; charset=utf-8'); res.end(JSON.stringify(obj)); };
  const op = (req.query && req.query.op) || 'data';
  const missing = configured();

  if (op === 'status') return send(200, { configured: !missing.length, missing, user: missing.length ? null : authed(req) });
  if (missing.length) return send(503, { error: 'Ikke satt opp ennå. Mangler: ' + missing.join(', ') });

  if (op === 'login' || op === 'setup') {
    if (req.method !== 'POST') return send(405, { error: 'Bruk POST' });
    const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'ukjent';
    const rec = state.logins.get(ip) || { n: 0, at: 0 };
    if (Date.now() - rec.at > 10 * 60 * 1000) rec.n = 0;
    if (rec.n >= 8) return send(429, { error: 'For mange forsøk. Vent ti minutter.' });
    const fail = async (msg) => { rec.n++; rec.at = Date.now(); state.logins.set(ip, rec); await new Promise((r) => setTimeout(r, 800)); return send(401, { error: msg }); };
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    const email = normEmail(b.email);
    if (!allowed().includes(email)) return fail('Feil e-post eller passord');
    const users = await loadUsers();
    const u = users[email];
    if (op === 'login') {
      if (!u) return send(200, { needsSetup: true });
      const k = await scrypt(b.password, Buffer.from(u.salt, 'hex'));
      const good = Buffer.from(u.hash, 'hex');
      if (k.length !== good.length || !crypto.timingSafeEqual(k, good)) return fail('Feil e-post eller passord');
    } else {
      if (u) return fail('Passord er allerede satt for denne brukeren');
      if (!sameCode(b.code)) return fail('Feil oppstartskode');
      if (String(b.password || '').length < 10) return send(400, { error: 'Passordet må ha minst 10 tegn' });
      const salt = crypto.randomBytes(16);
      users[email] = { salt: salt.toString('hex'), hash: (await scrypt(b.password, salt)).toString('hex'), setAt: new Date().toISOString() };
      await saveUsers(users);
    }
    state.logins.delete(ip);
    cookie(res, email);
    return send(200, { ok: true, user: email });
  }
  if (op === 'logout') {
    res.setHeader('Set-Cookie', 'sd=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict');
    return send(200, { ok: true });
  }
  if (!authed(req)) return send(401, { error: 'Ikke innlogget' });

  try {
    if (op === 'test') return send(200, { steps: await diagnose() });
    if (op === 'data') return send(200, await snapshot({ rediscover: req.query.rediscover === '1' }));
    return send(404, { error: 'Ukjent operasjon' });
  } catch (e) {
    return send(e instanceof AuthError ? 502 : 500, { error: e.message, raw: e.raw });
  }
};
module.exports._test = { parseContainers, parseChallenge, state };
