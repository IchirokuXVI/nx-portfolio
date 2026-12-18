// Round 2e, 2026-12-11: the last small run. Two postal codes measured live (a rural one and the
// Canaries), at most two POSTs, one request every 65 s, and the product page after its 301.
import { sf, pf, Jar, save, state, safe, sleep, log } from './lib2.mjs';
const START_AFTER = Date.parse('2026-12-11T16:58:00Z');
while (Date.now() < START_AFTER) await sleep(5000);
log('round 2e starts');
const R = {}; const out = () => save('r2e-results.json', R);
const jar = new Jar();
const home = await sf(jar, '/', { accept: 'text/html,application/xhtml+xml' });
let st = state(home.text); let csrf = st.session.csrf.token; const meta = st.session.metadata;
const H = () => ({ 'x-csrf-token': csrf, 'content-type': 'application/json; charset=utf-8', 'ecom-request-source': 'web', 'visitor-id': meta.visitorId, origin: 'https://www.compraonline.alcampo.es' });
const p = await pf('/products/auchan-yogur-desnatado-sin-az%C3%BAcares-a%C3%B1adidos-sabor-a-fresa-4-x-125-g-producto-alcampo/54578', { accept: 'text/html,application/xhtml+xml' });
save('r2-product-54578.html', p.text);
R.productPage = { status: p.status, bytes: p.text.length, ldjson: (p.text.match(/<script[^>]*application\/ld\+json[^>]*>[\s\S]*?<\/script>/g) || []).map((s) => s.slice(0, 3000)),
  gtin: (p.text.match(/.{80}gtin.{80}/gi) || []).slice(0, 5), ean: (p.text.match(/.{60}8420756009294.{60}/g) || []).slice(0, 5) };
out();
for (const [pc, lat, lon] of [['44200', 40.918, -1.297], ['35001', 28.099, -15.417]]) {
  const t = await sf(jar, '/api/ecomdeliverydestinations/v2/temporary-delivery-destinations', { method: 'POST', headers: H(), body: JSON.stringify({ visitorId: meta.visitorId, postalCode: pc, latitude: lat, longitude: lon, formattedAddress: '' }) });
  R[pc] = { tempStatus: t.status, temp: safe(t.text) }; out();
  if (t.status !== 200) continue;
  const a = await sf(jar, `/api/ecomdeliverydestinations/v4/delivery-addresses/${safe(t.text)}`, { headers: H() });
  R[pc].address = safe(a.text); out();
  const rid = R[pc].address?.resolvedRegionId; if (!rid) continue;
  const s = await sf(jar, '/api/customersessions/v2/sessions/active', { method: 'PUT', headers: H(), body: JSON.stringify({ deliveryDestinationId: safe(t.text), regionId: rid }) });
  R[pc].put = { status: s.status, body: safe(s.text) }; out();
  const h = await sf(jar, '/', { accept: 'text/html,application/xhtml+xml' });
  const m = state(h.text)?.session?.metadata; R[pc].meta = m && { regionId: m.regionId, retailerRegionId: m.retailerRegionId, regionName: m.regionName }; out();
}
log('round 2e ends'); console.log('FINISHED');
