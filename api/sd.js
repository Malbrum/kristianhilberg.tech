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
const SKIP = /^(system|bacnet interface)$/i; // store systemmapper uten måleverdier
const MAX_CALLS = 500, MAX_DEPTH = 10, BATCH = 40;
// Leses hver gang: måleverdier og det styringen regner ut. Resten er innstillinger og leses sjeldnere.
const FAST = /\/IO Bus\/|\/Variabler eksterne\/|\/(RT40_SptCalc|RT50_SptCalc|RT55_SptCalc|RF50_CrvOut|CO50_CrvOut|CO250_CrvOut|RT901_CrvOut|HuvudReg|Avfrost|ManCmd|JV40_SptCalc|JV50_SptCalc|SB40_StrtBst|Korsvis|JP40_Stop|RT55_Stop)$/;
const AUTH_PAUSE_MS = 15 * 60 * 1000;

const state = globalThis.__sd || (globalThis.__sd = {
  cas: null, creds: undefined, credsAt: 0, pts: null, vals: null, fastAt: 0,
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
const SLOTS = 2; // få samtidige kall: undersentralen ligger bak mobilnett og tåler lite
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
// Oppslag i treet går via ES1 og ut til undersentralen over mobilnett, og er trege.
// Derfor letes det i små runder, og det som er funnet lagres, slik at leting ikke må gjøres på nytt.
const PTS_BLOB = 'sd/points.json';
async function loadPts() {
  if (!state.pts) state.pts = (await blobGet(PTS_BLOB)) || { points: [], queue: null, seen: [], log: [], done: false };
  return state.pts;
}
// Hvilke mapper vi går inn i: hele ventilasjonsserveren, og IO-bussen på hovedserveren (romfølerne).
function wanted(path) {
  const parts = path.split('/').filter(Boolean); // f.eks. ES1, Servers, NO Røa Bad, IO Bus, XZ003
  if (parts.length > MAX_DEPTH) return false;
  if (parts.length < 2) return true;
  if (!/^servers$/i.test(parts[1])) return false;
  if (parts.length === 2) return true;
  if (!/r[øo]a/i.test(parts[2])) return false;
  if (parts.length === 3) return true;
  if (SKIP.test(parts[3])) return false;
  if (/360\.?0?05/.test(parts[2])) return true;
  return /^io bus$/i.test(parts[3]);
}
function take(P, node, path) {
  const have = new Set(P.points.map((x) => x.id));
  for (const v of node.values) {
    if (!v.id || have.has(v.id)) continue;
    if (node.name && v.name.startsWith(node.name + '-')) continue; // egenskaper ved selve mappen/modulen, ikke måleverdier
    if (!/360\.?0?05/.test(path.split('/')[3] || '') && !/RM6\d\d_/.test(v.name)) continue; // fra hovedserveren trengs bare romfølerne
    P.points.push({ id: v.id, path: path + '/' + v.name, unit: v.unit === 'none' ? '' : v.unit, type: v.type });
  }
  for (const c of node.containers) {
    const cp = path + '/' + c.name;
    if (!/^00\//.test(c.id) || P.seen.includes(c.id) || !wanted(cp)) continue;
    if (P.seen.length >= MAX_CALLS) { if (!P.log.includes('For mange mapper, resten er hoppet over')) P.log.push('For mange mapper, resten er hoppet over'); continue; }
    P.seen.push(c.id);
    P.queue.push({ id: c.id, path: cp, prio: /360\.?0?05/.test(cp) ? 2 : 1, seq: P.seen.length });
  }
}
async function discoverStep(budget, opt) {
  const P = await loadPts();
  if (P.done || state.stepping) return P;
  state.stepping = true;
  try {
    const t0 = Date.now();
    if (!P.queue) {
      const root = await getRoot(opt);
      P.points = []; P.queue = []; P.seen = []; P.log = [];
      for (const n of root.list) take(P, n, n.name ? '/' + n.name : '');
    }
    while (P.queue.length && Date.now() - t0 < budget) {
      // IO-bussene først (måleverdier og romfølere), så resten av ventilasjonsserveren
      const prio = (q) => (/\/IO Bus(\/|$)/i.test(q.path) ? 3 : /360\.?0?05/.test(q.path) ? 2 : 1);
      P.queue.sort((x, y) => prio(y) - prio(x) || x.seq - y.seq);
      const wave = P.queue.splice(0, SLOTS);
      const res = await Promise.all(wave.map((q) => getContainers([q.id], opt).then((r) => ({ q, r }), (e) => ({ q, e }))));
      const auth = res.find((x) => x.e instanceof AuthError);
      if (auth) { P.queue.unshift(...wave); throw auth.e; }
      for (const { q, r, e } of res) {
        if (e) { q.tries = (q.tries || 0) + 1; if (q.tries < 3) P.queue.push(q); else P.log.push('Ga opp ' + q.path + ': ' + e.message); continue; }
        for (const n of r.list) take(P, n, q.path);
      }
    }
    if (!P.queue.length) P.done = true;
    P.at = Date.now();
    await blobPut(PTS_BLOB, P).catch(() => {});
  } finally { state.stepping = false; }
  return P;
}

// Leser verdier i bolker. En bolk som feiler stopper ikke resten; da vises sist leste verdi.
async function readValues(points, opt) {
  if (!state.vals) state.vals = new Map();
  const batches = [];
  for (let i = 0; i < points.length; i += BATCH) batches.push(points.slice(i, i + BATCH).map((p) => p.id));
  const errs = []; let raw = '', read = 0;
  await Promise.all(batches.map(async (ids) => {
    try {
      const xml = await ews('GetValues', `<ns:GetValuesRequest>${idList('GetValuesIds', ids)}</ns:GetValuesRequest>`, opt);
      if (!raw) raw = xml.slice(0, 1500);
      for (const v of parseValues(xml)) { state.vals.set(v.id, { value: v.value, state: v.state, at: Date.now() }); read++; }
    } catch (e) { if (e instanceof AuthError) throw e; errs.push(e.message); }
  }));
  return { errs, raw, read };
}

// ---------- vær: varsel for Røa fra Meteorologisk institutt (samme data som Yr) ----------
// Reglene til MET: kontaktinformasjon i User-Agent, ikke spør oftere enn Expires sier, bruk If-Modified-Since, maks 4 desimaler.
const MET_URL = process.env.MET_URL || 'https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=59.947&lon=10.644&altitude=148';
const MET_UA = 'kristianhilberg.tech/covent-live kristian@kristianhilberg.tech';
const YR_LINK = 'https://www.yr.no/nb/v%C3%A6rvarsel/daglig-tabell/1-2261695/Norge/Oslo/Oslo/R%C3%B8a';
let wxInflight = null;
function wxSlim(j) {
  const pr = j.properties || {}, ts = pr.timeseries || [];
  return { updated: pr.meta && pr.meta.updated_at, series: ts.slice(0, 90).map((e) => {
    const d = e.data || {}, i = (d.instant || {}).details || {}, n1 = d.next_1_hours, n6 = d.next_6_hours, n = n1 || n6 || {};
    return { t: e.time, T: i.air_temperature, rh: i.relative_humidity, w: i.wind_speed, p: n.details ? n.details.precipitation_amount : null, h: n1 ? 1 : n6 ? 6 : 0, s: n.summary ? n.summary.symbol_code : '' };
  }) };
}
const WX_WORDS = [[/heavysnow/, 'kraftig snø'], [/lightsnow/, 'lett snø'], [/snow/, 'snø'], [/heavysleet/, 'kraftig sludd'], [/lightsleet/, 'lett sludd'], [/sleet/, 'sludd'], [/heavyrain/, 'kraftig regn'], [/lightrain/, 'lett regn'], [/rain/, 'regn'], [/fog/, 'tåke'], [/partlycloudy/, 'delvis skyet'], [/cloudy/, 'skyet'], [/fair/, 'lettskyet'], [/clearsky/, 'klarvær']];
const wxWord = (s) => { const m = WX_WORDS.find(([re]) => re.test(s || '')); return m ? m[1] + (/showers/.test(s) ? 'byger' : '') : ''; };
const wxWhen = (t) => { const d = new Date(t), f = (o) => new Intl.DateTimeFormat('nb-NO', { timeZone: 'Europe/Oslo', ...o }).format(d); return f({ weekday: 'long' }) + ' kl. ' + f({ hour: '2-digit' }).replace(/\D/g, '').padStart(2, '0'); };
const wxDew = (T, rh) => { if (!(rh > 0)) return null; const g = Math.log(rh / 100) + 17.62 * T / (243.12 + T); return Math.round(2431.2 * g / (17.62 - g)) / 10; };
const wxNum = (v) => (Math.round(v * 10) / 10).toLocaleString('nb-NO');
// Lager oppsummeringen sidene viser: nå, laveste/høyeste de neste 48 timene, snø og regn, og korte meldinger om endringer.
function wxSummary(w, nowMs = Date.now()) {
  const all = (w.body.series || []).filter((e) => typeof e.T === 'number');
  let i0 = 0; all.forEach((e, i) => { if (Date.parse(e.t) <= nowMs) i0 = i; });
  const now = all[i0], win = all.slice(i0).filter((e) => Date.parse(e.t) <= nowMs + 48 * 3600e3);
  if (!now) throw new Error('Værvarselet fra MET er tomt');
  const min = win.reduce((a, e) => (e.T < a.T ? e : a), now), max = win.reduce((a, e) => (e.T > a.T ? e : a), now);
  const isSnow = (e) => /snow|sleet/.test(e.s), wet = win.filter((e) => e.p > 0);
  const snow = wet.filter(isSnow), rain = wet.filter((e) => !isSnow(e) && /rain/.test(e.s));
  const sum = (l) => Math.round(l.reduce((a, e) => a + e.p, 0) * 10) / 10;
  const notes = [];
  if (min.T <= now.T - 4 || (now.T >= 0 && min.T < 0) || min.T <= -4) notes.push({ level: 'warn', text: (min.T <= now.T - 4 ? 'Kaldere' : min.T <= -4 ? 'Kaldt' : 'Frost') + ': ned til ' + wxNum(min.T) + ' °C ' + (min === now ? 'nå' : wxWhen(min.t)) + '.' });
  if (max.T >= now.T + 5 || (now.T < 0 && max.T > 1)) notes.push({ level: 'info', text: 'Mildere: opp til ' + wxNum(max.T) + ' °C ' + wxWhen(max.t) + '.' });
  if (sum(snow) >= 1) notes.push({ level: 'warn', text: 'Snø eller sludd: ca. ' + wxNum(sum(snow)) + ' mm nedbør, fra ' + (Date.parse(snow[0].t) <= nowMs ? 'nå' : wxWhen(snow[0].t)) + '.' });
  if (sum(rain) >= 5) notes.push({ level: 'info', text: 'Regn: ca. ' + wxNum(sum(rain)) + ' mm, fra ' + (Date.parse(rain[0].t) <= nowMs ? 'nå' : wxWhen(rain[0].t)) + '.' });
  const pt = (e) => ({ t: e.t, T: e.T });
  return {
    place: 'Røa', updated: w.body.updated, fetched: w.fetched, link: YR_LINK, credit: 'Meteorologisk institutt (MET Norway)',
    now: { t: now.t, T: now.T, rh: now.rh, wind: now.w, dew: wxDew(now.T, now.rh), text: wxWord(now.s) },
    min: pt(min), max: pt(max), snow: sum(snow), rain: sum(rain), notes,
    hours: win.filter((e, i) => i % 3 === 0).slice(0, 9).map((e) => ({ t: e.t, T: e.T, text: wxWord(e.s) })),
  };
}
async function wxFetch(old) {
  const headers = { 'User-Agent': MET_UA, Accept: 'application/json' };
  if (old && old.lastModified) headers['If-Modified-Since'] = old.lastModified;
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 9000);
  try {
    const r = await fetch(MET_URL, { headers, signal: ctl.signal });
    const expires = Math.max(Date.parse(r.headers.get('expires') || '') || 0, Date.now() + 10 * 60000); // aldri oftere enn hvert 10. minutt
    if (r.status === 304 && old) state.wx = { ...old, expires };
    else if (r.ok) state.wx = { body: wxSlim(await r.json()), lastModified: r.headers.get('last-modified') || '', expires, fetched: Date.now() };
    else throw new Error('MET svarte ' + r.status);
    return wxSummary(state.wx);
  } catch (e) {
    if (old && old.body) { state.wx = { ...old, expires: Date.now() + 5 * 60000 }; return { ...wxSummary(old), stale: true }; } // vis forrige varsel, prøv igjen om fem minutter
    throw new Error('Får ikke hentet været: ' + (e.name === 'AbortError' ? 'tidsavbrudd mot MET' : e.message));
  } finally { clearTimeout(timer); }
}
async function weather() {
  const w = state.wx;
  if (w && w.body && Date.now() < w.expires) return wxSummary(w);
  if (!wxInflight) wxInflight = wxFetch(w).finally(() => { wxInflight = null; });
  return wxInflight;
}

// ---------- historikk for trender ----------
// En måling hvert femte minutt av de viktigste verdiene, 48 timer bakover. Ligger i minnet og lagres til Blob
// høyst hver halvtime (Blob har et månedstak på skrivinger). Måler bare mens noen har en av sidene åpen.
const HIST_BLOB = 'sd/history.json', HIST_EVERY = 5 * 60000, HIST_SAVE = 30 * 60000, HIST_KEEP = 48 * 3600e3;
const HIST_KEYS = ['360.005-RT90', '360.005-RT40', '360.005-RT50', '360.005-RF50', '360.005-RT55', '360.005-CO250', '360.005-CO50',
  '360.005-KA40_Pos', '360.005-KA42_Pos', '360.005-KA41AB_Pos', '360.005-KA50_Pos', '360.005-SB40_Pos', '360.005-JV40_Pos', '360.005-JV50_Pos',
  ...[1, 2, 3, 4, 5].flatMap((n) => ['560.001-RM60' + n + '_Tmp', '560.001-RM60' + n + '_RH'])];
async function loadHist() {
  if (!state.hist) {
    const h = await blobGet(HIST_BLOB).catch(() => null);
    state.hist = h && Array.isArray(h.t) && JSON.stringify(h.keys) === JSON.stringify(HIST_KEYS) ? h : { keys: HIST_KEYS, t: [], v: [] };
    state.histSaved = Date.now() - HIST_SAVE + 10 * 60000; // første lagring ti minutter etter oppstart, deretter hver halvtime
    // Loggingen startet 11.12.2026 kl. 16.30. Avlesningen fra kl. 14.29 samme dag legges først, så «endring siden» får et lengre spenn.
    const H = state.hist;
    if (Date.now() - HIST_SEED.t < HIST_KEEP && (!H.t.length || H.t[0] > HIST_SEED.t)) { H.t.unshift(HIST_SEED.t); H.v.unshift(HIST_SEED.v); }
  }
  return state.hist;
}
// Lest via EWS 11.12.2026 kl. 14.29 (avrundet slik den ble notert), i samme rekkefølge som HIST_KEYS.
const HIST_SEED = { t: Date.parse('2026-12-11T14:29:00+01:00'), v: [8.6, 20.6, 17.5, 59, 24.2, 402, 0.3, 35, 35, 100, 100, 4, 44, 50, 18.6, 48, 19.4, 45, 26.2, 30, 19.4, 55, 29.3, 33] };
// Eldste måling det siste døgnet: grunnlaget for «endring siden …» på oversikten.
async function histRef(hours = 24) {
  const H = await loadHist(), from = Date.now() - hours * 3600e3, i = H.t.findIndex((t) => t >= from);
  if (i < 0) return null;
  // snitt av den første halvtimen, så én enkelt måling ikke avgjør
  let j = i; while (j + 1 < H.t.length && H.t[j + 1] - H.t[i] <= 30 * 60000) j++;
  const mean = (c) => { let sum = 0, n = 0; for (let r = i; r <= j; r++) { const v = H.v[r][c]; if (v != null) { sum += v; n++; } } return n ? Math.round(sum / n * 100) / 100 : null; };
  return { t: H.t[i], n: j - i + 1, s: Object.fromEntries(HIST_KEYS.map((k, c) => [k, mean(c)])) };
}
async function histSample(P, at) {
  const H = await loadHist();
  if (at - (H.t[H.t.length - 1] || 0) < HIST_EVERY) return;
  const row = HIST_KEYS.map((k) => { const pt = P.points.find((x) => x.path.endsWith('/' + k)), v = pt && state.vals.get(pt.id), n = v ? parseFloat(v.value) : NaN; return Number.isFinite(n) ? Math.round(n * 100) / 100 : null; });
  if (row.every((x) => x === null)) return;
  H.t.push(at); H.v.push(row);
  while (H.t.length && at - H.t[0] > HIST_KEEP) { H.t.shift(); H.v.shift(); }
  if (at - (state.histSaved || 0) >= HIST_SAVE) { state.histSaved = at; await blobPut(HIST_BLOB, H).catch(() => {}); }
}
// De siste timene til oversikten: tidspunkter og én rekke per verdi
async function histRecent(hours = 3) {
  const H = await loadHist(), from = Date.now() - hours * 3600e3, i0 = H.t.findIndex((t) => t >= from), a = i0 < 0 ? H.t.length : i0;
  return { t: H.t.slice(a), s: Object.fromEntries(HIST_KEYS.map((k, i) => [k, H.v.slice(a).map((r) => r[i])])) };
}

const BUILD = (process.env.VERCEL_GIT_COMMIT_SHA || 'lokal').slice(0, 7);
// Flere sider kan spørre samtidig (oversikt, aggregat, modell). De deler én lesing mot anlegget.
let inflight = null;
function snapshot(opt = {}) {
  if (opt.rediscover) return readSnapshot(opt);
  if (!inflight) inflight = readSnapshot(opt).finally(() => { inflight = null; });
  return inflight;
}
async function readSnapshot(opt = {}) {
  if (opt.rediscover) { state.pts = { points: [], queue: null, seen: [], log: [], done: false }; state.fastAt = 0; }
  if (!state.vals) state.vals = new Map();
  const warn = [];
  let P = await loadPts();
  if (!P.done) {
    try { P = await discoverStep(15000, opt); }
    catch (e) { if (e instanceof AuthError) throw e; warn.push('Leting stoppet: ' + e.message); }
  }
  const t1 = Date.now();
  const fast = P.points.filter((p) => FAST.test(p.path)), slow = P.points.filter((p) => !FAST.test(p.path));
  if (t1 - (state.fastAt || 0) > 25000) {
    state.fastAt = t1;
    let ok = true;
    if (fast.length) {
      const r = await readValues(fast, opt);
      if (r.errs.length) { ok = false; warn.push('Noen verdier kunne ikke leses nå. Viser sist leste. (' + r.errs[0] + ')'); }
      else await histSample(P, t1).catch(() => {});
    }
    // én bolk innstillinger per runde, på omgang
    if (slow.length && ok && !opt.fast && (P.done || !fast.length)) {
      const n = Math.ceil(slow.length / BATCH); state.slowIx = ((state.slowIx || 0) + 1) % n;
      const r = await readValues(slow.slice(state.slowIx * BATCH, state.slowIx * BATCH + BATCH), opt);
      if (r.errs.length && !fast.length) warn.push('Noen verdier kunne ikke leses nå. (' + r.errs[0] + ')');
    }
  }
  const now = Date.now();
  return {
    at: new Date(state.fastAt || now).toISOString(),
    points: P.points.map((p) => { const v = state.vals.get(p.id); return { path: p.path, unit: p.unit, type: p.type, value: v ? v.value : null, state: v ? v.state : '', age: v ? Math.round((now - v.at) / 1000) : null }; }),
    progress: P.done ? null : { found: P.points.length, left: P.queue ? P.queue.length : 0 },
    warn: warn.length ? warn.join('\n') : undefined,
    ms: now - t1,
    build: BUILD,
    log: P.log && P.log.length ? P.log.slice(-8) : undefined,
  };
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
    const sys = /<(?:\w+:)?Name>([^<]*)<\/(?:\w+:)?Name>/.exec(xml);
    return { info: 'innlogget som ' + (state.creds.ok ? label(state.creds.ok) : '?') + (sys ? ' på ' + sys[1] : '') };
  }))) return steps;
  let P;
  await step('Finn punktene', async () => {
    P = await discoverStep(20000, opt);
    return { info: `${P.points.length} verdier funnet` + (P.done ? '' : `, leter fortsatt (${P.queue.length} mapper igjen)`), log: P.log.slice(-5) };
  });
  if (P && P.points.length) await step('Les verdier', async () => {
    const some = P.points.filter((p) => FAST.test(p.path)).slice(0, 8);
    const r = await readValues(some, opt);
    const got = some.map((p) => p.path.split('/').pop() + ' = ' + ((state.vals.get(p.id) || {}).value ?? '?'));
    if (r.errs.length) throw Object.assign(new Error(r.errs[0]), { raw: r.raw });
    return { info: `${r.read} av ${some.length} lest`, sample: got, raw: r.read ? undefined : r.raw };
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
    return send(200, { build: BUILD, configured: !missing.length, missing, user, admin: !!user && user === admin(), sd: user ? !!(await loadCreds()) : undefined });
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
      state.authFailedAt = 0; state.fastAt = 0;
      return send(200, { steps: await diagnose() });
    }
    await loadCreds();
    if (!state.creds) return send(409, { error: 'SD-innloggingen er ikke lagt inn ennå.', needSd: true });
    if (op === 'test') { if (state.creds.blocked) return send(409, { error: 'Innloggingen ble avvist sist. Bruk «Bytt SD-innlogging» for å prøve med annen skrivemåte.' }); return send(200, { steps: await diagnose() }); }
    if (op === 'weather') { try { return send(200, await weather()); } catch (e) { return send(502, { error: e.message }); } }
    if (op === 'data') {
      const snap = await snapshot({ rediscover: req.query.rediscover === '1', fast: req.query.fast === '1' });
      return send(200, req.query.trend === '1' ? { ...snap, trend: await histRecent().catch(() => undefined), ref: await histRef().catch(() => undefined) } : snap);
    }
    return send(404, { error: 'Ukjent operasjon' });
  } catch (e) {
    return send(e instanceof AuthError ? 502 : 500, { error: e.message, raw: e.raw });
  }
};
module.exports._test = { parseContainers, parseChallenge, state, ews, authHeader, variants };
