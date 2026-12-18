import { sf, Jar, save } from './lib.mjs';
import { C } from './coords.mjs';
const codes = process.argv.slice(2);
const jar = new Jar();
const home = await sf(jar, '/', { headers: { accept: 'text/html' } });
const st = JSON.parse(home.text.match(/window.__INITIAL_STATE__\s*=\s*(\{.*?\})\s*(;|<\/script>)/s)[1]);
const csrf = st.session.csrf.token, meta = st.session.metadata;
const H = { 'x-csrf-token': csrf, 'content-type': 'application/json; charset=utf-8', 'ecom-request-source': 'web', origin: 'https://www.compraonline.alcampo.es' };
const out = {};
for (const pc of codes) {
  const t = await sf(jar, '/api/ecomdeliverydestinations/v2/temporary-delivery-destinations', { method: 'POST', headers: H, body: JSON.stringify({ visitorId: meta.visitorId, postalCode: pc, latitude: C[pc][0], longitude: C[pc][1], formattedAddress: '' }) });
  if (t.status !== 200) { console.log(pc, 'temp', t.status, t.waf, t.text.slice(0, 300)); out[pc] = { temp: t.status, body: t.text.slice(0, 500) }; if (t.waf) break; continue; }
  const id = JSON.parse(t.text);
  const a = await sf(jar, `/api/ecomdeliverydestinations/v4/delivery-addresses/${id}`, { headers: H });
  const j = a.status === 200 ? JSON.parse(a.text) : a.text;
  out[pc] = j;
  console.log(pc, a.status, j.deliverability, j.resolvedRegionId, (j.propositions || []).map(p => p.propositionType + ':' + p.regionId).join(' '));
}
save('p7-regions.json', { default: meta, out });
