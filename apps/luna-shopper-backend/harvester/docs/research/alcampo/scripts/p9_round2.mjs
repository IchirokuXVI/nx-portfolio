// Round 2, 2026-12-11. Plain Node fetch only, one request every 5.2 s, no aws-waf-token ever.
import { sf, pf, Jar, save, state, listingUrl, rows, safe, sleep, log } from './lib2.mjs';
const START_AFTER = Date.parse(process.env.START_AFTER || '2026-12-11T15:07:00Z');
const C = { '28001': [40.4256, -3.6838], '08001': [41.3809, 2.17], '41001': [37.39, -5.996], '46001': [39.474, -0.378], '50001': [41.651, -0.88],
  '15001': [43.37, -8.399], '33001': [43.363, -5.849], '35001': [28.099, -15.417], '07001': [39.571, 2.65], '48001': [43.259, -2.923], '29001': [36.719, -4.421], '44200': [40.918, -1.297] };
const R = { started: null, phases: {} };
const out = () => save('r2-results.json', R);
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
// Vaguada listings: OC1701 (fruit, compare base) and OC1601 two pages (paging test)
let base = {};
await ph('1b-listings-default', async () => {
  const res = {};
  for (const cat of ['OC1701', 'OC1601']) {
    const r = await sf(jar, listingUrl(cat), {}, 'listing ' + cat);
    if (r.status !== 200) { res[cat] = { status: r.status, body: r.text.slice(0, 300) }; continue; }
    const j = JSON.parse(r.text); save(`r2-${cat}-default-p0.json`, r.text);
    base[cat] = j;
    res[cat] = { status: 200, rows: rows(j).length, productCount: j.additionalPageInfo?.currentCategory?.productCount, next: j.metadata?.nextPageToken || null };
  }
  res.cookieNames = [...jar.c.keys()];
  return res;
});
await ph('1c-paging', async () => {
  const tok = base.OC1601?.metadata?.nextPageToken; if (!tok) return { skipped: 'no token' };
  const url = listingUrl('OC1601', tok); const res = {};
  const variants = { all: null, none: [], VISITORID: ['VISITORID'], global_sid: ['global_sid'], AWSALB: ['AWSALB', 'AWSALBCORS'], allAgain: null };
  for (const [k, only] of Object.entries(variants)) {
    const cookie = only === null ? jar.header() : jar.header(only);
    const r = await pf(url, { cookie: cookie || undefined });
    let info = { status: r.status, sentCookies: cookie ? cookie.split('; ').map((c) => c.split('=')[0]) : [] };
    if (r.status === 200) { const j = JSON.parse(r.text); const rs = rows(j); info.rows = rs.length; info.next = j.metadata?.nextPageToken || null;
      const p0 = new Set(rows(base.OC1601).map((p) => p.productId)); info.overlapWithPage0 = rs.filter((p) => p.productId.length && p0.has(p.productId)).length;
      info.distinctAcross = new Set([...p0, ...rs.map((p) => p.productId)]).size; info.availableFalse = rs.filter((p) => !p.available).length;
      if (k === 'all') save('r2-OC1601-default-p1.json', r.text); }
    else info.body = r.text.slice(0, 300);
    res[k] = info;
  }
  return res;
});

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
  const g = await sf(jar, '/api/customersessions/v2/sessions/active', { headers: H() });
  return { put: { status: p.status, body: safe(p.text) }, get: { status: g.status, body: safe(g.text) } };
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
await ph('2-switch-08001', async () => {
  const res = { resolve: await resolve('08001') };
  const b = res.resolve.body; if (!b?.resolvedRegionId) return res;
  regionIds['08001'] = b.resolvedRegionId;
  res.switch = await switchTo(res.resolve.id, b.resolvedRegionId);
  const l = await sf(jar, listingUrl('OC1701'), {}, 'listing after switch');
  res.listingStatus = l.status;
  if (l.status === 200) { const j = JSON.parse(l.text); save('r2-OC1701-08001-p0.json', l.text); regionListings['08001'] = j; res.compareWithDefault = compare(base.OC1701, j); }
  // does the HTML now name the region?
  const h = await sf(jar, '/', { accept: 'text/html,application/xhtml+xml' }, 'home after switch');
  const s2 = state(h.text); res.htmlMeta = s2?.session?.metadata; res.csrfChanged = s2?.session?.csrf?.token !== csrf;
  if (s2?.session?.csrf?.token) csrf = s2.session.csrf.token;
  return res;
});

await ph('4-regions', async () => {
  const res = {}; const seen = new Set(['08001']);
  for (const pc of Object.keys(C)) {
    if (pc === '08001') continue;
    const r = await resolve(pc); res[pc] = { resolve: r };
    const rid = r.body?.resolvedRegionId; if (!rid) continue;
    regionIds[pc] = rid;
    if ([...seen].some((q) => regionIds[q] === rid)) { res[pc].sameRegionAs = [...seen].filter((q) => regionIds[q] === rid); continue; }
    seen.add(pc);
    res[pc].switch = await switchTo(r.id, rid);
    const h = await sf(jar, '/', { accept: 'text/html,application/xhtml+xml' }, 'home ' + pc);
    const s2 = state(h.text); const m = s2?.session?.metadata; res[pc].meta = m && { regionId: m.regionId, retailerRegionId: m.retailerRegionId, regionName: m.regionName };
    if (s2?.session?.csrf?.token) csrf = s2.session.csrf.token;
    const l = await sf(jar, listingUrl('OC1701'), {}, 'listing ' + pc);
    if (l.status === 200) { const j = JSON.parse(l.text); regionListings[pc] = j; res[pc].compareWithDefault = compare(base.OC1701, j); if (['41001', '35001'].includes(pc)) save(`r2-OC1701-${pc}-p0.json`, l.text); }
    else res[pc].listingStatus = l.status;
  }
  return res;
});

// back to the default region for the rest (not needed for reads below, they are by id)
// ---------- 3. EAN ----------
await ph('3-ean', async () => {
  const pick = [];
  const fruit = rows(base.OC1701 || { productGroups: [] }), yog = rows(base.OC1601 || { productGroups: [] });
  const weight = fruit.filter((p) => /aprox|granel|kg|pieza|unidad/i.test(p.packSizeDescription || '') ).slice(0, 4);
  pick.push(...weight, ...fruit.filter((p) => !weight.includes(p)).slice(0, 1));
  pick.push(...yog.filter((p) => /ALCAMPO|AUCHAN/i.test(p.brand || '')).slice(0, 2), ...yog.filter((p) => !/ALCAMPO|AUCHAN/i.test(p.brand || '')).slice(0, 3));
  const res = { picked: pick.map((p) => ({ id: p.retailerProductId, name: p.name, brand: p.brand, pack: p.packSizeDescription, unitName: p.unitPrice?.unitName })), bop: {} };
  let first = true;
  for (const p of pick) {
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
R.finished = new Date().toISOString();
out(); log('round 2 ends'); console.log('FINISHED');
