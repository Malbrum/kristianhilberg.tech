// Lesevisning av SD-anlegget (EcoStruxure Building Operation) for 360.005.
// Kun lesing: koden sender bare GetWebServiceInformation, GetContainerItems og GetValues.
// Innlogging til SD-anlegget ligger i miljøvariabler på serveren og sendes aldri til nettleseren.
//
// Innloggingen til SD-anlegget legges inn i skjemaet på siden av administrator,
// krypteres med SD_SECRET og lagres i en privat Blob. Den sendes aldri tilbake til nettleseren.
//
// Miljøvariabler (satt i Vercel):
//   SD_SECRET        krypteringsnøkkel
//   SD_USERS         e-postadresser med tilgang
//   SD_ADMIN         e-postadressen som får legge inn SD-innloggingen
//   SD_SETUP_CODE    oppstartskode for første innlogging
//   BLOB_READ_WRITE_TOKEN  kommer fra Blob-lageret

const crypto = require('crypto');

const BASE = (process.env.EBO_URL || 'https://bracloud1.bravida.no').replace(/\/+$/, '');
const PATH = '/EcoStruxure/DataExchange';
const NS = 'http://www.schneider-electric.com/common/dataexchange/2011/05';
const HINT = /r[øo]a|360\.?0?05/i;          // mapper vi går inn i
const PASS_THROUGH = /^(servers|no|kunder|avd\.? ?oslo|es\d*)$/i; // mapper på veien dit
const SKIP = /^(system|bacnet interface)$/i; // store systemmapper uten måleverdier
const MAX_CALLS = 400, MAX_DEPTH = 10, BATCH = 60, MAX_MS = 40000;
const AUTH_PAUSE_MS = 15 * 60 * 1000;

const state = globalThis.__sd || (globalThis.__sd = {
  digest: null, cas: null, creds: undefined, credsAt: 0, points: null, pointsAt: 0, last: null, lastAt: 0,
  authFailedAt: 0, logins: new Map(),
});

const md5 = (b) => crypto.createHash('md5').update(b).digest('hex');
const esc = (s) => String(s).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));
const unesc = (s) => String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&amp;/g, '&');

function configured() {
  const need = ['SD_SECRET', 'SD_USERS', 'SD_SETUP_CODE'];
  if (!process.env.SD_LOCAL_STORE) need.push('BLOB_READ_WRITE_TOKEN');
  return need.filter((k) => !process.env[k]);
}

// ---------- brukere som får se siden ----------
// SD_USERS: e-postadresser med tilgang, adskilt med komma.
// Første gang setter brukeren sitt eget passord. Da kreves oppstartskoden (SD_SETUP_CODE),
// slik at ingen andre kan ta kontoen bare ved å kjenne e-postadressen.
const USERS_BLOB = 'sd/users.json', EBO_BLOB = 'sd/ebo.json';
const allowed = () => String(process.env.SD_USERS || '').toLowerCase().split(/[\s,;]+/).filter(Boolean);
const normEmail = (e) => String(e || '').trim().toLowerCase();
async function blobGet(name) {
  if (process.env.SD_LOCAL_STORE) { try { return JSON.parse(require('fs').readFileSync(process.env.SD_LOCAL_STORE + '.' + name.replace(/\W/g, '_'), 'utf8')); } catch { return null; } }
  const { get } = require('@vercel/blob');
  const r = await get(name, { access: 'private' });
  if (!r || r.statusCode !== 200) return null;
  try { return JSON.parse(await new Response(r.stream).text()); } catch { return null; }
}
async function blobPut(name, obj) {
  const body = JSON.stringify(obj);
  if (process.env.SD_LOCAL_STORE) return require('fs').writeFileSync(process.env.SD_LOCAL_STORE + '.' + name.replace(/\W/g, '_'), body);
  const { put } = require('@vercel/blob');
  await put(name, body, { access: 'private', allowOverwrite: true, addRandomSuffix: false, contentType: 'application/json' });
}
const loadUsers = async () => (await blobGet(USERS_BLOB)) || {};
const saveUsers = (u) => blobPut(USERS_BLOB, u);

// SD-innloggingen, kryptert med AES-256-GCM
const encKey = () => crypto.createHash('sha256').update('enc|' + process.env.SD_SECRET).digest();
function seal(obj) {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', encKey(), iv);
  const data = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
  return { v: 1, iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') };
}
function unseal(b) {
  const d = crypto.createDecipheriv('aes-256-gcm', encKey(), Buffer.from(b.iv, 'base64'));
  d.setAuthTag(Buffer.from(b.tag, 'base64'));
  return JSON.parse(Buffer.concat([d.update(Buffer.from(b.data, 'base64')), d.final()]).toString('utf8'));
}
async function loadCreds(force) {
  if (!force && state.creds !== undefined && Date.now() - state.credsAt < 60000) return state.creds;
  let c = null;
  try { const b = await blobGet(EBO_BLOB); if (b) c = unseal(b); } catch { c = null; }
  state.creds = c; state.credsAt = Date.now();
  return c;
}
async function saveCreds(c) { await blobPut(EBO_BLOB, seal(c)); state.creds = c; state.credsAt = Date.now(); }
// Brukernavn slik EWS vil ha det: «domene/bruker» når brukeren ikke ligger i standarddomenet.
function variants() {
  const c = state.creds;
  if (c.ok) return [c.ok];
  const ascii = (x) => /^[\x00-\x7f]*$/.test(x);
  const all = c.fmt === 'all', d = c.domain;
  // Bracloud vil ha utf8 både i hodet og i beregningen. Den prøves først.
  const forms = (name) => (ascii(name + c.pass) ? [{ name, enc: 'utf8' }] : [{ name, enc: 'utf8' }, { name, enc: 'latin1' }, { name, enc: 'utf8', henc: 'latin1' }, { name, enc: 'latin1', henc: 'utf8' }]);
  if (!d || c.fmt === 'user') return forms(c.user);
  if (c.fmt === 'backslash') return forms(d + '\\' + c.user);
  const out = forms(d + '/' + c.user);
  if (all) {
    out.push(...forms(c.user));
    if (c.pass !== c.pass.trim()) out.push({ name: c.user, enc: 'utf8', trim: true }); // mellomrom som fulgte med ved innliming
    out.push({ name: c.user, enc: 'utf8', alg: 'sha256' });
    const cases = new Set([c.user.toLowerCase(), c.user.toUpperCase(), c.user.charAt(0).toUpperCase() + c.user.slice(1).toLowerCase()]);
    for (const n of cases) if (n !== c.user) out.push({ name: n, enc: 'utf8' });
    out.push(...forms(d + '\\' + c.user), ...forms(c.user + '@' + d));
  }
  return out;
}
const scrypt = (pw, salt) => new Promise((ok, no) => crypto.scrypt(String(pw), salt, 64, (e, k) => (e ? no(e) : ok(k))));
function key() {
  return crypto.createHash('sha256').update('sd|' + process.env.SD_SECRET).digest();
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
  const a = crypto.createHash('sha256').update(String(given || '').trim().toLowerCase()).digest();
  const b = crypto.createHash('sha256').update(String(process.env.SD_SETUP_CODE).trim().toLowerCase()).digest();
  return crypto.timingSafeEqual(a, b);
}
const cookieDomain = (res) => (/(^|\.)kristianhilberg\.tech$/i.test(String(res.req && res.req.headers.host || '')) ? '; Domain=kristianhilberg.tech' : '');
function cookie(res, email) {
  const exp = Date.now() + 30 * 24 * 3600 * 1000;
  res.setHeader('Set-Cookie', `sd=${sign(email, exp)}; Path=/; Max-Age=${30 * 24 * 3600}; HttpOnly; Secure; SameSite=Lax${cookieDomain(res)}`);
}

// ---------- EWS med digest ----------
function parseChallenge(h) {
  const o = {};
  String(h || '').replace(/(\w+)=(?:"([^"]*)"|([^,\s]+))/g, (_, k, a, b) => { o[k.toLowerCase()] = a !== undefined ? a : b; });
  return /^digest/i.test(String(h || '')) && o.nonce ? o : null;
}
function authHeader(v, d) {
  const enc = v.enc;
  const alg = v.alg || (/sha-256/i.test(d.algorithm || '') ? 'sha256' : 'md5');
  const md5 = (b) => crypto.createHash(alg).update(b).digest('hex');
  const user = Buffer.from(v.name, enc), huser = Buffer.from(v.name, v.henc || enc);
  const pass = v.trim ? state.creds.pass.trim() : state.creds.pass;
  const ha1 = md5(Buffer.concat([user, Buffer.from(':' + d.realm + ':', 'latin1'), Buffer.from(pass, enc)]));
  const ha2 = md5('POST:' + PATH);
  d.nc = (d.nc || 0) + 1;
  const nc = d.nc.toString(16).padStart(8, '0');
  const cnonce = crypto.randomBytes(8).toString('hex');
  const qop = d.qop ? 'auth' : null;
  const response = qop ? md5(`${ha1}:${d.nonce}:${nc}:${cnonce}:${qop}:${ha2}`) : md5(`${ha1}:${d.nonce}:${ha2}`);
  let h = `Digest username="${huser.toString('latin1').replace(/(["\\])/g, '\\$1')}", realm="${d.realm}", nonce="${d.nonce}", uri="${PATH}", response="${response}"`;
  if (qop) h += `, qop=${qop}, nc=${nc}, cnonce="${cnonce}"`;
  if (d.opaque) h += `, opaque="${d.opaque}"`;
  if (v.alg === 'sha256') h += ', algorithm=SHA-256'; else if (d.algorithm) h += `, algorithm=${d.algorithm}`;
  return h;
}
// Bracloud sender ikke med mellomsertifikatet sitt. Nettlesere henter det selv fra adressen som står
// i sertifikatet (AIA); det gjør vi også. Selve forespørslene verifiseres fortsatt fullt ut mot en betrodd rot.
const tls = require('tls'), http = require('http'), https = require('https');
function rawGet(url) {
  return new Promise((ok, no) => {
    const req = (url.startsWith('https') ? https : http).get(url, { timeout: 10000 }, (r) => {
      if (r.statusCode >= 300 && r.statusCode < 400 && r.headers.location) { r.resume(); return rawGet(new URL(r.headers.location, url).href).then(ok, no); }
      const ch = []; r.on('data', (d) => ch.push(d)); r.on('end', () => (r.statusCode === 200 ? ok(Buffer.concat(ch)) : no(new Error('HTTP ' + r.statusCode + ' fra ' + url))));
    });
    req.on('timeout', () => req.destroy(new Error('tidsavbrudd mot ' + url))); req.on('error', no);
  });
}
const aiaUrl = (info) => (/CA Issuers - URI:(\S+)/.exec(String(info || '')) || [])[1];
async function extraCas() {
  if (state.cas) return state.cas;
  const u = new URL(BASE);
  if (u.protocol !== 'https:') return (state.cas = []);
  const leaf = await new Promise((ok, no) => {
    const sock = tls.connect({ host: u.hostname, port: +u.port || 443, servername: u.hostname, rejectUnauthorized: false, timeout: 10000 }, () => {
      const c = sock.getPeerX509Certificate(); sock.end(); c ? ok(c) : no(new Error('fikk ikke sertifikatet'));
    });
    sock.on('timeout', () => sock.destroy(new Error('tidsavbrudd'))); sock.on('error', no);
  });
  const pems = [];
  let cur = leaf;
  for (let i = 0; i < 4; i++) {
    const url = aiaUrl(cur.infoAccess);
    if (!url || cur.subject === cur.issuer) break;
    const buf = await rawGet(url);
    let next;
    try { next = new crypto.X509Certificate(buf); } catch (e) { throw new Error('Kunne ikke lese mellomsertifikatet fra ' + url); }
    pems.push(next.toString()); cur = next;
  }
  return (state.cas = pems);
}
function send(url, headers, body, cas, agent) {
  return new Promise((ok, no) => {
    const u = new URL(url), secure = u.protocol === 'https:';
    // Kroppen sendes som bytes. Sendes den som tekst, skriver Node også hodene som utf8, og da blir ø i brukernavnet feil.
    const buf = Buffer.from(body, 'utf8');
    const opt = { method: 'POST', hostname: u.hostname, port: u.port || (secure ? 443 : 80), path: u.pathname + u.search, headers: { ...headers, 'Content-Length': buf.length }, timeout: 20000, agent };
    if (secure && cas && cas.length) opt.ca = [...(tls.getCACertificates ? tls.getCACertificates('default') : tls.rootCertificates), ...cas];
    const req = (secure ? https : http).request(opt, (r) => {
      const ch = []; r.on('data', (d) => ch.push(d));
      r.on('end', () => ok({ status: r.statusCode, www: r.headers['www-authenticate'] || null, text: Buffer.concat(ch).toString('utf8') }));
    });
    req.on('timeout', () => req.destroy(Object.assign(new Error('tidsavbrudd'), { code: 'ETIMEDOUT' }))); req.on('error', no);
    req.end(buf);
  });
}
async function post(op, inner, headers, agent) {
  const body = `<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope" xmlns:ns="${NS}"><soap:Body>${inner}</soap:Body></soap:Envelope>`;
  const h = { 'Content-Type': `application/soap+xml; charset=utf-8; action="${NS}/DataExchangeInterface/${op}"`, ...headers };
  const where = `${BASE.replace(/^https?:\/\//, '')} fra ${process.env.VERCEL_REGION || 'ukjent region'}`;
  try {
    try { return await send(BASE + PATH, h, body, state.cas, agent); }
    catch (e) {
      if (!/UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT/.test(e.code || '') || state.cas) throw e;
      return await send(BASE + PATH, h, body, await extraCas(), agent);
    }
  } catch (e) { throw new Error(`Får ikke kontakt med ${where}: ${e.code || ''} ${e.message}`); }
}
class AuthError extends Error {}
// Bracloud godtar hver nonce bare én gang. Derfor: ett spørsmål uten innlogging for å få en nonce,
// så selve forespørselen. Hvert spor har sin egen forbindelse og kjører ett kall om gangen.
const SLOTS = 4;
function withSlot(fn) {
  if (!state.slots) state.slots = Array.from({ length: SLOTS }, () => ({ q: Promise.resolve(), n: 0, agent: null }));
  const s = state.slots.reduce((x, y) => (y.n < x.n ? y : x));
  s.n++;
  if (!s.agent) s.agent = new (BASE.startsWith('https') ? https : http).Agent({ keepAlive: true, maxSockets: 1 });
  const run = s.q.then(() => fn(s.agent));
  s.q = run.catch(() => {}).then(() => { s.n--; });
  return run;
}
const label = (v) => v.name + ' (' + [v.enc, v.henc && 'hode ' + v.henc, v.alg, v.trim && 'uten mellomrom'].filter(Boolean).join(', ') + ')';
async function ews(op, inner, { manual = false } = {}) {
  if (!manual && state.authFailedAt && Date.now() - state.authFailedAt < AUTH_PAUSE_MS) {
    throw new AuthError('Innloggingen til SD-anlegget ble avvist. Nye forsøk er satt på vent i 15 minutter for ikke å låse brukeren.');
  }
  if (!state.creds) throw new Error('SD-innloggingen er ikke lagt inn ennå.');
  if (!manual && state.creds.blocked) throw new AuthError('Innloggingen til SD-anlegget ble avvist sist. Siden prøver ikke igjen av seg selv. Bruk «Bytt SD-innlogging» for å prøve på nytt.');
  return withSlot(async (agent) => {
    const list = variants(), known = !!state.creds.ok;
    let ch = null, last = {}, r;
    for (const v of list) {
      for (let i = 0; i < 2; i++) {
        if (!ch) {
          r = await post(op, inner, {}, agent);
          if (r.status !== 401) return done(r, op);
          ch = parseChallenge(r.www);
          if (!ch) throw new Error('Serveren ba om en innloggingsmetode jeg ikke støtter: ' + (r.www || 'ukjent'));
        }
        last = ch;
        r = await post(op, inner, { Authorization: authHeader(v, ch) }, agent);
        if (r.status !== 401) {
          state.authFailedAt = 0;
          if (!state.creds.ok || state.creds.blocked) { state.creds.ok = v; delete state.creds.blocked; saveCreds(state.creds).catch(() => {}); }
          return done(r, op);
        }
        const c = parseChallenge(r.www);
        ch = c; // avvisningen kommer med en ny nonce, den brukes i neste forsøk
        if (!((c && /true/i.test(c.stale || '')) || (known && i === 0))) break;
      }
    }
    state.authFailedAt = Date.now();
    state.lastTry = 'Prøvd: ' + list.map(label).join(', ') + '. Lagret passord: ' + state.creds.pass.length + ' tegn' + (state.creds.pass !== state.creds.pass.trim() ? ', med mellomrom først eller sist' : '') + '. Serveren ba om: Digest' + (last.algorithm ? ' ' + last.algorithm : ' uten oppgitt algoritme (MD5)') + ', qop=' + (last.qop || '-');
    delete state.creds.ok; state.creds.blocked = Date.now();
    await saveCreds(state.creds).catch(() => {});
    throw new AuthError('Innloggingen til SD-anlegget ble avvist (feil brukernavn/passord, eller brukeren har ikke EWS-tilgang). ' + state.lastTry);
  });
}
function done(r, op) {
  if (r.status >= 400 || /<(?:\w+:)?Fault\b/.test(r.text)) {
    const reason = (/<(?:\w+:)?(?:Text|faultstring)\b[^>]*>([\s\S]*?)</.exec(r.text) || [])[1];
    const e = new Error(`${op}: HTTP ${r.status}${reason ? ' – ' + unesc(reason) : ''}`);
    e.raw = r.text.slice(0, 2500);
    throw e;
  }
  return r.text;
}

// ---------- tolking av svar ----------
// Liten XML-leser. Svarene har ContainerItem inni ContainerItem, så de må leses som et tre.
function parseXml(xml) {
  const root = { name: '#root', kids: [], text: '' };
  const stack = [root];
  const re = /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<\/([^\s>]+)\s*>|<([^\s>\/]+)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>|([^<]+)/g;
  let m;
  while ((m = re.exec(xml))) {
    const top = stack[stack.length - 1];
    if (m[1] !== undefined) top.text += m[1];
    else if (m[2]) { if (stack.length > 1) stack.pop(); }
    else if (m[3]) { const n = { name: m[3].replace(/^[^:]*:/, ''), kids: [], text: '' }; top.kids.push(n); if (!m[5]) stack.push(n); }
    else if (m[6]) top.text += unesc(m[6]);
  }
  return root;
}
const kid = (n, name) => (n ? n.kids.find((k) => k.name === name) : undefined);
const txt = (n, name) => { const k = kid(n, name); return k ? k.text.trim() : ''; };
const findNode = (n, name) => { if (!n) return null; if (n.name === name) return n; for (const k of n.kids) { const f = findNode(k, name); if (f) return f; } return null; };
const simple = (n) => ({ id: txt(n, 'Id'), name: txt(n, 'Name'), type: txt(n, 'Type'), desc: txt(n, 'Description') });
function parseContainers(xml) {
  const top = findNode(parseXml(xml), 'GetContainerItemsItems');
  return (top ? top.kids : []).filter((k) => /^ContainerItem/.test(k.name)).map((c) => {
    const inner = kid(c, 'Items'), cs = kid(inner, 'ContainerItems'), vs = kid(inner, 'ValueItems');
    return {
      ...simple(c),
      containers: (cs ? cs.kids : []).filter((k) => /^ContainerItem/.test(k.name)).map(simple),
      values: (vs ? vs.kids : []).filter((k) => /^ValueItem/.test(k.name)).map((v) => ({ ...simple(v), value: txt(v, 'Value'), unit: txt(v, 'Unit') })),
    };
  });
}
function parseValues(xml) {
  const top = findNode(parseXml(xml), 'GetValuesItems');
  return (top ? top.kids : []).map((v) => ({ id: txt(v, 'Id'), value: txt(v, 'Value'), state: txt(v, 'State') }));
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
      if (!/^00\//.test(c.id) || (inside && SKIP.test(c.name))) continue;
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
  return { points, calls, log, rootXml: root.xml.slice(0, 3000) };
}

async function readValues(points, opt) {
  const out = new Map();
  for (let i = 0; i < points.length; i += BATCH) {
    const ids = points.slice(i, i + BATCH).map((p) => p.id);
    const xml = await ews('GetValues', `<ns:GetValuesRequest>${idList('GetValuesIds', ids)}</ns:GetValuesRequest>`, opt);
    for (const v of parseValues(xml)) out.set(v.id, { value: v.value, state: v.state });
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
  const opt = { manual: true };
  if (!(await step('Kontakt og innlogging', async () => {
    const xml = await ews('GetWebServiceInformation', '<ns:GetWebServiceInformationRequest/>', opt);
    return { info: 'innlogget som ' + (state.creds.ok ? label(state.creds.ok) : '?'), raw: xml.replace(/\s+/g, ' ').slice(0, 2600) };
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

  const admin = () => normEmail(process.env.SD_ADMIN || allowed()[0]);
  if (op === 'status') {
    const user = missing.length ? null : authed(req);
    return send(200, { configured: !missing.length, missing, user, admin: !!user && user === admin(), sd: user ? !!(await loadCreds()) : undefined });
  }
  if (missing.length) return send(503, { error: 'Ikke satt opp ennå. Mangler: ' + missing.join(', ') });

  if (op === 'login' || op === 'setup') {
    if (req.method !== 'POST') return send(405, { error: 'Bruk POST' });
    const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'ukjent';
    const rec = state.logins.get(ip) || { n: 0, at: 0 };
    if (Date.now() - rec.at > 10 * 60 * 1000) rec.n = 0;
    if (rec.n >= 20) return send(429, { error: 'For mange forsøk. Vent ti minutter.' });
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
    res.setHeader('Set-Cookie', ['sd=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax', 'sd=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax; Domain=kristianhilberg.tech']);
    return send(200, { ok: true });
  }
  const me = authed(req);
  if (!me) return send(401, { error: 'Ikke innlogget' });

  try {
    if (op === 'sd-save') {
      if (req.method !== 'POST') return send(405, { error: 'Bruk POST' });
      if (me !== admin()) return send(403, { error: 'Bare administrator kan legge inn SD-innloggingen' });
      const b = req.body && typeof req.body === 'object' ? req.body : {};
      const old = await loadCreds(true);
      const c = { user: String(b.user || '').trim() || (old && old.user) || '', pass: String(b.pass || '') || (old && old.pass) || '', domain: String(b.domain || '').trim(), fmt: ['slash', 'user', 'backslash', 'all'].includes(b.fmt) ? b.fmt : 'slash' };
      if (!c.user || !c.pass) return send(400, { error: 'Brukernavn og passord må fylles ut' });
      await saveCreds(c);
      state.authFailedAt = 0; state.points = null; state.last = null;
      return send(200, { steps: await diagnose() });
    }
    await loadCreds();
    if (!state.creds) return send(409, { error: 'SD-innloggingen er ikke lagt inn ennå.', needSd: true });
    if (op === 'test') { if (state.creds.blocked) return send(409, { error: 'Innloggingen ble avvist sist. Bruk «Bytt SD-innlogging» for å prøve med annen skrivemåte.' }); return send(200, { steps: await diagnose() }); }
    if (op === 'data') return send(200, await snapshot({ rediscover: req.query.rediscover === '1' }));
    return send(404, { error: 'Ukjent operasjon' });
  } catch (e) {
    return send(e instanceof AuthError ? 502 : 500, { error: e.message, raw: e.raw });
  }
};
module.exports._test = { parseContainers, parseChallenge, state, ews, authHeader, variants };
