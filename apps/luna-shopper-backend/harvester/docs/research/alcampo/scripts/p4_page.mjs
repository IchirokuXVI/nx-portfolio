import { sf, Jar, save } from './lib.mjs';
const id = process.argv[2]; const size = +(process.argv[3] || 300); const maxPages = +(process.argv[4] || 10);
const jar = new Jar();
let token = null, ids = new Set(), page = 0, rows = 0;
do {
  const q = new URLSearchParams({ maxProductsToDecorate: size, maxPageSize: size, includeAdditionalPageInfo: String(!token), ...(token ? { pageToken: token } : {}), retailerCategoryId: id });
  q.append('tag', 'web'); q.append('tag', 'category-item');
  const r = await sf(jar, `/api/webproductpagews/v6/product-pages?${q}`);
  if (r.status !== 200) { console.log('stop', r.status, r.waf, r.text.slice(0, 200)); break; }
  const j = JSON.parse(r.text);
  const rs = j.productGroups.flatMap((g) => g.decoratedProducts);
  const other = j.productGroups.flatMap((g) => g.otherProductIds || []);
  rs.forEach((p) => ids.add(p.productId)); rows += rs.length;
  if (page === 0) save(`p4-${id}-0.json`, r.text);
  console.log('page', page, 'rows', rs.length, 'other', other.length, 'KB', (r.text.length/1024)|0, 'ms', r.ms, 'next', !!j.metadata?.nextPageToken, 'distinct', ids.size, 'groups', j.productGroups.map(g=>g.type).join());
  token = j.metadata?.nextPageToken; page++;
} while (token && page < maxPages);
console.log('total rows', rows, 'distinct', ids.size, 'cookies', [...jar.c.keys()].join());
