# 0291: Alcampo, an online price per region, read slowly

> Prerequisite reading: `0174` (DIA, the adapter this plan copies: a JSON chain that prices per
> fulfilment store, and the checklist of every place an adapter key is registered), `0108` (a walk
> given the scopes it walks, and availability per scope), `0215` (refusal policies and the pause
> of a run), `0219` and `0247` (the probe per chain), `0267` (a walk writes as it goes), `0268`
> (an entry carries every category path). In the code: `dia-catalog.runner.ts`,
> `dia-store-discovery.runner.ts`, `libs/luna-shopper/dia`, `refusal-policy.ts`,
> `probes/source-probe.runner.ts` and `ADAPTER_CAPABILITIES` in `harvest.messages.ts`.

Alcampo sells online at `https://www.compraonline.alcampo.es`, a storefront of the Ocado
platform. It has a JSON API that gives 300 whole products in one request and a shop list that
names the price region of each shop. It also has a bot wall that allows a client with no browser
about one request a minute. This plan builds the adapter on the API alone and at that pace.

Every number below was measured against the live site on 2026-12-11, in about 210 requests over
two probe sessions. The notes, the samples and the probe scripts are in
`apps/luna-shopper-backend/harvester/docs/research/alcampo/`. Read its `README.md` before you
write a parser: it marks each fact as measured or inferred.

## Brief for the agent

### Objective

Add the `alcampo-api` source: a framework free library `@portfolio/luna-shopper/alcampo`, a
`STORE_DISCOVERY` case that reads Alcampo's click and collect shops and links each one to its
price region, a `CATALOG_DISCOVERY` case that walks the online catalog once per region it is
given and writes the price, the unit price, the availability and the category paths of every
product, and a probe.

### Context

- **The API needs no browser, and a browser makes it worse.** Plain Node `fetch` with a Chrome
  User-Agent and no cookie reads the category tree, a listing page and the shop list. Headless
  Chromium gets a CAPTCHA on the product endpoints, and a request that carries a browser's
  `aws-waf-token` cookie gets the CAPTCHA too (section 2).
- **The bot wall counts requests per address.** A run of one request every 5 to 15 seconds was
  challenged after 8 to 17 requests. One request every 65 seconds ran clean for 24 and for 10
  requests. The whole design follows from that pace (sections 2 and 9).
- **A price belongs to a region, and 82 regions exist.** A region is the area one hypermarket
  serves. Between Madrid and Barcelona 89 of 117 fruit prices differed, so no region stands for
  another (section 3).
- **The shop list names the region of each shop.** One request answers 293 click and collect
  points with a name, an address, a postal code, coordinates and `resolvedRegionId` (section 4).
- **The EAN costs one request per product, and most branded products have one.** It sits in an
  HTML table of the `bop` answer. From the staging pod on 2026-12-13, 7 of 10 branded products
  and the one store brand product read carried it. The owner ruled that it is recorded wherever the
  site states it (D4). A walk never waits for it: section 5.8 fills it in slowly, one time per
  product.
- Runners write through `RunReport`, never through `CatalogClient` (plan `0103`). A walk writes
  what it has read as it goes (plan `0267`).
- A new adapter key is registered in every place `dia-api` is. Section 8 lists them.
- `supermarket_sources` needs no migration and no seed. The row is written from the back office,
  off by default, and settings per chain live in its `config` jsonb. **Do not add an environment
  variable.**

### Target state

- `nx run luna-shopper/alcampo:test` passes against checked in fixtures with no network.
- A `STORE_DISCOVERY` run of an `alcampo-api` source reports the serviced click and collect
  shops (285 on 2026-12-11), each with a name, an address, a postal code and coordinates, and
  each carries the `scopeKey` of its region. The run declares one `LOCAL_AREA` scope per region.
- A `CATALOG_DISCOVERY` run given a list of region scopes reports one observation per listed
  product with one price per walked scope, availability per walked scope and every category path
  the product was listed under.
- A run never writes the prices of one region under the scope of another. Section 5.3 is the
  proof the run carries.
- A refused request pauses the run through the refusal policy of plan `0215`. It does not fail
  the remaining pages at full speed.
- A `CATALOG_DISCOVERY` run with `detailBackfill: true` reads the EAN of at most
  `config.eanReadsPerRun` entries that hold none, and writes no price (section 5.8).
- The probe of plan `0219` exists for the chain and reads three pages.
- `openapi.json` and `wire-types.ts` are regenerated and committed.

### Scope

Work only in:

- `libs/luna-shopper/alcampo/` (new), and its alias in `tsconfig.base.json`
- `apps/luna-shopper-backend/harvester/src/app/harvest/`: three new runners and their specs, and
  every table that names `dia-api` there (section 8)
- `libs/luna-shopper/contracts`: `ADAPTER_KEYS`, `ADAPTER_CAPABILITIES` and their spec
- `apps/luna-shopper-backend/gateway/src/app/harvest/harvest.dto.ts`, the description strings
  that list adapters by hand, then the regenerated `openapi.json`
- `libs/luna-shopper-admin`: the regenerated `wire-types.ts`, and each list that names `dia-api`
  (section 8)
- `apps/luna-shopper-backend/harvester/docs/research/alcampo/`: add the fixture capture notes
- `tools/release/rules.mjs` only if the scope check refuses the PR title (it must not: the scope
  is `harvester`)

Do not touch: the category tree or any category mapping table, the leaflet tooling, price
policies, `effective-price.ts`, the scope resolver for shoppers, the Dockerfile of the
harvester, or any Helm values file.

### Constraints

- The library is framework free: no Nest, no TypeORM, no database, **and no Playwright**. Node's
  global `fetch` only.
- **The client never sends an `aws-waf-token` cookie.** Its cookie jar drops any cookie whose
  name starts with `aws-waf`. Section 2 says why.
- **The client keeps a minimum interval of 60 seconds between two requests**, whatever the source
  row says. It still awaits the run's `acquire` gate before each request. The probe alone may
  pass a shorter interval (section 10).
- **A 202 answer with the header `x-amzn-waf-action` is a refusal, not an empty success.** So is
  a 405 with that header. The client throws a typed error for both and never parses the body.
- The price written is the row's `price.amount`. A loyalty promotion is never written as a
  price (section 6.2).
- The harvester records a name, a brand and a size as the chain states them. It reads nothing
  more out of a name (owner rule of 2026-11-11).
- No automated match binds a site product to a catalog product (plan `0081`). The ingest records
  the price, and only an `ACTIVE` entry publishes it.
- An Alcampo entry borrows no other chain's category table (owner rule of 2026-11-26, section
  6.4).
- Only make changes directly requested.

### Action boundaries

Stop and ask before:

- adding a browser, a CAPTCHA step, a proxy, or any header meant to pass as a solved challenge
- lowering the 60 second interval of a walk, or running two Alcampo requests in parallel
- writing a `NATIONAL` price for this chain (decision D3)
- reading the `bop` endpoint outside the EAN fill of section 5.8, or reading a product page
- enabling the source or starting a run on staging or production
- sending more than 150 live requests to Alcampo while you build, all runs and the fixture
  capture counted together. Keep a tally and paste it in the PR.

If the site challenges you (202 or 405 with `x-amzn-waf-action`), send nothing for 15 minutes.
After three challenges in one day, stop for the day and say so.

### Progress evidence

- Fixture specs for every parser in section 7.
- Runner specs with `RecordingRunReport`, as the DIA runner specs do.
- One rehearsal on an ephemeral Luna slot, inside the request budget: a store discovery (one
  request), then a catalog run over **two** region scopes with `config.categoryIds` set to two
  small categories. Paste both run reports in the PR: shop count, scope count, products per
  scope, price differences between the two scopes, the region confirmations of section 5.3, and
  every refusal the run met with its time.
- `nx affected -t lint test` green for the touched projects.

## Decisions for the owner

The builder states these five in the PR description, so the owner approves them where the change
is. Each has a default that the plan builds.

- **D1: the terms of the site.** Clause 6.5 of `/content/aviso-legal` allows viewing for "el uso
  personal y no comercial del Usuario" and forbids products derived from the information. No
  clause names automated access, and `robots.txt` leaves `/api/` open. Every chain we read has a
  clause of this kind. The default is to build, and the source row stays off until the owner
  turns it on.
- **D2: a browser User-Agent.** The client sends an unmodified Chrome User-Agent, as DIA's does
  (plan `0174`, D1). Whether an honest User-Agent passes was not measured. The fixture capture
  tries `HARVEST_USER_AGENT` one time on the category tree. If it answers 200, use it everywhere
  and say so in the PR. If not, keep the Chrome string in one constant with a comment that
  points here.
- **D3: no `NATIONAL` price.** A visitor with no postal code sees region Vaguada (Madrid, postal
  code 28029). With three of four prices different between two regions, that list is not a
  national price. The default is that a run writes region scopes only, and a shop whose region
  no run walked quotes no Alcampo price.
- **D4: the EAN is recorded where the site states it** (owner, 2026-12-13: "even if it is just
  20% of the products with EAN, it should be recorded"). It costs one request per product, so a
  walk does not read it. The EAN fill of section 5.8 reads it one time per product, inside a
  budget per run. The default budget is 60 reads, and the owner sets another in the source row. A fill of the
  whole catalog of one region takes months at that budget, and section 5.8 says why.
- **D5: walks run from the owner's machine, not from a cluster.** The staging pod was challenged
  after 4 to 8 requests at every pace tried (section 9). The default is that the source row
  stays off in staging and production, and a walk is started on a Luna slot. The EAN fill has
  the same limit.

## 1. What the site gives, and what it does not

| Fact | Value |
| --- | --- |
| Category tree | `GET /api/webproductpagews/v1/categories`: 2 levels, 28 roots, 330 children, each with `retailerCategoryId` (`OC1601`), `categoryId`, `productCount`, `breadcrumbs` |
| Deeper levels | not in the tree. A row's `categoryPath` names up to 4 levels |
| Listing | `GET /api/webproductpagews/v6/product-pages?retailerCategoryId=X&maxPageSize=300&maxProductsToDecorate=300&includeAdditionalPageInfo=true&tag=web&tag=category-item`, 300 rows at most, about 3.5 MB |
| Paging | `metadata.nextPageToken`. The next page is the same request with `pageToken=` and `includeAdditionalPageInfo=false`, and it needs the session cookies |
| Product id | `retailerProductId` (`"95390"`), and `productId` (a uuid) |
| EAN | in an HTML table of `v5/products/bop`, one request per product. 7 of 10 branded products, 1 of 2 store brand products, 0 of 5 fresh fruit rows over both probes |
| Brand | `brand` on the row (`PRODUCTO ALCAMPO` for the store brand) |
| Size | `packSizeDescription` (`500g`, `564ml`), and a `catchweight` block for a product sold by weight |
| Price per scope | yes, 82 regions |
| Stock per scope | `available` on every row, and the assortment differs per region |
| Offer dates | none as fields. A promotion's dates are inside its description text |
| Previous price | none |
| Shops | one request, 293 click and collect points: 285 serviced (64 hypermarkets, 221 supermarkets) and 8 lockers |
| Shop fields | `name`, `formattedAddress`, `postalCode`, `coordinates`, `deliveryDestinationId`, `addressId`, `resolvedRegionId`, `collectionPointType` |
| Opening hours, phone | none |
| Batch read | `PUT /api/webproductpagews/v6/products` with a JSON array of `productId` values answers whole rows. It needs the session cookies and the CSRF token |

A listing row carries everything a price run needs, so **this adapter reads no product pages**.

Many of the 28 roots are not groceries (Hogar, Juguetes, Tecnología), and "Folletos y
Promociones" repeats products that sit elsewhere. The children add up to 103,532 products, far
more than one region lists. Section 5.4 says which categories a run walks.

## 2. Access

Measured on 2026-12-11 from a home connection:

| Client | Result |
| --- | --- |
| Node `fetch`, Chrome User-Agent, no cookie | 200 on the tree, on page 1 of a listing, on `bop` |
| the same with `VISITORID` or `global_sid` | 200 on a `pageToken` page (400 `CC-001` without one of them) |
| the same with the cookies and `x-csrf-token` | 200 on the region switch and on the batch read |
| headless Chromium (Playwright, also real Chrome) | 405 with `x-amzn-waf-action: captcha` on the product endpoints |
| Node `fetch` carrying the browser's `aws-waf-token` | the same 405 |

A browser was the route in October 2026 and is closed now. A token marks the client as one the
wall has looked at, and the wall then asks it for a puzzle. A client with no token is treated as
a plain visitor until it sends too much. **So the adapter has no token and stays slow.**

The challenge is a 202 with an empty body and `x-amzn-waf-action: challenge`. It cleared after
15 minutes of silence every time (7 challenges in the day). No request was ever answered 403 by
the wall.

A session without a browser:

1. `GET /` with no cookie sets `VISITORID` (Max-Age 3600), `global_sid`, `AWSALB` and
   `AWSALBCORS`.
2. The HTML holds `__INITIAL_STATE__`. `session.csrf.token` is the CSRF token.
   `session.metadata` holds `visitorId`, `regionId`, `retailerRegionId` and `regionName`.
3. A `POST` or `PUT` sends the cookies plus `x-csrf-token`, `visitor-id`,
   `ecom-request-source: web`, `content-type: application/json` and `origin`. The smallest
   header set was not measured, so send all of them.

The client keeps its own cookie jar and applies every `Set-Cookie` it receives. Whether the
3600 second `VISITORID` is renewed by later answers was not measured. Section 5.3 makes the run
safe either way.

## 3. Price scopes

- A region is a `LOCAL_AREA` scope, priority 200, as DIA's fulfilment store is (plan `0174`,
  section 3.1). `externalKey` is the region's uuid (`resolvedRegionId`), because that is the one
  id the shop list, the switch and the session all state. The short `retailerRegionId` (`5`) and
  the name (`Vaguada`) appear only in a session's metadata.
- Label: `{ es: 'Alcampo online, <name>', en: 'Alcampo online, <name>' }`. The name is the name
  of the region's hypermarket with the word "Hipermercado" removed, when the region holds exactly
  one hypermarket. Otherwise it is the name of its first shop in list order. That a region is
  named after its hypermarket is inferred from five regions, so a catalog run that reads a
  different `regionName` in the session reports the pair in `regionNames` and changes no label.
- Measured, one fruit category in three regions: 111 rows in all three, and 21 of them with one
  price everywhere. Vaguada and Diagonal Mar shared 117 rows and differed on 89 prices. Vaguada
  listed 133 rows, Diagonal Mar 161, Sevilla 159. Store every scope, and never collapse two.
- No `NATIONAL` row (D3). Never declare a national scope by key.
- A shop that offers no click and collect is not in the list. It gets no scope from this source
  and quotes no Alcampo price. Section 11 parks it.

## 4. Store discovery

`GET /api/ecomdeliverydestinations/v4/delivery-addresses?deliveryMethod=CUSTOMER_COLLECTION`,
sent inside a session (step 1 and 2 of section 2, then the list): three requests for the whole
run, whatever postal codes it was given.

| Field | Becomes |
| --- | --- |
| `name` | the place name (`A Coruña Hipermercado`) |
| `formattedAddress` | `street` and `city`, split as section 4.1 says |
| `postalCode` | `postalCode` |
| `coordinates` | latitude and longitude |
| `deliveryDestinationId` | `externalRef` |
| `resolvedRegionId` | `scopeKey`, and `tags['alcampo:region']` |
| `collectionPointType` | `SERVICED` is kept. Anything else is dropped and counted (8 lockers) |
| the word that ends `name` | `tags['alcampo:format']`: `hypermarket` or `supermarket`, or absent |

- Provider `ALCAMPO`. `openingHours` null: the source states none.
- A run given `postalCodes` keeps the shops whose `postalCode` is one of them, exactly (plan
  `0106`, D4), and names the others in `postalCodesWithNoShop`. It still declares only the
  regions of the shops it kept.
- A record with no `resolvedRegionId`, no postal code or no coordinates is named in
  `droppedRecords` with the reason. Never report a place without a postal code from this source.
- `report.scope()` once per region, per section 3.

### 4.1 The address

`formattedAddress` reads `Lugar Palavea, 1, 15009 A Coruña, La Coruña, Spain`. Find the part
that starts with the record's own `postalCode`: the text before it is `street`, and the rest of
that part is `city`. A value that has no such part keeps the whole text as `street`, leaves
`city` null and is counted in `unparsedAddresses` with examples.

### 4.2 What a run reports

`pointsInList`, `lockersDropped`, `shopsKept`, `hypermarkets`, `supermarkets`,
`scopesDeclared`, `droppedRecords` (named), `unparsedAddresses`, `postalCodesWithNoShop`,
`requests`.

## 5. The catalog walk

### 5.1 The run's input

As DIA's: `priceScopeIds`, the `LOCAL_AREA` region scopes to walk, and optionally `scopeCopies`.
A scope is walkable only once a store discovery declared it, so **the first Alcampo run is a
store discovery**. No `priceScopeId` default is read (D3).

A run over many scopes is long (section 9). The report says so before the walk starts: the
runner sets `plannedMinutes` from the categories and scopes it will read.

### 5.2 One session per scope

Scopes are walked one after another, never in parallel: the region is server state.

1. Read the shop list one time per run (section 4). For each walked scope, pick the first
   serviced shop whose `resolvedRegionId` is the scope's key. A scope with no shop in the list
   is skipped, named in `skippedScopes` with the reason.
2. Start a new session (`GET /`).
3. Switch the region. **Try the short way first:** `PUT /api/customersessions/v2/sessions/active`
   with `{ deliveryDestinationId: <the shop's>, regionId: <the scope key> }`. This was not
   measured with a collection point's id. If the answer is not 200 with that `regionId`, use the
   measured way, and remember for the rest of the run that the short way does not work:
   - `POST /api/ecomdeliverydestinations/v2/temporary-delivery-destinations` with `{ visitorId,
     postalCode, latitude, longitude, formattedAddress }` of the shop. It answers an id.
   - `GET /api/ecomdeliverydestinations/v4/delivery-addresses/<id>`. Require `deliverability`
     `DELIVERABLE` and `resolvedRegionId` equal to the scope key.
   - `PUT sessions/active` with that id and the scope key.
4. Confirm (section 5.3), then walk.

The `POST` is the request the wall refused most: 4 of the day's 7 challenges, each on the third
or fourth `POST` of a session of probes. One `POST` per scope with a walk of hours between two
of them is far below that. Say in the PR which way the rehearsal used.

### 5.3 A region is confirmed before, during and after

An unserved postal code answers the default region's uuid and the switch accepts it (measured
for 44200). A session that expires is expected to fall back to the default region as well. Both
would put Madrid's prices under another region's scope, and nothing in a listing row says which
region it came from.

So the run proves the region with `GET /`, whose `session.metadata.regionId` names it:

- after the switch, before the first listing request
- again after every 25 listing requests
- again after the last page of the scope

**Pages are held back until the next confirmation passes, then written.** That keeps the rule of
plan `0267` with a batch of at most 25 pages. When a confirmation names another region, the held
pages are dropped, the scope stops, and it is named in `skippedScopes` with both region ids and
the count of pages dropped. The pages already written stay: a confirmation covered them. The run
then goes on to the next scope with a new session.

### 5.4 Which categories

- `source.config.categoryIds`, when set: exactly those `retailerCategoryId` values. A root's id
  means all its children.
- Otherwise `ALCAMPO_GROCERY_ROOTS`, a constant in the library: the roots a supermarket shopper
  buys from (food, fresh, frozen, drinks, drugstore, cleaning, baby, pets). Build it from the
  tree fixture, list the roots you left out in the PR, and leave "Folletos y Promociones" out.
- A root that the constant does not name and the tree newly shows is reported in `unknownRoots`
  and not walked.

The run walks the children (level 2), never a root's own listing: 100 children hold more than
300 products and paging handles them, while a root holds thousands.

### 5.5 The walk

1. `GET v1/categories` once per run.
2. Per category, page 1, then `pageToken` pages until `metadata.nextPageToken` is absent. A
   token still worked 15 minutes after it was issued.
3. A page groups its rows (`featured`, `on_offer`, `ungrouped`) and can repeat a product. Merge
   by `retailerProductId`.
4. Per product, merge every category it appeared under into one observation (12 of 238
   vegetable rows are also under fruit).

`productCount` of a category is larger than what pages out (474 against 384, 220 against 133).
Report both numbers per category and claim nothing from the difference.

Per product, one `SourceObservation`:

- `externalId`: `retailerProductId`
- `name`: `name`, verbatim, including the store brand's "Producto Alcampo." ending
- `brand`: `brand`, verbatim, or null
- `sizeFormat`: `packSizeDescription`, verbatim. `unitSize` and `packCount` through the size
  reader the other chains use, when it reads the text. Otherwise null, counted in
  `unparsedSizes` with examples
- `ean`: null from the listing. Section 5.8 reports it later for the products it reads (D4)
- the category paths: every `categoryPath` the product was listed with, in walk order, the way
  plan `0268` stores them for DIA
- `extra.alcampoCategoryIds`: every `retailerCategoryId` it was listed under
- `extra.alcampoProductId`: the uuid `productId`, which the batch read takes
- `url`: `https://www.compraonline.alcampo.es/products/<retailerProductId>`, if that short path
  answers. Check it in the fixture capture, and leave `url` null if it does not
- the photo: section 6.3
- `prices`: one per walked scope, section 6

### 5.6 Availability

Per walked scope, as plan `0108` requires:

- listed with `available: true`: available
- listed with `available: false`: not available
- not listed in this scope but listed in another scope of the same run: not available in this
  scope

`report.assortmentComplete` is never claimed.

### 5.7 What a run reports

- `scopes`: each with its region id, the shop used for the switch, `regionName` from the
  session, `listed`, `available`, categories read, and the times of its confirmations
- `switchedBy`: `collection-point` or `temporary-destination`
- `skippedScopes` (named, with the reason), `regionNames` (section 3)
- `categories`: each with its printed `productCount` and the rows read
- `unknownRoots`, `unparsedSizes`, `catchweight`, `promotions` (count per type)
- `priceDifferences`: per pair of walked scopes, how many products differ in price
- `failedPages` and `refusals`, named, never only counted
- `requests`, `plannedMinutes`

Stages: `STORES` and `SCOPES` for store discovery, `SCOPES`, `LIST` and `INGEST` for the
catalog. `setTotalPlanned` once the tree is read. **`heartbeat` while the client waits between
two requests**, and not only between pages: a 15 minute pause must not look stale to the reaper
(900 seconds).

### 5.8 The EAN fill

The EAN is in the answer of `GET /api/webproductpagews/v5/products/bop?retailerProductId=<id>`,
as a row of the `features` table: `<td>EAN</td><td>8420756009294</td>`. The request needs no
cookie and no region, because an EAN is the same in every region.

**It is the detail backfill that Carrefour has** (plan `0090`, section 12.1): a
`CATALOG_DISCOVERY` run with `detailBackfill: true`, which reads one detail per entry that
holds no EAN, reports each product whole with the row's own fields, and writes no price. Read
`carrefour-detail` in `catalog-discovery.runner.ts` and `BackfillEntry` in `catalog-runner.ts`
first, and build `AlcampoDetailRunner` the same way. It takes no scope, starts no session and
switches no region.

Rules of this fill:

- **A walk never reads `bop`.** A walk of one region is already hours long.
- **One run reads at most `config.eanReadsPerRun` products, 60 by default.** It stops there and
  ends `COMPLETED`. The report names how many entries still wait.
- **A product is read one time.** A read that finds no EAN row is an answer, not a failure:
  3 of 10 branded products had none. The backfill must not read that product again on the next
  run. Read how the Carrefour backfill chooses its rows. If nothing marks an entry as "read,
  no EAN stated", stop and ask before you add a column.
- **Branded products first.** Order the rows so that a product whose `brand` is not
  `PRODUCTO ALCAMPO` comes before one whose brand is, and a fresh product sold by weight
  (`CATCHWEIGHT`) comes last. None of five fresh fruit rows had an EAN.
- **The first challenge ends the run**, `COMPLETED`, with what it read. A fill has no page it
  must finish, so it does not pause for 15 minutes and try again.
- `parseEan` accepts 8, 12, 13 and 14 digits, and nothing else. A row with other text is
  counted in `unreadableEans` with examples and reported as no EAN.
- The parser reads nothing else from `bop`: no ingredients, no nutrition.

The report: `read`, `withEan`, `withoutEan`, `unreadableEans`, `waiting`, `requests` and the
challenge that ended it, if one did.

**The cost, so nobody expects a fast fill.** A region lists tens of thousands of products, and
each EAN is one request under the same wall as a walk. At 60 reads a run the catalog of one
region takes more than a year of nightly runs. The owner raises the budget in the source row
when the wall allows it (section 9). Until then the fill reaches the branded products first,
which are the ones an EAN matches to another chain.

## 6. Price, size, photo and category

### 6.1 The price

- `price`: `price.amount`, `currency: 'EUR'`, `validFrom` and `validUntil` null.
- `unitPrice`: `unitPrice.price.amount`, verbatim, never recomputed.
- `unitPriceLabel`: `unitPrice.unitName`, verbatim (`PER_1KG`, `PER_LITRE`, `PER_100G` were
  seen). Read how plan `0264` gave Carrefour's labels a basis, and give these labels theirs in
  the same table. A label the table does not know is reported in `unknownUnitLabels` and the
  price is still written.

### 6.2 Promotions

A row has `promotions[]`, each with `type` (`OFFER` or `LOYALTY`), `description`, `promoId` and
`retailerPromotionId`. There is no previous price.

- The row's `price.amount` is written as the price, whatever promotions it has. For an `OFFER`
  of the kind "Producto en Folleto (01/12/26_14/12/26)" that amount is taken to be the offer
  price already. That is inferred, and nothing in the row can prove it.
- A multi buy `OFFER` ("2ª unidad -50%") and every `LOYALTY` entry ("Club Alcampo 25% dto
  acumulado en tu tarjeta") change no price.
- All of them go in `extra.promotion`, verbatim. `extra.promotion` must be an object
  (`toItemPriceDetails` drops an array), so write `{ entries: [...] }`.
- Do not read the dates out of a description. The curator and the admin see the text.

### 6.3 Size, weight and photo

- A row with `type: 'CATCHWEIGHT'` is sold by weight. It has a pack range in
  `packSizeDescription` and `catchweight { min, typical, max }` in grams. On all 52 such fruit
  rows the price equalled the unit price times the typical weight. Handle it the way the DIA
  library handles `average_weight` (`weight.ts`, plan `0244`), and keep the whole
  `catchweight` block in `extra`.
- The photo is `https://www.compraonline.alcampo.es/images-v3/<bannerId>/<imageId>/<WxH>.jpg`.
  Add `photo.ts` as the DIA library has it (plan `0198`), and register the chain where
  `document-photo.ts` names `dia-api`.

### 6.4 Categories

No mapping table exists for Alcampo, and the owner ruled that no chain borrows another's.
`categorySlugsFor` gains one branch: an `alcampo-api` entry answers `uncategorised`, and it
never reaches the Mercadona table. The entry keeps every chain category path (section 5.5), so
the curator has the chain's own words. A mapping table for Alcampo is a later plan.

## 7. `@portfolio/luna-shopper/alcampo`

Laid out as `libs/luna-shopper/dia`: `project.json` named `luna-shopper/alcampo` with `test`,
`lint` and `capture-fixtures`, `src/lib/__fixtures__/` with a `README.md`, and
`tools/capture-fixtures.ts`.

| File | Holds |
| --- | --- |
| `alcampo.client.ts` | `AlcampoClient`: the header constant (D2), the cookie jar that drops `aws-waf*`, `startSession()` (cookies, CSRF token, metadata), `sessionRegion()`, `categories()`, `listing(categoryId, pageToken?)`, `collectionPoints()`, `switchRegion(shop, regionId)` with both ways of section 5.2, `products(productIds)`, a `requests` counter. Options as `DiaClient`'s, with `minIntervalMs` (default 60,000) and an `onWait` callback the runner turns into a heartbeat |
| `errors.ts` | `AlcampoHttpError`, and `AlcampoChallengeError` for a 202 or 405 with `x-amzn-waf-action`, carrying the action, the URL and the status |
| `state.ts` | `parseInitialState(html)`: the CSRF token and the session metadata |
| `categories.ts` | `parseCategories(json)`, `ALCAMPO_GROCERY_ROOTS`, the children of a root |
| `listing.ts` | `parseListing(json)`: rows merged across groups, `nextPageToken`, the printed count |
| `price.ts` | section 6.1 and 6.2 |
| `size.ts`, `weight.ts` | section 5.5 and 6.3 |
| `stores.ts` | `parseCollectionPoints(json)`, the address split of section 4.1, the drops, the label rule of section 3 |
| `photo.ts` | section 6.3 |
| `ean.ts` | `parseEan(bopJson)`, section 5.8 |
| `probe.ts` | section 10 |
| `types.ts` | the row, the shop, the session |

It also exports `ALCAMPO_REFUSAL_POLICY` for `refusal-policy.ts` (plan `0215`). A challenge
pauses the run for 15 minutes, the pause every challenge of the probe day needed. Three
challenges in one run stop it with the last one named. Read `source-guard` and the DIA policy
for the fields, and make sure the guard counts an `AlcampoChallengeError` as a refusal: its
status is 202, which no other chain's refusal is.

The `index.ts` doc comment states the framework free constraint, the no token rule and the 60
second interval, as the other source libraries state theirs.

## 8. Registering `alcampo-api`

The rule: **every file that names `dia-api` is read, and it gains `alcampo-api` where the entry
is a list of adapters.** Find them with `git grep -l "dia-api"`. On 2026-12-11 that was:

1. `ADAPTER_KEYS` and `ADAPTER_CAPABILITIES` in `harvest.messages.ts`, and the loops in its
   spec:

   ```ts
   // JSON APIs of the Ocado platform behind AWS WAF, priced per region. The EAN
   // is one request per product, read slowly (plan 0291). It names its click and collect shops, and each shop names
   // the region that prices it. A walk is one request a minute.
   'alcampo-api': {
     writesPrices: true,
     // A walk is given the regions it walks, and the region's uuid is the
     // scope's own externalKey (plan 0291, section 3).
     scopesItsOwn: true,
     // One request lists every click and collect shop (plan 0291, section 4).
     listsItsOwnStores: true,
     // The detail answer states the EAN of most branded products (D4).
     hasProductPages: true,
     // A walk has no detail phase to skip. The fill is its own run (section 5.8).
     skipsKnownDetails: false,
     printedLocale: 'es',
     // The LOCAL_AREA band alone, as dia-api.
     walkablePriorities: <the same band value dia-api uses>,
     // `available` is on every listed row of a region.
     stockIndicator: 'per-scope',
     // A walk reads chosen roots, and a category's own count exceeds what
     // pages out (plan 0291, section 5.5).
     provesDelisting: false,
     // A read of one product needs a session and a region switch.
     refreshesOneProduct: false,
     comparableWalkTotal: true,
   },
   ```

2. In the harvester: `CatalogDiscoveryRunner.runnerFor`, `StoreDiscoveryRunner.cases`,
   `harvest.module.ts`, `PROVIDER_ADAPTERS` in `discovered-place.service.ts` (`ALCAMPO:
   'alcampo-api'`), `run-source-kind.ts` (`OFFICIAL_API`, as DIA), `refusal-policy.ts`,
   `document-photo.ts`, `category-resolution.ts` (section 6.4), `PROBED_ADAPTER_KEYS` and the
   dispatch in `probes/source-probe.runner.ts`, and `delisting.ts` if it lists adapters by key.
3. The specs that loop over adapters or assert a list of them. Add the key where a list is
   asserted. Do not add it to a spec about another chain. The two migrations that name
   `dia-api` are history and stay as they are. If the price kind of an entry is chosen by
   adapter key somewhere, give `alcampo-api` the same kind `dia-api` has and say where.
4. The adapter lists written by hand in `harvest.dto.ts`, then
   `npx nx run luna-shopper-backend-gateway:openapi` and
   `npx nx run luna-shopper-admin/models:wire-types`.
5. In the back office: `sources-gateway.ts`, `harvest-seed.ts`, the adapter's name in
   `libs/luna-shopper-admin/ui/assets/i18n/en.json` and its sibling locale files, and the specs
   that list probed adapters. Change no layout.

## 9. Pace and cost

At one request every 60 seconds:

| Run | Requests | Time |
| --- | --- | --- |
| store discovery | 3 | 3 min |
| probe | 3 | under 1 min at its own interval (section 10) |
| catalog, one region, the grocery roots | about 250 to 350, inferred from the tree's counts | 4 to 6 hours |
| catalog, all 82 regions | about 25,000 | not possible: 17 days without a pause |

So **an operator walks the regions that matter, one or two a night**. A schedule per preset
(plan `0206`) does that with no new code: one preset per region or pair of regions. Do not
build a rotation.

The batch read of section 1 can make this cheaper later: a price refresh of known products
would be one request per batch of ids, after one region switch. The size of a batch was not
measured. Section 11 parks it.

**From a cluster the wall is harder, and this plan builds no walk for it.** On 2026-12-13 the
same requests were sent from the harvester pod of the staging cluster, 36 in all. Every
endpoint answered 200 there: the tree, the home page with its cookies and CSRF token, a
listing, a `pageToken` page and `bop`. But each run was challenged after a few requests,
whatever its pace:

| Pace | Clean requests before the challenge |
| --- | --- |
| 10 s | 8 |
| 65 s | 6 (`bop` reads), and 6 again (listings only) |
| 90 s | 4 |
| 150 s | 4 |

So a slower pace buys nothing there. The pod gets about 4 to 8 requests after each 15 minute
silence, which is about 20 an hour. One region would take most of a day, with 40 or more
challenges on the way, and the policy of section 7 stops a run at three. From a home address
the same day's pace of 65 seconds had held for 24 requests.

**So a walk is run from a Luna slot on the owner's machine (D5).** The source row stays off in
both clusters. A walk from a cluster needs a design of its own (a few requests, a long silence,
many nights for one region), and section 11 parks it. Whether one request every 5 minutes or
slower passes from the pod was not measured.

**Three things were not measured, and the PR must repeat them:**

- The pace was measured on one home address on a day that had already drawn challenges. A clean
  address can allow more. Only a measurement on a quiet day would say, and the owner decides
  whether to make one.
- The production VPS was never tried. The staging one was, and the table above is its answer.
  Do not send a request to Alcampo from either cluster yourself.
- A walk of hours was never run. The rehearsal is short by the request budget, so the first
  whole walk of one region, started by the owner on a slot, is the real proof of section 5.3.

## 10. The probe

`probe.ts`, beside the parsers, as plan `0219` requires. Three cookieless requests through the
real client and the real parsers:

1. the category tree: at least 20 roots, and every `ALCAMPO_GROCERY_ROOTS` id present
2. page 1 of the smallest grocery child with at least 10 products: rows parse, each with an id,
   a name and a price
3. `GET /`: the CSRF token and the session metadata parse

Verdicts: a challenge is `BLOCKED`, a parse failure is `SHAPE_CHANGED`, a network failure is
`UNREACHABLE`. The shop list is not probed, because it needs a session and a fourth request.

The probe passes `minIntervalMs: 15,000`. Three requests at that pace is under the smallest
count that ever drew a challenge (8). A scheduled walk runs its probe first (plan `0247`), and
the walk's own interval starts after it.

The opt in live spec (`LUNA_LIVE_SOURCE_TEST=1`) calls the same function and asserts field
names only.

## 11. What this plan does not do

- No browser, no CAPTCHA step, no token.
- No `NATIONAL` price, and no price for a shop that is not a click and collect point.
- No product pages and no nutrition. The `bop` answer is read for the EAN only.
- No price refresh of one product for a shopper (plan `0216`), and no batch refresh of known
  products. The batch read is measured and waits for a plan of its own.
- No walk from a cluster. Section 9 says what the staging pod measured.
- No category mapping table for Alcampo.
- No rotation over regions, and no change to the scheduler.
- No leaflets.
- No dates read out of a promotion's text.
- No non grocery roots, unless an operator names them in `config.categoryIds`.

## 12. Testing

- The library, against fixtures captured by `capture-fixtures` (never by hand, and inside the
  request budget: about 10 requests at the client's interval): the tree, page 1 and a
  `pageToken` page of one category trimmed to a reviewable size with every row kind kept (a
  plain row, an `OFFER`, a `LOYALTY`, a multi buy, a `CATCHWEIGHT`, an unavailable row), the
  home HTML trimmed to its `__INITIAL_STATE__`, the shop list, the three answers of a region
  switch, and a saved 202 challenge (headers only).
- `alcampo.client.spec.ts`: a 202 with `x-amzn-waf-action` throws `AlcampoChallengeError` and
  parses nothing, the jar drops an `aws-waf-token`, the minimum interval, `onWait`, the short
  switch falling back to the measured one, a switch that answers another region refused, a
  `NOT_DELIVERABLE` answer refused.
- `listing.spec.ts`: a product repeated across groups counted once, the last page.
- `ean.spec.ts`: a `features` table with an EAN row, one without, an answer with no `features`
  field, and a row whose value is not 8, 12, 13 or 14 digits. Capture three `bop` answers for
  it, trimmed to `bopData`.
- The detail runner spec: the budget ends the run `COMPLETED`, a challenge ends it `COMPLETED`
  with what it read, a product with no EAN is reported whole and is not an error, branded rows
  go first.
- `price.spec.ts`: each promotion kind writes the row's own price, `extra.promotion` is an
  object.
- `stores.spec.ts`: lockers dropped, the address split, the label rule with one hypermarket,
  with none and with two.
- `probe.spec.ts`: the three verdicts.
- Runner specs with `RecordingRunReport`: pages held until a confirmation and dropped when it
  names another region, a scope with no shop skipped, availability false for a product another
  scope listed, a refusal pausing through the policy, the exact postal code rule of the store
  run.
- `category-resolution.spec.ts`: an `alcampo-api` entry answers `uncategorised` whatever its
  path, and every other adapter behaves as before.

## 13. Exit criteria

- Everything in the brief's target state holds.
- The rehearsal reports and the request tally are in the PR.
- The PR description states D1 to D5 and the three unmeasured things of section 9.
