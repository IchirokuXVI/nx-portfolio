// Round 2 fetch helper: one request at a time, at most one every PACE ms (5200 by default),
// a hard budget, and a 15 minute stop on any WAF challenge or captcha.
import fs from 'node:fs';
export const DIR = 'C:/Users/Ichi/AppData/Local/Temp/claude/s/717446067146/scratchpad/alcampo/';
export const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';
export const ORIGIN = 'https://www.compraonline.alcampo.es';
const CNT = DIR + 'count2.json';
const BUDGET = 300;
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export function log(line) { fs.appendFileSync(DIR + 'requests.log', new Date().toISOString() + ' R2 ' + line + '\n'); }
export function save(name, data) { fs.writeFileSync(DIR + 'raw/' + name, typeof data === 'string' ? data : JSON.stringify(data, null, 2)); }
function count() { return fs.existsSync(CNT) ? JSON.parse(fs.readFileSync(CNT)).n : 0; }
function bump() { const n = count() + 1; fs.writeFileSync(CNT, JSON.stringify({ n })); return n; }
const times = [];
let pace = +(process.env.PACE || 5200);
let last = 0;
export const wafEvents = [];
export async function pf(url, { headers = {}, method = 'GET', body, cookie, accept = 'application/json; charset=utf-8' } = {}, retried = false) {
  if (count() >= BUDGET) throw new Error('BUDGET');
  const w = last + pace - Date.now(); if (w > 0) await sleep(w);
  const n = bump();
  const t0 = Date.now(); last = t0; times.push(t0);
  const h = { 'user-agent': UA, accept, 'accept-language': 'es-ES,es;q=0.9', ...headers };
  if (cookie) h.cookie = cookie;
  let r, text;
  try {
    r = await fetch(url.startsWith('http') ? url : ORIGIN + url, { method, headers: h, body, redirect: 'manual' });
    text = await r.text();
  } catch (e) { log(`#${n} ${method} ${url} -> ERR ${e.message}`); return { status: 0, text: '', headers: new Headers(), waf: null, n }; }
  const waf = r.headers.get('x-amzn-waf-action');
  log(`#${n} ${method} ${url} -> ${r.status} ${text.length}B ${Date.now() - t0}ms waf=${waf} pace=${pace}`);
  if (waf || r.status === 202 || r.status === 405) {
    const now = Date.now();
    const ev = { at: new Date(now).toISOString(), url, status: r.status, waf, n,
      last1: times.filter((t) => now - t <= 60e3).length, last5: times.filter((t) => now - t <= 300e3).length, last15: times.filter((t) => now - t <= 900e3).length };
    wafEvents.push(ev); log('WAF ' + JSON.stringify(ev)); console.log('WAF', ev);
    save('r2-waf-events.json', wafEvents);
    await sleep(15 * 60e3); pace = Math.round(Math.max(pace, 8000) * 1.5); last = Date.now();
    if (!retried) return pf(url, { headers, method, body, cookie, accept }, true);
  }
  return { status: r.status, text, headers: r.headers, waf, n };
}
export class Jar { constructor() { this.c = new Map(); this.seen = []; }
  take(headers, tag) { for (const sc of headers.getSetCookie?.() || []) { const [kv, ...attrs] = sc.split(';'); const i = kv.indexOf('='); const k = kv.slice(0, i).trim(); this.c.set(k, kv.slice(i + 1)); this.seen.push({ tag, name: k, attrs: attrs.map((a) => a.trim()).filter((a) => !/^expires/i.test(a)).join('; ') }); } }
  header(only) { return [...this.c].filter(([k]) => !only || only.includes(k)).map(([k, v]) => k + '=' + v).join('; '); } }
export async function sf(jar, url, opts = {}, tag = url) { const r = await pf(url, { ...opts, cookie: jar.header() || undefined }); jar.take(r.headers, tag); return r; }
export function state(html) { const m = html.match(/window.__INITIAL_STATE__\s*=\s*(\{.*?\})\s*(;|<\/script>)/s); return m ? JSON.parse(m[1]) : null; }
export function listingUrl(cat, token) {
  const q = new URLSearchParams({ maxProductsToDecorate: 300, maxPageSize: 300, includeAdditionalPageInfo: String(!token), ...(token ? { pageToken: token } : {}), retailerCategoryId: cat });
  q.append('tag', 'web'); q.append('tag', 'category-item');
  return `/api/webproductpagews/v6/product-pages?${q}`;
}
export const rows = (j) => j.productGroups.flatMap((g) => g.decoratedProducts.map((p) => ({ ...p, _group: g.type })));
export function safe(t) { try { return JSON.parse(t); } catch { return t; } }
