// Picks a fresh set of family photos from Immich each night and puts them on the Frame TVs.
//   node frame-photos.mjs prepare|send|run
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { connectTv } from './tv.mjs';
import { months } from './themes.mjs';

const env = process.env;
const IMMICH = (env.IMMICH_URL ?? 'http://immich-server.media.svc.cluster.local:2283') + '/api';
const STATE = env.STATE_DIR ?? '/state';
const SCREENS = Number(env.SCREENS ?? 40); // new ones each night
const KEEP = Number(env.KEEP ?? 40); // how many stay in rotation
const PAUSE = Number(env.PAUSE_SECONDS ?? 10) * 1000; // between uploads; nobody is waiting at night
const MINUTES = Number(env.MINUTES ?? 15);
const REPEAT_DAYS = Number(env.REPEAT_DAYS ?? 45);
const MAX_TRIES = Number(env.MAX_TRIES ?? 3);
const VETO_ALBUM = (env.VETO_ALBUM ?? 'Not on TV').toLowerCase();
const TVS = (env.TVS ?? '').split(',').filter(Boolean).map((t) => { const [name, ip] = t.trim().split('='); return { name, ip }; });
const [W, H, GAP] = [3840, 2160, 24];

const readJson = (f, fallback) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return fallback; throw e; } };
const writeJson = (f, data) => { fs.writeFileSync(f + '.tmp', JSON.stringify(data, null, 1)); fs.renameSync(f + '.tmp', f); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const localDay = (d = new Date()) => d.toLocaleDateString('en-CA', { timeZone: env.TZ || 'America/New_York' });
const shuffled = (list) => { const a = [...list]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const DAY = 86_400_000;

// ---------- Immich ----------
function immich(key) {
  const call = async (method, url, body) => {
    const r = await fetch(IMMICH + url, { method, headers: { 'x-api-key': key, 'content-type': 'application/json' }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(120_000) });
    if (!r.ok) throw new Error(`Immich ${method} ${url}: ${r.status} ${(await r.text()).slice(0, 200)}`);
    return r;
  };
  return {
    get: async (url) => (await call('GET', url)).json(),
    post: async (url, body) => (await call('POST', url, body)).json(),
    original: async (id) => Buffer.from(await (await call('GET', `/assets/${id}/original`)).arrayBuffer()),
  };
}

// One date range per past year. A range such as 12-20 to 03-10 runs into the next year.
function everyYear(from, to, today) {
  const ranges = [], year = Number(today.slice(0, 4));
  for (let y = year - 25; y <= year; y++) ranges.push({ takenAt: { gte: `${y}-${from}T00:00:00.000Z`, lt: `${to < from ? y + 1 : y}-${to}T23:59:59.000Z` } });
  return ranges;
}
function aroundToday(days, today) {
  const ranges = [], now = new Date(today + 'T12:00:00Z');
  for (let back = 1; back <= 25; back++) {
    const d = new Date(now); d.setUTCFullYear(d.getUTCFullYear() - back);
    ranges.push({ takenAt: { gte: new Date(+d - days * DAY).toISOString(), lt: new Date(+d + days * DAY).toISOString() } });
  }
  return ranges;
}

async function candidates(key, today) {
  const api = immich(key), theme = months[Number(today.slice(5, 7))];
  const people = [];
  for (let page = 1; ; page++) { const r = await api.get(`/people?page=${page}&size=500`); people.push(...r.people); if (!r.hasNextPage) break; }
  const named = people.filter((p) => p.name?.trim() && !p.isHidden).map((p) => p.id);
  const veto = (await api.get('/albums')).filter((a) => a.albumName.trim().toLowerCase() === VETO_ALBUM).map((a) => a.id);
  const base = { type: { eq: 'IMAGE' }, visibility: { eq: 'timeline' }, ...(veto.length && { albumIds: { none: veto } }) };
  const family = named.length ? { personIds: { any: named } } : { hasPeople: { eq: true } };
  const scenery = { hasPeople: { eq: false } };
  const smart = async (query, filter, size) => (await api.post('/search/smart', { query, size, withExif: true, filter: { ...base, ...filter } })).assets.items;
  const list = (r) => (Array.isArray(r) ? r : r.assets.items);

  const season = everyYear(theme.from, theme.to, today);
  const scenerySeason = everyYear(theme.sceneryFrom ?? theme.from, theme.sceneryTo ?? theme.to, today);
  const found = { season: [], memories: [], scenery: [], family: [] };
  for (const q of theme.people) found.season.push(...await smart(q, { ...family, or: season }, 30));
  for (const q of theme.scenery) found.scenery.push(...await smart(q, { ...scenery, or: scenerySeason }, 20));
  found.memories = list(await api.post('/search/metadata', { size: 500, withExif: true, filter: { ...base, ...family, or: aroundToday(8, today) } }));
  found.family = list(await api.post('/search/random', { size: 250, withExif: true, filter: { ...base, ...family } }));
  console.log(`library: ${named.length} named people, ${veto.length ? 'veto album found' : 'no veto album'};`, Object.entries(found).map(([k, v]) => `${k} ${v.length}`).join(', '));
  for (const k in found) found[k] = found[k].map((a) => ({ ...a, api }));
  return found;
}

// ---------- Picking and framing ----------
async function prepare() {
  const sharp = createRequire(env.SHARP_FROM ?? '/usr/src/app/server/package.json')('sharp');
  sharp.concurrency(2); sharp.cache(false);
  const today = localDay(), dir = path.join(STATE, 'next');
  if (readJson(path.join(dir, 'manifest.json'))?.day === today) return console.log('photos for today are already prepared');
  const keys = Object.entries(env).filter(([k, v]) => /^IMMICH_API_KEY(_|$)/.test(k) && v);
  if (!keys.length) throw new Error('no IMMICH_API_KEY_* is set');
  const shown = readJson(path.join(STATE, 'shown.json'), {});
  const pools = { season: [], memories: [], scenery: [], family: [] };
  for (const [name, key] of keys) {
    try { const c = await candidates(key, today); for (const k in pools) pools[k].push(...c[k]); }
    catch (e) { console.error(`${name}: ${e.message}`); if (keys.length === 1) throw e; }
  }
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });

  const seen = new Set(), times = [], skipped = {}, screens = [];
  const skip = (why) => { skipped[why] = (skipped[why] ?? 0) + 1; return null; };
  // Decodes a photo and rejects the ones that would look bad on a wall.
  const load = async (a, gapMinutes) => {
    if (seen.has(a.id)) return null;
    seen.add(a.id);
    if (shown[a.id] && Date.now() - Date.parse(shown[a.id]) < REPEAT_DAYS * DAY) return skip('shown recently');
    if (!a.exifInfo?.make) return skip('not from a camera');
    const t = +new Date(a.localDateTime);
    if (times.some((x) => Math.abs(x - t) < gapMinutes * 60_000)) return skip('too similar');
    let image;
    try {
      const { data, info } = await sharp(await a.api.original(a.id), { failOn: 'error' }).rotate().resize({ width: W, height: W, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 95 }).toBuffer({ resolveWithObject: true });
      image = { data, width: info.width, height: info.height };
    } catch (e) { return skip('unreadable'); }
    if (Math.max(image.width, image.height) < 2000) return skip('too small');
    const { channels } = await sharp(image.data).resize(64, 64, { fit: 'fill' }).greyscale().stats();
    if (channels[0].mean < 45) return skip('too dark');
    if (channels[0].stdev < 24) return skip('blank');
    times.push(t);
    return { id: a.id, day: a.localDateTime.slice(0, 10), ...image };
  };
  const fill = async ({ data, width, height }, w) => {
    const scale = Math.max(w / width, H / height), rw = Math.max(w, Math.round(width * scale)), rh = Math.max(H, Math.round(height * scale));
    // Keep more of the top than the bottom: that is where the faces are.
    return sharp(data).resize(rw, rh, { fit: 'fill' }).extract({ left: Math.floor((rw - w) / 2), top: Math.floor((rh - H) * 0.35), width: w, height: H }).toBuffer();
  };
  const save = async (kind, photos) => {
    const file = `${String(screens.length + 1).padStart(2, '0')}.jpg`, w = photos.length === 2 ? (W - GAP) / 2 : W;
    const parts = await Promise.all(photos.map(async (p, i) => ({ input: await fill(p, w), left: i * (w + GAP), top: 0 })));
    await sharp({ create: { width: W, height: H, channels: 3, background: '#f5f3ee' } }).composite(parts).jpeg({ quality: 90 }).toFile(path.join(dir, file));
    screens.push({ file, kind, ids: photos.map((p) => p.id), days: photos.map((p) => p.day) });
  };
  const take = async (kind, count, gapMinutes) => {
    let upright = null, made = 0;
    for (const a of shuffled(pools[kind])) {
      if (made >= count) break;
      const photo = await load(a, gapMinutes);
      if (!photo) continue;
      if (photo.width > photo.height) { await save(kind, [photo]); made++; }
      else if (upright) { await save(kind, [upright, photo]); upright = null; made++; }
      else upright = photo;
    }
    return made;
  };
  const quarter = Math.round(SCREENS / 4);
  await take('season', quarter, 20);
  await take('memories', quarter, 10);
  await take('scenery', quarter, 30);
  await take('family', SCREENS - screens.length, 20); // also makes up for any theme that came up short
  if (screens.length < Math.min(5, SCREENS)) throw new Error(`only found ${screens.length} usable photos`);
  writeJson(path.join(dir, 'manifest.json'), { day: today, screens });
  const count = {}; for (const s of screens) count[s.kind] = (count[s.kind] ?? 0) + 1;
  console.log(`prepared ${screens.length} screens:`, JSON.stringify(count), 'skipped:', JSON.stringify(skipped));
}

// ---------- TVs ----------
async function sendTo({ name, ip }) {
  const file = path.join(STATE, `tv-${name}.json`), today = localDay();
  const state = readJson(file, { day: null, tries: 0, triesDay: null, uploaded: [] });
  const manifest = readJson(path.join(STATE, 'next', 'manifest.json'));
  if (state.day === today) { console.log(`${name}: already done today`); return true; }
  if (manifest?.day !== today) throw new Error('no photos prepared for today');
  if (state.triesDay !== today) { state.tries = 0; state.triesDay = today; }
  if (state.tries >= MAX_TRIES) { console.log(`${name}: gave up for today after ${MAX_TRIES} tries`); return false; }
  const tv = await connectTv(ip); // a TV that is off does not use up a try
  state.tries++; writeJson(file, state);
  try {
    const show = await tv.slideshow();
    const done = new Set(state.uploaded.filter((u) => u.batch === today).map((u) => u.file));
    for (const screen of manifest.screens) {
      if (done.has(screen.file)) continue;
      const stamp = new Date().toISOString().slice(0, 19).replaceAll('-', ':').replace('T', ' ');
      // Stop at the first failure: hammering a confused TV can hang its art service.
      const content_id = await tv.upload(fs.readFileSync(path.join(STATE, 'next', screen.file)), stamp);
      state.uploaded.push({ content_id, stamp, batch: today, file: screen.file });
      writeJson(file, state);
      await sleep(PAUSE);
    }
    // Only remove photos this job added. The TV can reuse ids, so the upload time has to match as well.
    const onTv = new Map((await tv.myPhotos()).map((p) => [p.content_id, p.image_date]));
    const old = state.uploaded.slice(0, Math.max(0, state.uploaded.length - KEEP));
    const remove = old.filter((u) => onTv.get(u.content_id) === u.stamp).map((u) => u.content_id);
    for (let i = 0; i < remove.length; i += 10) { await tv.remove(remove.slice(i, i + 10)); await sleep(2000); }
    const left = new Set((await tv.myPhotos()).map((p) => p.content_id));
    const stuck = remove.filter((id) => left.has(id));
    state.uploaded = state.uploaded.filter((u) => !old.includes(u) || stuck.includes(u.content_id));
    writeJson(file, state);
    // Leave the TV alone if someone picked other art on it since the last run.
    // This comes after the removals: deleting the photo on display turns the shuffle off.
    if (show.category_id && show.category_id !== 'MY-C0002' && show.value !== 'off') {
      console.log(`${name}: the TV is rotating other art (${show.category_id}), leaving that as it is`);
    } else {
      await tv.shuffle(MINUTES);
      await sleep(3000);
      const now = await tv.slideshow();
      if (now.category_id !== 'MY-C0002' || now.value !== String(MINUTES)) throw new Error('the shuffle did not start');
    }
    state.day = today;
    writeJson(file, state);
    const shown = readJson(path.join(STATE, 'shown.json'), {});
    for (const s of manifest.screens) for (const id of s.ids) shown[id] = today;
    for (const id in shown) if (Date.now() - Date.parse(shown[id]) > 2 * REPEAT_DAYS * DAY) delete shown[id];
    writeJson(path.join(STATE, 'shown.json'), shown);
    console.log(`${name}: ${manifest.screens.length} new screens, removed ${remove.length - stuck.length} old ones, ${state.uploaded.length} in rotation${stuck.length ? `, ${stuck.length} would not delete` : ''}`);
    return true;
  } finally { tv.close(); }
}

const mode = process.argv[2] ?? 'run';
fs.mkdirSync(STATE, { recursive: true });
const pending = () => TVS.filter((t) => readJson(path.join(STATE, `tv-${t.name}.json`))?.day !== localDay());
let ok = true;
if (mode === 'prepare' || (mode === 'run' && pending().length)) await prepare();
if (mode !== 'prepare') for (const tv of TVS) try { ok = (await sendTo(tv)) && ok; } catch (e) { ok = false; console.error(`${tv.name}: ${e.message}`); }
await sleep(500);
process.exit(ok ? 0 : 1);
