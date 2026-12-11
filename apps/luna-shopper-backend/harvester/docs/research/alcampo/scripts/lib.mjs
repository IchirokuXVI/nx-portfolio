import fs from 'node:fs';
const DIR = 'C:/Users/Ichi/AppData/Local/Temp/claude/s/717446067146/scratchpad/alcampo/';
export const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';
export const ORIGIN = 'https://www.compraonline.alcampo.es';
const CNT = DIR + 'count.json';
export function bump(n = 1) { const c = fs.existsSync(CNT) ? JSON.parse(fs.readFileSync(CNT)) : { n: 0 }; c.n += n; fs.writeFileSync(CNT, JSON.stringify(c)); return c.n; }
export function log(line) { fs.appendFileSync(DIR + 'requests.log', new Date().toISOString() + ' ' + line + '\n'); }
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let last = 0;
export async function pace(ms = +(process.env.PACE || 600)) { const w = last + ms - Date.now(); if (w > 0) await sleep(w); last = Date.now(); }
export function save(name, data) { fs.writeFileSync(DIR + 'raw/' + name, typeof data === 'string' ? data : JSON.stringify(data, null, 2)); }
export async function pf(url, { headers = {}, method = 'GET', body, cookie } = {}) {
  await pace();
  const total = bump();
  const t0 = Date.now();
  const h = { 'user-agent': UA, accept: 'application/json; charset=utf-8', 'accept-language': 'es-ES,es;q=0.9', ...headers };
  if (cookie) h.cookie = cookie;
  const r = await fetch(url.startsWith('http') ? url : ORIGIN + url, { method, headers: h, body, redirect: 'manual' });
  const text = await r.text();
  const ms = Date.now() - t0;
  const waf = r.headers.get('x-amzn-waf-action');
  log(`#${total} ${method} ${url} -> ${r.status} ${text.length}B ${ms}ms waf=${waf}`);
  return { status: r.status, text, headers: r.headers, ms, waf, total };
}
export class Jar { constructor(){ this.c = new Map(); }
  take(headers){ for (const sc of headers.getSetCookie?.() || []) { const [kv] = sc.split(';'); const i = kv.indexOf('='); this.c.set(kv.slice(0,i).trim(), kv.slice(i+1)); } }
  get header(){ return [...this.c].map(([k,v])=>k+'='+v).join('; '); } }
export async function sf(jar, url, opts = {}) { const r = await pf(url, { ...opts, cookie: jar.header || undefined }); jar.take(r.headers); return r; }
