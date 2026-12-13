# Alcampo research, 2026-12-11

Can the harvester read Alcampo? The storefront is `https://www.compraonline.alcampo.es`, an Ocado
platform shop behind AWS WAF. `www.alcampo.es` only redirects there now (301 to `/compra-online/`,
then 302 to compraonline). No plan builds on this yet. Nothing here runs in CI.

Two passes on the same day, from a home connection, with plain Node `fetch` and a Chrome
`User-Agent`:

- **Pass 1** (14:37 to 14:52 UTC): 129 requests, some of them from a headless browser. It found the
  endpoints and met the WAF.
- **Pass 2** (15:07 to 17:08 UTC): 83 requests, plain fetch only, one at a time,
  never faster than one every 5 seconds, never with an `aws-waf-token` cookie. It settled the
  session, the regions, the EAN, the shop list and the steady rate.

Each fact below says **measured** (seen in an answer that day) or **inferred** (read from the site's
JavaScript, or a conclusion from measured facts). The scripts were written for one machine and
read and write a scratch folder by absolute path. They are a record of which request produced
which fact, not tools.

## Verdict

An adapter is feasible without a browser, but only slowly. Every read that matters works from
plain `fetch`: the category tree, the listings with prices, paging, the switch to another price
region, product detail, the batch product read and the list of shops with their price region.
The limit is the WAF. A client without an `aws-waf-token` was challenged after 8 to 17 requests
at any pace from 5 s to 15 s. At one request every 65 s it ran 24 requests clean, then the third
region `POST` of that run was challenged. A later run of 10 requests at 65 s, with two `POST`s,
was clean. Never solve the challenge. A walk must be budgeted at about one request a minute, with
few region switches per session: see "Rate and the WAF".

## Folders

| Folder | Holds |
| --- | --- |
| `scripts/` | `lib.mjs` (pass 1 helper), `tree.mjs` (tree statistics), `p4_page.mjs` (paging), `p7_regions.mjs` and `coords.mjs` (postal code to region), `lib2.mjs` (pass 2 helper: pace, budget, a 15 minute stop on any challenge), `p9_round2.mjs` (pass 2, first attempt), `p12_round2d.mjs` (pass 2 at one request every 65 s), `p13_last.mjs` (the last run: two postal codes and the product page), `make_samples.mjs` (trims the raw answers into `data/`) |
| `data/` | the small samples, listed below |

## Data

| File | What it is |
| --- | --- |
| `categories-excerpt.json` | `GET v1/categories`: the 28 roots without children, and one root (`OC16`) whole |
| `listing-trimmed.json` | `GET v6/product-pages` for `OC1701` (fruit), Vaguada, trimmed to 3 rows (a plain row, a catchweight row, a row on offer), every field name kept |
| `region-switch-08001.json` | the four calls of a region switch, the cookies the home page sets, and the fruit comparison Vaguada against Diagonal Mar |
| `regions.json` | the twelve postal codes of section 4, each resolved to a region |
| `bop-excerpt.json` | `GET v5/products/bop` for a store brand yogurt (EAN present) and a catchweight fruit (no EAN) |
| `v6-products-batch.json` | `PUT v6/products` with 3 product uuids |
| `collection-points.json` | the 293 click and collect points: 3 whole records, then every record in one line |
| `sitemap_index.xml`, `robots-compraonline.txt` | as served |

## What was not kept

The full listings (1 to 3.5 MB each), the home HTML (780 KB), the site's JavaScript bundle (2.3 MB,
`static/index-C-BxXHPX.js` that day), the product sitemap (16.6 MB), the cookie jars and the
request log. They were in the scratch folder of the session.

## 1. A session without a browser

**Measured.** `GET /` with `accept: text/html` (no cookie) answers 200 and sets four cookies, and
no `aws-waf-token`:

| Cookie | Attributes |
| --- | --- |
| `VISITORID` | `Max-Age=3600`, `HttpOnly`, `Secure` |
| `global_sid` | session cookie, `HttpOnly`, `Secure` |
| `AWSALB`, `AWSALBCORS` | load balancer stickiness, `Max-Age=604800` |

The HTML carries `window.__INITIAL_STATE__`. `session.csrf.token` is the CSRF token, and
`session.metadata` holds `visitorId`, `regionId` (uuid), `retailerRegionId` (`"5"`), `regionName`
(`"Vaguada"`), `bannerBusinessModel` (`"CENTRALIZED"`). A new session is always Vaguada, postal code
28029. The token did not change after a region switch.

**Measured (pass 1).** A fresh jar whose first request was a listing also got cookies from that
answer, and its page 2 then answered 200. The HTML is needed only for the CSRF token, which every
`PUT` and `POST` needs.

Which request needs what (measured):

| Request | Needs |
| --- | --- |
| `GET v1/categories`, `GET v6/product-pages` page 1, `GET v5/products/bop` | nothing: no cookie, no CSRF |
| `GET v6/product-pages` with `pageToken` | `VISITORID` **or** `global_sid`. Either alone answers 200. None, or only `AWSALB` and `AWSALBCORS`, answers `400 CC-001` |
| `POST temporary-delivery-destinations`, `PUT sessions/active`, `PUT v6/products`, `GET v4/delivery-addresses...` | the cookies plus `x-csrf-token`, `visitor-id`, `ecom-request-source: web`, `content-type: application/json`, `origin`. Without cookies and CSRF, `PUT v6/products` answers a plain `403` with no WAF header. The smallest header set was not tested |

### Paging

**Measured.** `maxPageSize=300&maxProductsToDecorate=300` is honoured. Page 1 carries
`includeAdditionalPageInfo=true` and `metadata.nextPageToken`. Page 2 is the same request with
`pageToken=<token>` and `includeAdditionalPageInfo=false`, and its answer has no next token when the
listing ends. A token was still valid 15 minutes later, and it answered identically each of the
four times it was sent. `OC1601` (yogurts): page 1 300 rows, page 2 84 rows, 380 distinct.

## 2. Rate and the WAF

**Measured.** Every challenge was `202` with an empty body and `x-amzn-waf-action: challenge`. In pass 2,
traffic stopped for 15 minutes after each one, and the next request always passed.

| Challenge at (UTC) | Pace | Requests before it | In the last 1 / 5 / 15 min | On |
| --- | --- | --- | --- | --- |
| 14:41:25 (pass 1) | bursts, browser traffic too | about 20 a minute | | listing |
| 14:51:46 (pass 1) | 1.5 s | | | `POST temporary-delivery-destinations` |
| 15:07:37 | 5.2 s | 8 | 8 / 8 / 8 | listing, page 2 |
| 15:24:37 | 8 s | 15 | 8 / 15 / 15 | `POST temporary-delivery-destinations` |
| 15:44:02 | 15 s | 17 | 4 / 17 / 17 | `POST temporary-delivery-destinations` |
| 16:01:18 | 15 s | 8 | 4 / 8 / 8 | `GET v5/products/bop` |
| 16:42:35 | 65 s | 25 (24 clean) | 1 / 5 / 14 | `POST temporary-delivery-destinations`, the third of the run |
| none | 65 s | 10, two of them `POST` | at most 1 / 5 / 10 | the last run, 16:58 to 17:08 |

Pass 1 also measured that a headless Chromium got `405` with `x-amzn-waf-action: captcha` on the
product endpoints, and that a plain fetch that carried the browser's `aws-waf-token` cookie got the
same captcha while the same request without the cookie answered 200. So a token taken from a
browser makes things worse, not better.

**Inferred.** Two things seem to trigger it, and neither is proven:

- **Volume without a token.** At 5 s to 15 s the challenge came after 8 to 17 requests of any
  kind. That fits AWS WAF Bot Control's targeted rule for clients that send no token
  (`TGT_VolumetricIpTokenAbsent`: 5 or more token-less requests from one IP in 5 minutes), with
  the few seconds of lag AWS aggregates with. It counts per IP, not per session: pass 2 changed
  sessions between runs and was challenged just as fast. But the 65 s run had 5 requests in each
  5 minutes and stayed clean for 24 requests, so the threshold is not exactly 5.
- **The region `POST`.** 4 of the 7 challenges of the day landed on
  `POST temporary-delivery-destinations`, each time on the 3rd or 4th `POST` of a run, at 1.5 s,
  8 s, 15 s and 65 s alike. The last run sent two `POST`s and was clean. So a run that switches
  regions should switch at most twice per session and per 15 minutes.

The 15 minute stop was always enough. Pass 1 saw one clear within about 9 minutes.

Consequence for an adapter (**inferred**): one request a minute is 60 an hour. A full walk of
the 330 categories is at least 330 listings plus the pages above 300 rows (100 categories have
more than 300 products), so about 7 hours for one region, before any product detail. The listing
and the batch read carry the price, so a walk needs no product page. Reading 82 regions that way
is out of reach. A walk of one or a few chosen regions is not.

## 3. EAN

**Measured.** `GET /api/webproductpagews/v5/products/bop?retailerProductId=<id>` answers 200 from a
plain fetch with no cookie. The body is `{ product, bopData, bopPromotions, similarProducts,
relatedProducts, detailedImages }`. `product` is the listing row. `bopData.fields` is a list of
`{ title, content }`: `brand`, then for packaged food `storageAndUsage`, `ingredients`, `features`,
`preparationAndUsage`, `nutritionalData`, the last three as HTML tables.

The EAN, when present, is a row of the `features` table: `<td>EAN</td><td>8420756009294</td>`. There
is no EAN field anywhere else in the answer, and none in the listing row.

| retailerProductId | Kind | EAN |
| --- | --- | --- |
| 54578 | store brand yogurt (PRODUCTO ALCAMPO) | 8420756009294 |
| 52341 | branded yogurt (LA LECHERA) | 8435257004471 |
| 50449 | store brand drinking yogurt | none: the `features` table has no EAN row |
| 474129, 474430 | branded yogurt (YAOS) | none: no `features` field at all |
| 55452, 56091, 76074 | fresh fruit, two of them catchweight | none |
| 11317, 766535 | fresh fruit in a pack | none |

So 2 of 10 on 2026-12-11, and 2 of 5 packaged products. Section 8 read more branded products
on 2026-12-13 and found 7 of 10 with an EAN, so the first sample understated it. The EAN is still
not on every product. A product is keyed
by `retailerProductId` (a number as a string) and `productId` (a uuid).

**Measured.** The sitemap index lists six files: categories, collections, two of products,
promotions and recipes. `sitemap-products-part1.xml` is 16.6 MB with 50,000 product URLs of the
shape `/products/<slug>/<retailerProductId>`. Part 2 was not fetched. A product page with an
unaccented slug answers 301 to the accented slug (percent encoded). The accented URL answers 200
with 622 KB of HTML. Its one JSON-LD block is a schema.org `Product` with `sku` (the
`retailerProductId`), `name`, `image`, `brand`, `size` and an `Offer` (`price`, `priceCurrency`,
`availability`), and **no `gtin13`** or other GTIN. The page carries the EAN only inside the same
`features` table the bop answer has. A product page adds nothing to the bop read.

## 4. Regions and prices

**Measured.** The anonymous region switch:

1. `POST /api/ecomdeliverydestinations/v2/temporary-delivery-destinations` with
   `{ visitorId, postalCode, latitude, longitude, formattedAddress: "" }`. The answer is the new
   destination's id as a JSON string. Without coordinates the related `PUT v2/deliverability`
   answers `400 INVALID_COORDINATES`. The `PUT deliverability` step is not needed.
2. `GET /api/ecomdeliverydestinations/v4/delivery-addresses/<id>`: `deliverability`,
   `deliveryType` (`BRANDED_VAN`), `resolvedRegionId` (uuid) and `propositions[].regionId`.
3. `PUT /api/customersessions/v2/sessions/active` with `{ deliveryDestinationId, regionId }`
   answers 200 `{ cartId, regionId, type: "FIRST_CHECKOUT", deliveryDestinationId }`.
4. From then on every listing of the session is in the new region, and the home HTML's
   `session.metadata` names it: `retailerRegionId` `"43"`, `regionName` `"Diagonal Mar"` for 08001.

The region name and `retailerRegionId` appear only in the home HTML after a switch. The address
answer has only the uuid.

| Postal code | How | Deliverability | `retailerRegionId` | Region name | Nearest click and collect point |
| --- | --- | --- | --- | --- | --- |
| 28029 | measured, the default session | | 5 | Vaguada | Vaguada Hipermercado, 0.7 km |
| 28001 | measured | `DELIVERABLE` | 11 | Moratalaz | Lagasca Supermercado, 0.2 km |
| 08001 | measured | `DELIVERABLE` | 43 | Diagonal Mar | Diagonal Mar Hipermercado, 5.0 km |
| 41001 | measured | `DELIVERABLE` | 16 | Sevilla | Sevilla Hipermercado, 3.4 km |
| 35001 | measured | `DELIVERABLE` | 32 | Telde | Telde Hipermercado, 10.2 km |
| 44200 | measured | **`NOT_DELIVERABLE`** | 5 | Vaguada | Calatayud Supermercado, 55.9 km |
| 46001 | inferred | | | Alboraya | Alboraya Hipermercado, 6.0 km |
| 50001 | inferred | | | Utebo | Cesáreo Alierta Supermercado, 0.5 km |
| 15001 | inferred | | | A Coruña | A Coruña Hipermercado, 4.6 km |
| 33001 | inferred | | | Nalón | Gil de Jaz Supermercado, 0.4 km |
| 07001 | inferred | | | Palma de Mallorca | Palma de Mallorca Hipermercado, 6.9 km |
| 48001 | inferred | | | Munguía | Arrankudiaga Supermercado, 12.2 km |
| 29001 | inferred | | | Marbella | Higuerón Supermercado Taquillas, 21.2 km |

The inferred rows were not sent, because each run's 3rd or 4th region `POST` was challenged. Their
region is the `resolvedRegionId` of the nearest click and collect point (section 5), and the name
is that region's hypermarket. That rule matched all five measured served codes, uuid and name,
so it is a fair guess, not a fact. It is weakest where the nearest point is far: 48001 (12 km)
and 29001 (21 km, a locker).

**Measured trap.** An unserved code does not answer null. 44200 (Calamocha, Teruel) answered
`NOT_DELIVERABLE` with `resolvedRegionId` set to the default Vaguada uuid, and
`PUT sessions/active` accepted it. An adapter must read `deliverability` and not trust the
region alone. Pass 1 also resolved 28001 to the same uuid as pass 2.

### One category in several regions

`OC1701` (Frutas), one page each, **measured**:

| | Vaguada (5) | Diagonal Mar (43) | Sevilla (16) |
| --- | --- | --- | --- |
| rows paged out | 133 | 161 | 159 |
| `productCount` printed | 220 | 213 | 210 |
| rows `available: false` | 5 | 23 | 63 |

| Pair | Rows in common | Price differs | Availability differs |
| --- | --- | --- | --- |
| Vaguada and Diagonal Mar | 117 | 89 | 6 |
| Vaguada and Sevilla | 115 | 78 | 38 |
| Diagonal Mar and Sevilla | 135 | 104 | 45 |

111 rows are in all three, and only 21 of them have one price in all three. 197 distinct products
appear across the three. Examples (Vaguada / Diagonal Mar / Sevilla): Melón galia 3.35 / 2.99 /
1.55, Banana al peso 1.34 / 1.45 / 1.30, ZESPRI Kiwi Sungold 600 g 4.29 / 4.29 / 4.99.

**Measured.** In Vaguada against Diagonal Mar the price moved in both directions: 29 rows dearer in
Barcelona, 60 cheaper, median change minus 5 %, extremes minus 53 % and plus 95 % (a 3 kg bag of
juice oranges, 2.85 against 5.55). Unit prices move with the price. Prices are per region, and the
assortment is too: a listing of one region is not the catalog.

## 5. Shop list

**Measured.** `GET /api/ecomdeliverydestinations/v4/delivery-addresses?deliveryMethod=CUSTOMER_COLLECTION`
(anonymous session, CSRF and cookies) answers 200 with 293 records, 210 KB. Every record has
`deliveryDestinationId`, `addressId`, `formattedAddress`, `name`, `coordinates { latitude,
longitude }`, `timeZoneId`, `deliverability`, `deliveryType` (`C_N_C`), `deliveryMethod`,
`resolvedRegionId`, `countryCode`, `postalCode`, `collectionPointType` and `propositions`.

- 285 are `SERVICED`, 8 are `LOCKER`. By name: 64 `Hipermercado`, 221 `Supermercado`, 2 `Gasolinera`,
  6 others (lockers, `Taquillas`).
- **Each record names its price region**: `resolvedRegionId`, equal to its proposition's `regionId`
  in all 293. 82 distinct regions. Utebo's region (Zaragoza) holds 51 points, Moratalaz's (central Madrid) 27, and 48
  regions hold one point each.
- The Vaguada region holds `Vaguada Hipermercado` and seven supermarkets. Diagonal Mar's holds
  `Diagonal Mar Hipermercado` and two supermarkets. **Inferred:** a region is named after its
  hypermarket, the store that fulfils it, but the record does not carry `retailerRegionId` or the
  name. Only a session switch reads them.
- No opening hours, no phone, no shop code other than the uuids.

**Measured.** `/content/tiendas` answers 200 with 525 KB of HTML, but its server state holds no
shop: no coordinates, no postal codes, no hours. **Inferred:** its content loads in the browser.
The sitemap index lists no shop file.

So the collection list is the machine readable shop list. It covers the shops that offer click
and collect, which is not proven to be every shop.

## 6. Batch product read

**Measured.** `PUT /api/webproductpagews/v6/products` with a JSON array of `productId` uuids, with
cookies and CSRF, answers 200 `{ products, missedPromotions, restrictedGroups }`. Each product has
the listing row's fields: `price`, `unitPrice`, `available`, `promotions`, `type`, `catchweight`
for weighed rows, and the rest. So prices of known products can be refreshed by uuid, in the
session's region. Without cookies and CSRF it answers 403 with an empty body.

## 7. Smaller facts

**Measured** on `OC1601` and `OC1701`:

- **A listing row**: `productId`, `retailerProductId`, `type`, `name`, `brand`,
  `packSizeDescription`, `price { amount, currency }` (the amount a string), `unitPrice { price,
  unit, unitName }`, `available`, `promotions`, `iconAttributes`, `categoryPath` (names, up to four
  levels, for example `Frescos > Frutas > Tropicales y Exóticas > Granadas`), image fields and cart
  fields. `unitName` is `PER_1KG`, `PER_LITRE`, `PER_100G` or `EACH`.
- **Sold by weight**: `type: "CATCHWEIGHT"`, `packSizeDescription` a range (`"375g - 625g"`), a
  `catchweight` block with `minQuantity`, `typicalQuantity`, `maxQuantity` in grams, and the icon
  `Peso variable`. `price` is `unitPrice` times the typical weight, to the cent, in all 52
  catchweight rows of `OC1701`.
- **No strike or previous price.** No row carries a former price. An offer is a `promotions[]`
  entry: `type` `OFFER` (`"Producto en Folleto (01/12/26_14/12/26)"`, `"2ª unidad -50% (...)"`) or
  `LOYALTY` (`"Club Alcampo 25% dto acumulado en tu tarjeta"`). The dates exist only inside the
  description text. The bop answer adds `requiredProductQuantity`, `isMultiBuy` and
  `longDescription`.
- **`productCount` is larger than what pages out, and unavailable rows do not explain it.**
  `OC1701` says 220 and pages out 133 rows in Vaguada, 213 and 161 in Diagonal Mar. `OC1601` says
  474 and pages out 384 rows (380 distinct: the `featured` group repeats 4). Unavailable rows are
  inside the pages (5 in Vaguada fruit, 23 in Diagonal Mar fruit), not missing from them.
  **Inferred:** the count covers products not ranged in the session's region.
- **Repeats between siblings**: 12 of the 238 rows of page 1 of `OC1702` (vegetables) are also in
  `OC1701` (fruit), for example avocados and mangos.
- **The tree**: `v1/categories` returns 2 levels, 28 roots and 330 children, each with
  `retailerCategoryId`, uuid `categoryId`, `productCount` and `breadcrumbs`. 100 children hold more
  than 300 products, 19 more than 1,000. The children's counts sum to 103,532, because promotion
  and leaflet categories repeat products. Levels 3 and 4 appear only in a listing's
  `additionalPageInfo.categories` (for `OC1701`, 14 children such as `OC170101`).
- **robots.txt** allows `*` everywhere except the basket, delivery, checkout and login paths, and
  sorted duplicates (`sortBy=`).

### Terms

**Measured.** `/content/aviso-legal`, clause 6.5, says the user may not copy, distribute or create
products or services derived from the information obtained, and that only viewing and loading for
personal, non commercial use is allowed. It authorizes only "la visualización y carga
para el uso personal y no comercial del Usuario". No clause names robots,
scraping or automated access. `/content/condiciones-legales` holds no such clause either.

## 8. From the staging cluster, 2026-12-13

**Measured.** Four plain Node scripts were piped to `node -` inside the harvester pod of the
staging cluster, so the requests left from the address an adapter in a cluster would use. They
wrote nothing in the pod and were deleted after the day. 36 requests in all, Chrome User-Agent,
no `aws-waf-token`.

Every endpoint answered 200: the category tree (28 roots, 330 children), `GET /` (cookies
`VISITORID`, `global_sid`, `AWSALB`, `AWSALBCORS`, a CSRF token, region 5 Vaguada), page 1 of a
listing (300 rows), its `pageToken` page with the cookies (83 rows) and `bop`.

| Start (UTC) | Silence before | Pace | Clean requests | Challenged on |
| --- | --- | --- | --- | --- |
| 12:54 | first request of the day | 10 s | 8 | `bop`, request 9 |
| 14:56 | 2 hours | 65 s | 6 | `bop`, request 7 |
| 15:17 | 15 min | 90 s | 5 | `bop`, request 6 of that stretch |
| 15:41 | 16 min | 65 s | 7 (the tree and 6 listings) | listing |
| 16:06 | 16 min | 150 s | 4 | listing, request 5 |

One request sent 39 seconds after a challenge was challenged too.

**Inferred.** From this address the wall does not count a rate. It allows a small number of
requests without a token after a silence, 4 to 8, and a pace of 150 s did no better than 10 s.
That is about 20 requests an hour. The home address two days earlier held 24 requests at 65 s,
so the two addresses are not treated alike. A pace of one request every 5 minutes or slower was
not tried, and neither was a silence longer than 16 minutes between stretches.

### EAN on branded products

**Measured.** `bop` reads from the pod, dairy category `OC1601`, one product per brand:

| retailerProductId | Brand | EAN |
| --- | --- | --- |
| 54578 | PRODUCTO ALCAMPO (store brand) | 8420756009294 |
| 52341 | LA LECHERA | 8435257004471 |
| 900023 | ACTIMEL | 8410500030742 |
| 52469 | NESTLÉ | 8410100058399 |
| 52484 | SOJASUN | 3273227482356 |
| 52416 | DANONE | 8410500001360 |
| 51730 | LARSA | 8411024410133 |
| 89548 | OIKOS | 8410500021870 |
| 474129, 474430 | YAOS | none |
| 91400 | ACTIVIA | none |

So 7 of 10 branded products carry an EAN, all in one category. No other category was read.
