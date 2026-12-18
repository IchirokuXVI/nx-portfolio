// Trims raw captures into the small samples kept under docs/research/alcampo/data.
import fs from 'node:fs';
const RAW = 'C:/Users/Ichi/AppData/Local/Temp/claude/s/717446067146/scratchpad/alcampo/raw/';
const D = 'D:/Projects/nx-portfolio/.claude/worktrees/alcampo-harvester-analysis-22e6a3/apps/luna-shopper-backend/harvester/docs/research/alcampo/data/';
const rd = (f) => JSON.parse(fs.readFileSync(RAW + f, 'utf8'));
const w = (f, o) => { fs.writeFileSync(D + f, JSON.stringify(o, null, 1)); console.log(f, fs.statSync(D + f).size); };
const trimImg = (p) => { const q = structuredClone(p); for (const k of ['image']) if (q[k]) { q[k].fopSrcset = '[srcset trimmed]'; q[k].bopSrcset = '[srcset trimmed]'; }
  if (Array.isArray(q.images)) q.images = q.images.slice(0, 1).map((i) => ({ ...i, fopSrcset: '[srcset trimmed]', bopSrcset: '[srcset trimmed]' })); if (Array.isArray(q.imagePaths)) q.imagePaths = q.imagePaths.slice(0, 1); if (Array.isArray(q.imageIds)) q.imageIds = q.imageIds.slice(0, 1); return q; };

// listing trimmed to 3 products, every field kept
const L = rd(process.argv[2] || 'r2-OC1701-default-p0.json');
const all = L.productGroups.flatMap((g) => g.decoratedProducts);
const weight = all.find((p) => p.unitPrice?.unitName === 'PER_1KG' && /aprox|kg/i.test(p.packSizeDescription || ''));
const promo = all.find((p) => (p.promotions || []).length);
const keep = [...new Set([all[0], weight, promo].filter(Boolean))].slice(0, 3);
const t = structuredClone(L);
let left = keep.map((p) => p.productId);
t.productGroups = t.productGroups.map((g) => ({ ...g, decoratedProducts: g.decoratedProducts.filter((p) => left.includes(p.productId)).map(trimImg), otherProductIds: g.otherProductIds.slice(0, 3) }));
t._note = `GET v6/product-pages retailerCategoryId=${L.additionalPageInfo?.currentCategory?.retailerCategoryId}, 2026-12-11, default session (Vaguada). ${all.length} rows trimmed to ${keep.length}; image srcsets trimmed. Every field name kept.`;
w('listing-trimmed.json', t);
