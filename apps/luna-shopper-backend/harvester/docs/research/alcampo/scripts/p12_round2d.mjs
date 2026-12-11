// Round 2d, 2026-12-11: as 2c at one request every 65 s, skipping bop reads already saved; a listing only for 41001.
// Round 2c, 2026-12-11: after a third challenge (each on the 3rd or 4th temporary destination POST),
// runs the phases with no POST first, then the regions with one POST every POST_GAP ms. Saves after each step.
// Round 2, 2026-12-11. Plain Node fetch only, one request every 5.2 s, no aws-waf-token ever.
import fs from 'node:fs';
import { sf, pf, Jar, save, state, listingUrl, rows, safe, sleep, log, DIR } from './lib2.mjs';
const START_AFTER = Date.parse(process.env.START_AFTER || '2026-12-11T16:16:30Z');
const C = { '28001': [40.4256, -3.6838], '08001': [41.3809, 2.17], '41001': [37.39, -5.996], '46001': [39.474, -0.378], '50001': [41.651, -0.88],
  '15001': [43.37, -8.399], '33001': [43.363, -5.849], '35001': [28.099, -15.417], '07001': [39.571, 2.65], '48001': [43.259, -2.923], '29001': [36.719, -4.421], '44200': [40.918, -1.297] };
const R = { started: null, phases: {} };
const out = () => save('r2d-results.json', R);
const ph = async (name, fn) => { try { R.phases[name] = await fn(); } catch (e) { R.phases[name] = { error: String(e.stack || e) }; console.log(name, 'ERR', e.message); if (String(e).includes('BUDGET')) { out(); process.exit(); } } out(); console.log('done', name); };

while (Date.now() < START_AFTER) await sleep(5000);
R.started = new Date().toISOString(); log('round 2 starts');

// ---------- 1. a session without a browser ----------
const jar = new Jar();
let st, csrf, meta;
const H = () => ({ 'x-csrf-token': csrf, 'content-type': 'application/json; charset=utf-8', 'ecom-request-source': 'web', 'visitor-id': meta.visitorId, origin: 'https://www.compraonline.alcampo.es' });
await ph('1a-home', async () => {
  const r = await sf(jar, '/', { accept: 'text/html,application/xhtml+xml' }, 'home');
  st = state(r.text); csrf = st.session.csrf.token; meta = st.session.metadata;
  return { status: r.status, bytes: r.text.length, cookiesSet: jar.seen.slice(), csrf, meta, hasAwsWafToken: jar.c.has('aws-waf-token') };
});
let base = { OC1701: JSON.parse(fs.readFileSync(DIR + 'raw/r2-OC1701-default-p0.json', 'utf8')), OC1601: JSON.parse(fs.readFileSync(DIR + 'raw/r2-OC1601-default-p0.json', 'utf8')) };
// ---------- 2. region switch, then 4. regions ----------
const regionIds = {};
async function resolve(pc) {
  const [lat, lon] = C[pc];
  const t = await sf(jar, '/api/ecomdeliverydestinations/v2/temporary-delivery-destinations', { method: 'POST', headers: H(), body: JSON.stringify({ visitorId: meta.visitorId, postalCode: pc, latitude: lat, longitude: lon, formattedAddress: '' }) });
  if (t.status !== 200) return { tempStatus: t.status, body: safe(t.text) };
  const id = safe(t.text);
  const a = await sf(jar, `/api/ecomdeliverydestinations/v4/delivery-addresses/${id}`, { headers: H() });
  return { id, status: a.status, body: safe(a.text) };
}
async function switchTo(id, regionId) {
  const p = await sf(jar, '/api/customersessions/v2/sessions/active', { method: 'PUT', headers: H(), body: JSON.stringify({ deliveryDestinationId: id, regionId }) });
  return { put: { status: p.status, body: safe(p.text) } };
}
function compare(a, b) {
  const ma = new Map(rows(a).map((p) => [p.productId, p])), mb = new Map(rows(b).map((p) => [p.productId, p]));
  const common = [...ma.keys()].filter((k) => mb.has(k));
  const diffs = common.filter((k) => ma.get(k).price.amount !== mb.get(k).price.amount).map((k) => ({ id: ma.get(k).retailerProductId, name: ma.get(k).name.slice(0, 60), a: ma.get(k).price.amount, b: mb.get(k).price.amount, unitA: ma.get(k).unitPrice?.price?.amount, unitB: mb.get(k).unitPrice?.price?.amount }));
  const avail = common.filter((k) => ma.get(k).available !== mb.get(k).available).length;
  const promo = common.filter((k) => JSON.stringify((ma.get(k).promotions || []).map((x) => x.retailerPromotionId)) !== JSON.stringify((mb.get(k).promotions || []).map((x) => x.retailerPromotionId))).length;
  return { rowsA: ma.size, rowsB: mb.size, common: common.length, onlyA: ma.size - common.length, onlyB: mb.size - common.length, priceDiffs: diffs.length, availabilityDiffs: avail, promotionDiffs: promo, diffSample: diffs.slice(0, 15),
    countA: a.additionalPageInfo?.currentCategory?.productCount, countB: b.additionalPageInfo?.currentCategory?.productCount };
}
const regionListings = {};
// back to the default region for the rest (not needed for reads below, they are by id)
// ---------- 3. EAN ----------
await ph('3-ean', async () => {
  const pick = [];
  const fruit = rows(base.OC1701 || { productGroups: [] }), yog = rows(base.OC1601 || { productGroups: [] });
  const weight = fruit.filter((p) => p.type === 'CATCHWEIGHT').slice(0, 3);
  pick.push(...weight, ...fruit.filter((p) => !weight.includes(p) && p.type !== 'CATCHWEIGHT').slice(0, 2));
  pick.push(...yog.filter((p) => /ALCAMPO|AUCHAN/i.test(p.brand || '')).slice(0, 2), ...yog.filter((p) => !/ALCAMPO|AUCHAN/i.test(p.brand || '')).slice(0, 3));
  const res = { picked: pick.map((p) => ({ id: p.retailerProductId, name: p.name, brand: p.brand, pack: p.packSizeDescription, unitName: p.unitPrice?.unitName })), bop: {} };
  let first = true;
  for (const p of pick) {
    if (fs.existsSync(DIR + `raw/r2-bop-${p.retailerProductId}.json`)) { res.bop[p.retailerProductId] = { status: 200, savedEarlier: true }; continue; }
    const url = `/api/webproductpagews/v5/products/bop?retailerProductId=${p.retailerProductId}`;
    const r = first ? await pf(url) : await sf(jar, url, { headers: H() });
    res.bop[p.retailerProductId] = { status: r.status, plainNoCookies: first, bytes: r.text.length, text: r.status === 200 ? undefined : r.text.slice(0, 300) };
    if (r.status === 200) save(`r2-bop-${p.retailerProductId}.json`, r.text);
    first = false;
  }
  // product HTML page and its structured data
  const p0 = pick.find((p) => /ALCAMPO|AUCHAN/i.test(p.brand || '')) || pick[0];
  if (p0) {
    const slug = p0.name.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const h = await pf(`/products/${slug}/${p0.retailerProductId}`, { accept: 'text/html,application/xhtml+xml' });
    save(`r2-product-${p0.retailerProductId}.html`, h.text);
    res.productHtml = { url: `/products/${slug}/${p0.retailerProductId}`, status: h.status, location: h.headers.get('location'), bytes: h.text.length, ldjson: (h.text.match(/<script[^>]*application\/ld\+json[^>]*>[\s\S]*?<\/script>/g) || []).map((s) => s.slice(0, 1500)), gtinMentions: (h.text.match(/.{60}gtin.{80}/gi) || []).slice(0, 5), eanMentions: (h.text.match(/.{40}\bean\b.{60}/gi) || []).slice(0, 5) };
  }
  // sitemap
  const si = await pf('https://compraonline.alcampo.es/sitemaps/sitemap_index.xml', { accept: 'application/xml,text/xml' });
  save('r2-sitemap_index.xml', si.text);
  res.sitemapIndex = { status: si.status, location: si.headers.get('location'), bytes: si.text.length, locs: (si.text.match(/<loc>[^<]+<\/loc>/g) || []).map((s) => s.slice(5, -6)) };
  let locUrl = si.headers.get('location');
  if (si.status >= 300 && si.status < 400 && locUrl) {
    const s2 = await pf(locUrl, { accept: 'application/xml,text/xml' }); save('r2-sitemap_index.xml', s2.text);
    res.sitemapIndex = { status: s2.status, via: locUrl, bytes: s2.text.length, locs: (s2.text.match(/<loc>[^<]+<\/loc>/g) || []).map((s) => s.slice(5, -6)) };
  }
  const prod = (res.sitemapIndex.locs || []).find((u) => /product/i.test(u));
  if (prod) {
    const s3 = await pf(prod, { accept: 'application/xml,text/xml' });
    const locs = (s3.text.match(/<loc>[^<]+<\/loc>/g) || []).map((s) => s.slice(5, -6));
    save('r2-sitemap-products-head.txt', locs.slice(0, 50).join('\n'));
    res.productSitemap = { url: prod, status: s3.status, bytes: s3.text.length, urls: locs.length, sample: locs.slice(0, 5), contentType: s3.headers.get('content-type') };
  }
  return res;
});

// ---------- 5. shops ----------
await ph('5-shops', async () => {
  const res = {};
  const t = await pf('/content/tiendas', { accept: 'text/html,application/xhtml+xml' });
  save('r2-content-tiendas.html', t.text);
  res.tiendas = { status: t.status, location: t.headers.get('location'), bytes: t.text.length };
  const c = await sf(jar, '/api/ecomdeliverydestinations/v4/delivery-addresses?deliveryMethod=CUSTOMER_COLLECTION', { headers: H() });
  save('r2-customer-collection.json', c.text);
  res.collection = { status: c.status, bytes: c.text.length, head: c.text.slice(0, 1500) };
  return res;
});

// ---------- 6. batch product read ----------
await ph('6-batch', async () => {
  const ids = rows(base.OC1601 || { productGroups: [] }).slice(0, 3).map((p) => p.productId);
  const r = await sf(jar, '/api/webproductpagews/v6/products', { method: 'PUT', headers: H(), body: JSON.stringify(ids) });
  save('r2-v6-products.json', r.text);
  const res = { ids, status: r.status, bytes: r.text.length, head: r.text.slice(0, 800) };
  const r2 = await pf('/api/webproductpagews/v6/products', { method: 'PUT', headers: { 'content-type': 'application/json; charset=utf-8' }, body: JSON.stringify(ids) });
  res.plainNoCookiesNoCsrf = { status: r2.status, bytes: r2.text.length, head: r2.text.slice(0, 300) };
  return res;
});

// ---------- 7. smaller facts ----------
await ph('7-small', async () => {
  const res = {};
  const s = await pf(listingUrl('OC1702'));
  if (s.status === 200) { const j = JSON.parse(s.text); const a = new Set(rows(base.OC1701).map((p) => p.productId)); const b = rows(j);
    res.siblings = { OC1701: a.size, OC1702page0: b.length, OC1702count: j.additionalPageInfo?.currentCategory?.productCount, shared: b.filter((p) => a.has(p.productId)).length, sharedSample: b.filter((p) => a.has(p.productId)).slice(0, 5).map((p) => p.name) }; }
  else res.siblings = { status: s.status };
  for (const page of ['/content/condiciones-legales', '/content/aviso-legal']) {
    const r = await pf(page, { accept: 'text/html,application/xhtml+xml' });
    save('r2' + page.replace(/\//g, '-') + '.html', r.text);
    res[page] = { status: r.status, bytes: r.text.length };
  }
  return res;
});
const ORDER = ['28001', '41001', '46001', '50001', '15001', '33001', '35001', '07001', '48001', '29001', '44200'];
const POST_GAP = +(process.env.POST_GAP || 180000); let lastPost = 0;
await ph('4-regions', async () => {
  const res = {}; const seen = new Set(['08001']); regionIds['08001'] = '0e859bc4-dfe7-413c-a25b-715154498548';
  for (const pc of ORDER) {
    if (pc === '08001') continue;
    const gap = lastPost + POST_GAP - Date.now(); if (gap > 0) await sleep(gap); lastPost = Date.now();
    const r = await resolve(pc); res[pc] = { resolve: r }; R.phases['4-regions-partial'] = res; out();
    const rid = r.body?.resolvedRegionId; if (!rid) continue;
    regionIds[pc] = rid;
    if ([...seen].some((q) => regionIds[q] === rid)) { res[pc].sameRegionAs = [...seen].filter((q) => regionIds[q] === rid); continue; }
    seen.add(pc);
    res[pc].switch = await switchTo(r.id, rid);
    const h = await sf(jar, '/', { accept: 'text/html,application/xhtml+xml' }, 'home ' + pc);
    const s2 = state(h.text); const m = s2?.session?.metadata; res[pc].meta = m && { regionId: m.regionId, retailerRegionId: m.retailerRegionId, regionName: m.regionName };
    if (s2?.session?.csrf?.token) csrf = s2.session.csrf.token;
    if (pc !== '41001') { R.phases['4-regions-partial'] = res; out(); continue; }
    const l = await sf(jar, listingUrl('OC1701'), {}, 'listing ' + pc);
    if (l.status === 200) { const j = JSON.parse(l.text); regionListings[pc] = j; res[pc].compareWithDefault = compare(base.OC1701, j); save(`r2-OC1701-${pc}-p0.json`, l.text); }
    else res[pc].listingStatus = l.status;
    R.phases['4-regions-partial'] = res; out();
  }
  return res;
});

R.finished = new Date().toISOString();
out(); log('round 2 ends'); console.log('FINISHED');
