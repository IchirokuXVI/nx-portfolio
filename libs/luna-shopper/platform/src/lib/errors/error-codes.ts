import { HttpStatus } from '@nestjs/common';

/**
 * Stable, transport neutral error codes (plan 0004, sections 2 and 10).
 *
 * A code is the contract between services and the client: broker errors carry the
 * code and the gateway maps it to an HTTP status rather than leaking a raw stack,
 * and the client shows a message the {@link ERROR_CATALOG} already translated. The
 * string values are the wire format and must stay stable; add new codes rather
 * than renaming existing ones.
 */
export const ERROR_CODES = {
  VALIDATION_FAILED: 'validation_failed',
  UNAUTHORIZED: 'unauthorized',
  /**
   * The credential names no live participant of this basket: removed, left,
   * revoked with the link, or never joined (plan 0051, section 3.3).
   *
   * A 401 like {@link UNAUTHORIZED}, because to the basket surface the credential
   * is refused, but its own code because it says nothing about the account. A
   * signed in member removed from a basket still holds a perfectly good token,
   * and a client that read this as `unauthorized` refreshed that token, was
   * refused again, and signed the person out of the whole app.
   */
  NOT_A_PARTICIPANT: 'not_a_participant',
  /**
   * The credential named a participant of this basket whose twelve hours ran
   * out (plan 0140, section 8).
   *
   * The same 401 as {@link NOT_A_PARTICIPANT} and a code of its own, because the
   * two ask the client for different sentences: "you were removed" against "your
   * access has ended, ask to be added". It is not a leak, because the caller
   * presented a credential that **was** valid for this basket, so being told it
   * ran out tells them nothing they did not already hold. The preview and the
   * join take no credential and stay silent as ever.
   *
   * Like its neighbour it says nothing about the account, so a client must not
   * answer it by refreshing or ending the session.
   */
  PARTICIPANT_EXPIRED: 'participant_expired',
  FORBIDDEN: 'forbidden',
  NOT_FOUND: 'not_found',
  CONFLICT: 'conflict',
  RATE_LIMITED: 'rate_limited',
  /**
   * The deployment does not have this feature configured (plan 0026).
   *
   * A statement about the server, not about the caller: Google sign in with no
   * OAuth credentials, or registration with no SMTP host. Distinct from the
   * others because the caller did nothing wrong and retrying will not help.
   */
  NOT_CONFIGURED: 'not_configured',
  /**
   * The caller's build predates the oldest one this deployment serves (velista
   * plan 0034, D9).
   *
   * Like {@link NOT_CONFIGURED} this is not the caller's fault, but unlike it the
   * caller can fix it, and in the normal case already has: the client reacts by
   * asking its service worker for a new version and reloading into it. Distinct
   * from every other code because it says nothing about *this* request, which may
   * have been perfectly well formed. It says the client that sent it is retired.
   */
  CLIENT_TOO_OLD: 'client_too_old',
  /**
   * The basket is `COMPLETED` or `ARCHIVED`, and the write asked to change it
   * (plan 0055, section 3.3).
   *
   * Its own code rather than a `validation_failed` for the reason plan 0054
   * section 4 gives: a client that cannot tell a state it can explain from a bug
   * it cannot will show the wrong sentence for both. Nothing about the request
   * was malformed, and no field of it is at fault; the trip is over.
   */
  BASKET_FINISHED: 'basket_finished',
  /**
   * The basket was started at a shop, and the request named another one (plan
   * 0163).
   *
   * A basket created with a shop keeps it for life and for everybody in it, so a
   * read or a settle that names a different shop is refused rather than quietly
   * answered at the basket's own. Its own code, because the client's reaction is
   * particular: redraw the basket at its own shop and stop offering the choice.
   */
  BASKET_SHOP_LOCKED: 'basket_shop_locked',
  /**
   * A buy for a list that does not ask named a line that is already an entry
   * of the row (plan 0273).
   *
   * Its own code because the client's reaction is particular: the line is on
   * the row, so the buy is the plain settle with `lineIds: [lineId]`, and the
   * client reads the row again and uses it.
   */
  BASKET_LINE_ALREADY_IN_ROW: 'basket_line_already_in_row',
  /**
   * A buy for a list that does not ask was made on a row whose lines record
   * no product (plan 0273). The write buys the row's product, so a row of
   * free text lines has nothing it could buy for another list.
   */
  BASKET_ROW_HAS_NO_PRODUCT: 'basket_row_has_no_product',
  /**
   * A buy for a list that does not ask had to make the list's line, and the
   * product has no name in any language catalog holds (plan 0273). The line
   * is called by the product's name and never by another list's text, so
   * nothing is written.
   */
  BASKET_PRODUCT_HAS_NO_NAME: 'basket_product_has_no_name',
  /**
   * A row write would set the preferred supermarket of a line whose approval
   * that edit would reopen (plan 0283). The basket never reopens approval, so
   * nothing is written, and the chain is changed from the line page of the
   * zone list, where the approval rules apply.
   */
  BASKET_ROW_SUPERMARKET_LOCKED: 'basket_row_supermarket_locked',
  /**
   * A write needed something only catalog can say, and catalog did not answer
   * in time or failed (plan 0273, amended on 2026-11-22). The first case is a
   * buy for a list that does not ask, which had to make the list's line and
   * so needed the product's name.
   *
   * Its own code and not {@link BASKET_PRODUCT_HAS_NO_NAME}, because the two
   * ask different things of the client: a product with no name stays so, and
   * a catalog that did not answer is answered by sending the same request
   * again. Nothing was written.
   */
  CATALOG_UNAVAILABLE: 'catalog_unavailable',
  /**
   * The number this write was moving is not where the caller believed it started
   * (plan 0057, section 5; plan 0056, section 3.2).
   *
   * Its own code and not a `conflict`, because the client's reaction is
   * particular: refetch and redraw the control at the number as it now stands,
   * rather than show a failure. Two phones in one shop dragging one line is the
   * ordinary case this exists for, and a gesture whose meaning depends on where
   * it started must be refused rather than reinterpreted.
   */
  STALE_QUANTITY: 'stale_quantity',
  /**
   * The account itself is refusing attempts, having failed too many times in a
   * row (plan 0071, section 7; `apps/luna-shopper-admin/plans/0002`, section 2).
   *
   * Its own code rather than a {@link RATE_LIMITED}, because the two are
   * different mechanisms that resolve differently and the operator has to be
   * able to tell them apart. Throttling limits a *source*: another address, or
   * the same one a minute later, gets through. A lockout protects an *account*:
   * changing network does nothing, and it clears when the window passes or when
   * somebody with the server clears it. Answering both with one code makes the
   * lockout invisible, and the lockout is the one an operator most needs to
   * understand.
   *
   * It confirms nothing. The count is kept by username whether or not that
   * username exists, so a caller only ever meets this for a name they have
   * already failed against themselves.
   */
  ACCOUNT_LOCKED: 'account_locked',
  /**
   * The postal code named is not one catalog holds (plan 0097, section 6.1).
   *
   * Its own code rather than a plain {@link VALIDATION_FAILED}, because the
   * operator's next step is particular and the screen has to be able to say it:
   * the centroid table is the whole national list, so a code missing from it is
   * a typo rather than a gap in our coverage. Accepting one would buy four
   * failed Nominatim attempts and a `FAILED` queue row that reads like an
   * outage.
   */
  POSTAL_CODE_UNKNOWN: 'postal_code_unknown',
  /**
   * The row is already being worked on (plan 0097, section 6.2).
   *
   * Its own code rather than a plain {@link CONFLICT}, because the screen says
   * something specific and useful: wait for the run that is happening, rather
   * than change anything about the request. It is refused rather than queued
   * because a `RUNNING` row has a run against it and requeueing would clear the
   * attempt count of an attempt still in progress.
   */
  RUN_IN_PROGRESS: 'run_in_progress',
  /**
   * The new name belongs to another line of the same list, and the request did
   * not say to merge the two (plan 0112, section 2).
   *
   * Its own code rather than a plain {@link CONFLICT}, because the client's
   * reaction is particular: ask the person, then send the same request again
   * with `confirmMerge`. The envelope's `details` name the other line, so the
   * question can say which line it is and how many it holds.
   */
  LINE_MERGE_REQUIRED: 'line_merge_required',
  /**
   * A pending or rejected line was renamed onto an approved one by somebody who
   * cannot approve lines (plan 0112, section 2).
   *
   * Refused rather than merged, because the merge would leave one approved line
   * holding a request nobody with the right to approve it agreed to.
   */
  LINE_MERGE_NEEDS_APPROVAL: 'line_merge_needs_approval',
  /**
   * The two lines together would hold more products than one line may (plan
   * 0112, section 2). The bound travels in `messageArgs.max`.
   */
  LINE_MERGE_TOO_MANY_PRODUCTS: 'line_merge_too_many_products',
  /**
   * A typed name is already on the list, or an add of a product meets two or
   * more lines, and the add said it can ask which one (plan 0228, section 3;
   * plan 0300, rule 2).
   *
   * Its own code rather than a plain {@link CONFLICT}, because the client asks
   * the person and sends the add again with `intoLineId` or with `newLine`.
   * The envelope's `details` list the lines, so the question can draw them.
   */
  LINE_ADD_NEEDS_CHOICE: 'line_add_needs_choice',
  /**
   * The person asked for a new line of a name in a category, or in none, and a
   * line of that name with no product already stores that one (plan 0300, rule
   * 6).
   *
   * Its own code rather than a plain {@link CONFLICT}, because the client can
   * name the line and offer the other categories. The envelope's `details`
   * carry the line and the category. Nothing was written.
   */
  LINE_CATEGORY_TAKEN: 'line_category_taken',
  /**
   * A delta, a settle or a demand named a unit that is not the line's (plan
   * 0246, section 3.2).
   *
   * Its own code rather than a plain {@link CONFLICT}, because the client's
   * reaction is particular: read the line again, as it does for
   * {@link STALE_QUANTITY}, since the line it was going to receive over
   * realtime already counts in the other unit. Nothing was written.
   */
  LINE_UNIT_MISMATCH: 'line_unit_mismatch',
  /**
   * A rename would merge two lines that count in different units (plan 0246,
   * section 3.3 and M5).
   *
   * Refused rather than summed: converting grams to pieces needs a product,
   * and a merge has none to prefer. The client keeps the two lines and says
   * they count in different units.
   */
  LINE_UNIT_DIFFERS: 'line_unit_differs',
  /**
   * The unit named is not one the line's products can serve (plan 0246,
   * section 4.2 and M3).
   *
   * `details.offered` lists the units `lineUnitsOf` answers for the line, so
   * the client can draw the choice it does allow. A free text line is never
   * refused: it counts in any of the three units (the owner, 2026-11-17).
   */
  LINE_UNIT_NOT_OFFERED: 'line_unit_not_offered',
  /**
   * The brand label has no letters and no digits, so it makes no key (plan
   * 0115, section 5.3).
   *
   * Its own code rather than a plain {@link VALIDATION_FAILED}, because the
   * sentence the back office shows is particular and short: "The label needs at
   * least one letter or digit." `-` and `---` are the real cases, and they
   * arrive from a suggestion row the operator pressed Register on.
   */
  BRAND_LABEL_EMPTY: 'brand_label_empty',
  /**
   * Another brand already holds the key this label makes (plan 0115,
   * section 5.3).
   *
   * Its own code rather than a plain {@link CONFLICT}, because the client's
   * reaction is to link to the brand that holds it: the holder's id travels in
   * the envelope's `details`, so the panel can offer to open it rather than only
   * say no.
   */
  BRAND_KEY_TAKEN: 'brand_key_taken',
  /**
   * A brand was pointed at itself (plan 0124, section 3).
   *
   * Its own code rather than a plain {@link VALIDATION_FAILED}, because the
   * sentence is particular and the fix is obvious once it is said: a brand is
   * already itself, so there is nothing to link.
   */
  BRAND_LINK_TO_SELF: 'brand_link_to_self',
  /**
   * The link would make a chain of links, which is refused (plan 0124,
   * section 3).
   *
   * Either the target is itself a spelling of some third brand, or brands
   * already point at the one being linked. The brand that breaks the rule
   * travels in the envelope's `details` as `brandId`, so the back office can
   * offer to open it rather than only say no.
   */
  BRAND_LINK_TOO_DEEP: 'brand_link_too_deep',
  /**
   * A brand was given both a private label chain and a link (plan 0124,
   * section 2).
   *
   * A linked brand owns no chain: the canonical brand's chain is the one that
   * counts, so holding a second answer on the linked row would be two answers
   * to one question.
   */
  BRAND_LINK_OWNS_NO_CHAIN: 'brand_link_owns_no_chain',
  /**
   * A brand that is a spelling of another was renamed onto a different key
   * (plan 0124, section 4).
   *
   * Its key is what the products printed with it carry, and it is the only
   * thing that can bring them back when the link is undone. Renaming a linked
   * brand from `DEBORAH 48H` to `Deborah 72H` is therefore not a correction of
   * one spelling but the claim that a second spelling exists, and a second
   * spelling is a second brand. Capitals and spacing keep the key, so they are
   * still allowed.
   */
  BRAND_LINK_KEEPS_KEY: 'brand_link_keeps_key',
  /**
   * A brand that is nobody's spelling was asked to be deleted (plan 0124).
   *
   * **Nothing raises this any more.** Such a brand is now deleted when nothing
   * points at it and refused with {@link BRAND_IN_USE} when something does. The
   * code stays in the list because clients were built against it, and a code
   * that leaves the list breaks their build for no gain.
   */
  BRAND_NOT_LINKED: 'brand_not_linked',
  /**
   * A brand was given its own key as a homonym (plan 0178).
   *
   * A homonym says that a printed key also names this brand, beside the brand
   * that holds the key. A brand's own key already names it, so the row would
   * say nothing, and it would make the brand answer twice for one printed
   * name.
   */
  BRAND_HOMONYM_IS_OWN_KEY: 'brand_homonym_is_own_key',
  /**
   * A brand was asked to be deleted while something still points at it (the
   * follow up of plan 0178).
   *
   * A brand that is nobody's spelling may be deleted, and only when no product
   * holds it and no spelling is linked to it. The delete never decides for a
   * product: it does not unbrand one and it does not move one to another
   * brand. A person moves the products and the spellings first, and the counts
   * that say how many are left travel in the envelope's `details` as
   * `itemCount` and `linkCount`.
   */
  BRAND_IN_USE: 'brand_in_use',
  /**
   * A batch that asked for registered brands named a label the registry does
   * not hold, and that is not a spelling of a brand it holds (plan 0237,
   * section 3.6). Only a batch that sends `requireRegisteredBrands` meets it.
   * The labels that failed travel in `details`, and nothing is written.
   */
  BRAND_UNREGISTERED: 'brand_unregistered',
  /**
   * A discovered place is already imported, and the write asked to import it
   * again or to reject it (plan 0152, section 5).
   *
   * Removing an imported shop is a catalog act on the location, not a queue
   * act on the place, so reject refuses it rather than leaving a rejected row
   * that still points at a live shop.
   */
  PLACE_ALREADY_IMPORTED: 'place_already_imported',
  /**
   * The catalog already holds a shop this place may be (plan 0152, section 2).
   *
   * Nothing was written. The candidates travel in the envelope's `details` as
   * `candidates`, each with the rung that found it, so the back office can
   * offer to link one or to create a new shop anyway.
   */
  PLACE_MATCHES_LOCATION: 'place_matches_location',
  /**
   * A link named a shop of one chain for a place that resolves to another
   * (plan 0193).
   *
   * Nothing was written. The chain the place resolves to travels in
   * `details` as `chain`, with its id and its name, so the back office can
   * ask once and send `acrossChains`. A place that resolves to no chain never
   * gets this: the shop a person named is then the statement.
   */
  PLACE_NAMES_ANOTHER_CHAIN: 'place_names_another_chain',
  /**
   * The run declared a price scope the chain does not hold (plan 0152,
   * section 1). The key travels in `details` as `scopeKey`, so the operator
   * can create that scope first.
   */
  SCOPE_NOT_FOUND: 'scope_not_found',
  /**
   * The write would make a third level of the category tree (plan 0166, rule
   * R1).
   *
   * Either the parent named is itself a child, or the row being given a parent
   * is a root that already has children. The row that breaks the rule travels in
   * the envelope's `details` as `categoryId`.
   */
  CATEGORY_TOO_DEEP: 'category_too_deep',
  /**
   * A product was put on a root, or a child holding products was made a root
   * (plan 0166, rule R2). A product sits on a leaf, and a leaf is a row with a
   * parent. The root named travels in `details` as `categoryId`.
   */
  CATEGORY_NOT_A_LEAF: 'category_not_a_leaf',
  /**
   * A product was created with no category, or an edit emptied its set (plan
   * 0166, rule R3). Every product has at least one.
   */
  ITEM_NEEDS_A_CATEGORY: 'item_needs_a_category',
  /**
   * A product was given an EAN that is not a real barcode (plan 0184): not 8,
   * 12, 13 or 14 digits, a wrong check digit, or a code a shop prints on its
   * own scales (13 digits starting with 2).
   *
   * Its own code rather than a plain {@link VALIDATION_FAILED}, because the
   * sentence is particular: the operator typed a number that looks like a
   * barcode, and has to be told that this one names no product. Only a write
   * that sets or changes the EAN meets it. A product that already holds such
   * a code still loads and still saves every other field.
   */
  ITEM_EAN_INVALID: 'item_ean_invalid',
  /**
   * A barcode was given to a product while another product holds it (plan
   * 0185). A product has several barcodes, and a barcode names one product.
   *
   * Its own code rather than a plain {@link CONFLICT}, because it is the one
   * conflict a queue decision can meet that a person has to settle: the row
   * prints a barcode the catalog already knows as another product, so either
   * the row belongs to that product or the barcode sits on the wrong one. The
   * barcode and the product that holds it travel in `details`.
   */
  ITEM_EAN_HELD: 'item_ean_held',
  /**
   * A product edit stated what it expected the product to hold, and the
   * product holds something else (plan 0237, section 3.2).
   *
   * Its own code rather than a plain {@link CONFLICT}, because the operator
   * has to act on it in a particular way: read the product again, and decide
   * whether the edit still holds. The products that failed, each field that
   * differed and the value the product holds travel in `details`. One failure
   * refuses the whole batch, and nothing is written.
   */
  ITEM_EXPECTATION_FAILED: 'item_expectation_failed',
  /**
   * A product write would store `LITER` or `PACK` (plan 0237, section 3.3,
   * and rule R9 of the first catalog's register).
   *
   * A product is stored in a base unit: a volume in `MILLILITER` and a count
   * in `UNIT`. The unit that was sent and the unit and size it becomes travel
   * in `details`, so the operator sends that instead.
   */
  ITEM_UNIT_NOT_BASE: 'item_unit_not_base',
  /**
   * A product write would store a `KILOGRAM` with a size (plan 0237, section
   * 3.3, and rule R9). A `KILOGRAM` product is sold by weight and has no size;
   * a weight is stored in `GRAM`. The grams the size would be travel in
   * `details`.
   */
  ITEM_KILOGRAM_HAS_SIZE: 'item_kilogram_has_size',
  /**
   * A product write would store an approximate weight beside a size, or a
   * weight that is not above zero (plan 0244, section 3.2). A product has a
   * size or a weight, never both. The weight, the size and the unit travel in
   * `details`.
   */
  ITEM_APPROX_WEIGHT_BESIDE_SIZE: 'item_approx_weight_beside_size',
  /**
   * A product write would store a step off the list, or a step on a product
   * that is not sold by the kilo (plan 0261, section 2.2 and S3). An
   * edit that makes a stepped product a pack or a piece sends a null step
   * with it. The step, the allowed steps, the unit, the size and the weight
   * travel in `details`.
   */
  ITEM_QUANTITY_STEP_NOT_ALLOWED: 'item_quantity_step_not_allowed',
  /**
   * A product write would store a piece count off its bounds, on a product
   * without a fixed size in `GRAM` or `MILLILITER` (or beside a weight), or
   * not above its pack count (plan 0278, section 2). An edit that takes a
   * product with pieces out of those rules sends a null piece count with it.
   * The piece count, the pack count, the size and the unit travel in
   * `details`.
   */
  ITEM_PIECE_COUNT_NOT_ALLOWED: 'item_piece_count_not_allowed',
  /**
   * The product was merged into another one (plan 0239). A merge names it
   * as the product to merge or as the survivor, or a delete names it. A
   * merged row is the record of the merge and is never merged again or
   * deleted. The survivor travels in `details`.
   */
  ITEM_MERGED: 'item_merged',
  /**
   * Both products of a merge hold a bound queue row of one chain (plan 0239,
   * section 1.1, and rule R28 of the first catalog's register). The survivor
   * would hold two articles of that chain. The same request with
   * `allowSecondArticle` merges them. The chains travel in `details`.
   */
  ITEM_MERGE_TWO_ARTICLES_ONE_CHAIN: 'item_merge_two_articles_one_chain',
  /**
   * The two products of a merge differ in `unitSize`, `defaultUnit` or
   * `approxWeight` (plan 0239, section 1.1, and plan 0244, section 3.5). A
   * different format is a different product by the
   * curation rules. The same request with `allowFormatDifference` merges
   * them. Both formats travel in `details`.
   */
  ITEM_MERGE_FORMAT_DIFFERS: 'item_merge_format_differs',
  /**
   * A product that something still names was asked to be deleted (plan 0239,
   * section 4): a price, a product merged into it, a harvester queue row or a
   * shopper's list line. Catalog cannot choose a survivor, so the answer is a
   * merge. The counts travel in `details`, and nothing is deleted.
   */
  ITEM_IN_USE: 'item_in_use',
  /**
   * A category that has children or products was asked to be deleted (plan
   * 0166, rule R4). Move them first: nothing deletes a category that holds
   * something.
   */
  CATEGORY_IN_USE: 'category_in_use',
  /**
   * An id or a slug names no category (plan 0166, section 3). Its own code
   * rather than a plain {@link NOT_FOUND}, because on a product write the
   * missing thing is a value in the body and not the route's resource. The ids
   * or slugs that matched nothing travel in `details` as `unknown`.
   */
  CATEGORY_NOT_FOUND: 'category_not_found',
  /**
   * An id names no shop section (plan 0167, section 4).
   *
   * Its own code rather than a plain {@link NOT_FOUND}, for the reason
   * {@link CATEGORY_NOT_FOUND} gives: on the order of a shop the missing
   * thing is a value in the body, not the route's resource. The ids that
   * matched nothing travel in `details` as `unknown`.
   */
  SECTION_NOT_FOUND: 'section_not_found',
  /**
   * The order of a shop named a section of another shop (plan 0200).
   *
   * A section belongs to one shop, and the order of a shop holds only its own
   * sections. The sections that broke the rule travel in `details` as
   * `sectionIds`. It replaces `section_of_another_chain`, which no write can
   * answer since a chain has no sections.
   */
  SECTION_OF_ANOTHER_SHOP: 'section_of_another_shop',
  /**
   * The shop already has a section with this slug (plan 0167, section 1, and
   * plan 0200).
   *
   * Two sections named "Frescos" in one shop is an operator error worth
   * refusing. Two shops of one chain can both hold the slug. The holder's id
   * travels in `details` as `sectionId`, so the back office can offer to open
   * it rather than only say no.
   */
  SECTION_SLUG_TAKEN: 'section_slug_taken',
  /**
   * A shop was given an external reference that another shop holds (plan
   * 0195).
   *
   * The catalog holds one shop for each reference, across chains and
   * providers. Nothing was written. The reference travels in `details` as
   * `externalRef`, and the shop that holds it as `heldBy`, with its id, its
   * chain, its label and its address, so the back office can name that shop.
   */
  LOCATION_EXTERNAL_REF_TAKEN: 'location_external_ref_taken',
  /**
   * `GET /v1/catalog/items` was sent `locationId` beside another way of saying
   * where a price comes from, or beside a `soldBy` naming another chain (plan
   * 0170, section 4).
   *
   * A read at one shop is priced at that shop's scope alone and lists that
   * shop's chain alone, so a `priceScopeId`, `postalCode`, `supermarketId`,
   * `profileId` or foreign `soldBy` beside it asks two questions at once, and
   * answering either would ignore the other.
   */
  CATALOG_LOCATION_EXCLUSIVE: 'catalog_location_exclusive',
  /**
   * An id names no shop (plan 0170, section 4). Its own code rather than a
   * plain {@link NOT_FOUND}, because on the catalog read the missing thing is
   * a query parameter and not the route's resource.
   */
  SUPERMARKET_LOCATION_NOT_FOUND: 'supermarket_location_not_found',
  /**
   * The caller's account does not hold the permission this route needs (plan
   * 0175).
   *
   * A 403 like {@link FORBIDDEN}, so it never signs anybody out, and a code of
   * its own because the client's reaction is particular: hide the control that
   * led here, and refresh its token once in case a role was granted since. The
   * permission's name is published in `details.permission`, never a role name.
   */
  PERMISSION_REQUIRED: 'permission_required',
  /**
   * An operator tried to give a guest a role (plan 0175). A guest is a
   * temporary account and holds none; it keeps an empty set when it upgrades,
   * and a role is granted to the registered account afterwards.
   */
  GUEST_HAS_NO_ROLES: 'guest_has_no_roles',
  /**
   * An entry was built on a walk that has moved on since (plan 0168, section
   * 2): its `baseSeq` is not the walk's `lastSeq`. Two phones on one walk see
   * this, and the second reloads. The current `lastSeq` is published in
   * `details.lastSeq`.
   */
  WALK_CHANGED: 'walk_changed',
  /**
   * The document a walk entry folds to does not pass `validateShopMapV2` (plan
   * 0168). The problems are published in `details.problems`, each with its
   * code and the id of the area or mark it names.
   */
  SHOP_MAP_INVALID: 'shop_map_invalid',
  /**
   * A walk entry, or the document it folds to, is over its size cap (plan
   * 0168: 256 KB per entry, 2 MB per document). `details.limit` says which
   * (`entry` or `document`) and `details.maxBytes` the cap.
   */
  SHOP_MAP_TOO_LARGE: 'shop_map_too_large',
  /**
   * Support sessions are switched off in this deployment (plan 0194), so an
   * operator cannot start one. A 403: the operator is known, and the
   * deployment does not allow the action.
   */
  IMPERSONATION_DISABLED: 'impersonation_disabled',
  /**
   * The handoff code of a support session was not accepted (plan 0194). One
   * answer for a missing, used, old or ended code, so that the answer says
   * nothing about which.
   */
  IMPERSONATION_CODE_INVALID: 'impersonation_code_invalid',
  /**
   * The token belongs to a support session that is over (plan 0194): ended by
   * the operator, past its deadline, or held by an operator who is disabled.
   *
   * A 401, and a code of its own. The token is dead and no refresh revives
   * it, so the client ends the session. It tells the operator that the
   * support session ended, which `unauthorized` cannot say.
   */
  IMPERSONATION_ENDED: 'impersonation_ended',
  /**
   * A support session called a route that only the person may use (plan
   * 0194): deleting the account, upgrading it, linking Google, giving a
   * household away, sending mail to the address of the person, or signing in
   * with a reset link (plan 0210). A 403, so the session stays.
   */
  IMPERSONATION_NOT_ALLOWED: 'impersonation_not_allowed',
  /**
   * The caller asked to end a support session with a token that belongs to
   * none (plan 0194).
   */
  NOT_IMPERSONATING: 'not_impersonating',
  /**
   * A sign in link was opened while another account is signed in, and the
   * grant is still live (plan 0210, target state 5). Nothing was spent. The
   * client asks whether to leave the account it has, and sends the request
   * again with `switchAccount: true` if the person says yes.
   */
  RECOVERY_OTHER_ACCOUNT: 'recovery_other_account',
  /**
   * An operator asked to mail or create a reset grant for an account with no
   * email address: a guest (plan 0210, target state 7). There is nobody to
   * mail, and a link for a guest is a feature of its own.
   */
  RECOVERY_NEEDS_EMAIL: 'recovery_needs_email',
  /**
   * An operator asked to mail or create a reset grant for an account with no
   * password, one that signs in with Google alone (plan 0210, decision D3).
   * The reset half would give it a first password, which nobody asked for.
   */
  RECOVERY_NEEDS_PASSWORD: 'recovery_needs_password',
  /**
   * A request carried an `acceptedTermsVersion` that is not the current
   * effective version of the Terms (plan 0231, section 4.3). The person read
   * a text that is no longer the text. `details.currentVersion` names the one
   * to draw instead. Refused whether or not acceptance is required.
   */
  TERMS_VERSION_STALE: 'terms_version_stale',
  /**
   * A path that creates an account carried no `acceptedTermsVersion`, and
   * this deployment requires acceptance (plan 0231, section 4.3).
   * `details.currentVersion` names the version to accept.
   */
  TERMS_ACCEPTANCE_MISSING: 'terms_acceptance_missing',
  /**
   * A Google ID token from the Android app could not sign anybody in (plan
   * 0238, decision D4): a bad signature, another audience or issuer, a token
   * past its expiry, an address Google has not verified, a nonce that is
   * missing, unknown or spent, or a caller who is not the one the nonce names.
   * One code for every check, so a caller learns nothing about which failed.
   */
  INVALID_GOOGLE_TOKEN: 'invalid_google_token',
  /**
   * A silent Google sign in met a Google account that does not already open
   * an account here (plan 0238, decision D3). Nothing was created, linked or
   * accepted. The app shows its Google button, and a sign in the person
   * presses can do what a silent one may not.
   */
  GOOGLE_SIGN_IN_NEEDS_CONSENT: 'google_sign_in_needs_consent',
  /**
   * A person's assistant allowance, or the deployment's ceiling, would not
   * fit this turn (plan 0234, section 8.1). No provider was called.
   *
   * Its own code and not {@link RATE_LIMITED}, because the client's answer is
   * different: `rate_limited` is a countdown in seconds (rule A5), and this one
   * is "come back tomorrow" or "the assistant is resting". It carries no
   * `retryAfterSeconds`, so a client that reads only that field shows nothing
   * wrong rather than a twelve hour countdown. `details` names `scope`,
   * `period`, `limit` and `resetsAt`.
   */
  ASSISTANT_ALLOWANCE_REACHED: 'assistant_allowance_reached',
  /**
   * A shopper asked for a fresh price of one product, and nothing can fetch it
   * (harvester plan 0216, section 7.1): refreshes are off on this cluster, the
   * harvester never priced the product at that scope, the chain is off or
   * cannot fetch one product alone, or the chain keeps refusing. Nothing was
   * fetched. `details.reason` names which, and the client decides the words.
   */
  PRICE_NOT_REFRESHABLE: 'price_not_refreshable',
  /**
   * A change or a revoke named an invite link that no longer works: it was
   * revoked, its end passed or its limit was reached (backend plan 0287,
   * section 9). Nothing was written. The client reads the history again.
   */
  INVITE_LINK_NOT_WORKING: 'invite_link_not_working',
  /**
   * A change asked for a limit of people at or below the number who already
   * used the link (backend plan 0287, section 9). Nothing was written.
   */
  INVITE_LINK_LIMIT_BELOW_USES: 'invite_link_limit_below_uses',
  /**
   * An invite link that does not work, for a preview or a join: it ended, was
   * revoked, is used up or never existed (backend plan 0288, section 1). One
   * code for all four, so a dead link and an invented one read the same.
   */
  INVITE_LINK_NOT_FOUND: 'invite_link_not_found',
  INTERNAL: 'internal',
} as const;

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

/**
 * 426 Upgrade Required, named here because Nest does not name it.
 *
 * `HttpStatus` stops at 424 Failed Dependency and resumes at 428 Precondition
 * Required, so the enum has no member for 426 to import. Reaching for one is
 * worse than a missing constant: it fails the type check, and wherever the type
 * check is skipped it reads as `undefined` at runtime, which would leave a
 * refused client with whatever status the response layer makes of nothing.
 *
 * The cast keeps the map below typed as statuses rather than widening it to
 * `number`, which is the property that stops an unrelated integer landing there.
 */
const UPGRADE_REQUIRED = 426 as HttpStatus;

/**
 * The single source of truth mapping each code to its HTTP status. The gateway
 * uses it to translate a broker error into a response status; the exception
 * filter uses it for locally thrown domain exceptions.
 */
export const ERROR_STATUS: Record<ErrorCode, HttpStatus> = {
  [ERROR_CODES.VALIDATION_FAILED]: HttpStatus.BAD_REQUEST,
  [ERROR_CODES.UNAUTHORIZED]: HttpStatus.UNAUTHORIZED,
  // 401 and not 403, so a client that has read "refused" from a 401 since plan
  // 0051 keeps reading it. The code is what tells it the account is not at fault.
  [ERROR_CODES.NOT_A_PARTICIPANT]: HttpStatus.UNAUTHORIZED,
  // The same status as the code above it, on the same reasoning: the account is
  // not at fault, so a client must not sign anybody out over it (plan 0140).
  [ERROR_CODES.PARTICIPANT_EXPIRED]: HttpStatus.UNAUTHORIZED,
  [ERROR_CODES.FORBIDDEN]: HttpStatus.FORBIDDEN,
  [ERROR_CODES.NOT_FOUND]: HttpStatus.NOT_FOUND,
  [ERROR_CODES.CONFLICT]: HttpStatus.CONFLICT,
  [ERROR_CODES.RATE_LIMITED]: HttpStatus.TOO_MANY_REQUESTS,
  // 501 rather than 503 or 404. 503 says "try again later", which is wrong for a
  // deployment that will never have Google. 404 says the route does not exist,
  // which contradicts keeping it in the published document. 501 is exactly "this
  // server does not implement that", which is the truth.
  [ERROR_CODES.NOT_CONFIGURED]: HttpStatus.NOT_IMPLEMENTED,
  // 426 rather than 400 or 403. The request may have been valid and the caller may
  // be perfectly authorised; what is wrong is the software that sent it, and
  // "Upgrade Required" is the one status that says exactly that.
  [ERROR_CODES.CLIENT_TOO_OLD]: UPGRADE_REQUIRED,
  // 409 rather than 400. The request was well formed and the caller is allowed
  // to make it; what refuses it is the state of the basket, which is what a
  // conflict is. It stays distinguishable from a plain `conflict` by its code,
  // which is what lets velista say "this basket is finished".
  [ERROR_CODES.BASKET_FINISHED]: HttpStatus.CONFLICT,
  // 409 for the same reason: the request was well formed, and what refuses it
  // is the basket's own shop, which was fixed when the basket was made.
  [ERROR_CODES.BASKET_SHOP_LOCKED]: HttpStatus.CONFLICT,
  // 409 for the same reason: the request was well formed, and what refuses it
  // is a line that is already on the row (plan 0273).
  [ERROR_CODES.BASKET_LINE_ALREADY_IN_ROW]: HttpStatus.CONFLICT,
  // 409 for the same reason: well formed, and refused by the row's lines or
  // by what catalog holds of the product (plan 0273).
  [ERROR_CODES.BASKET_ROW_HAS_NO_PRODUCT]: HttpStatus.CONFLICT,
  [ERROR_CODES.BASKET_PRODUCT_HAS_NO_NAME]: HttpStatus.CONFLICT,
  // 409: well formed, and refused by the approval of a line (plan 0283).
  [ERROR_CODES.BASKET_ROW_SUPERMARKET_LOCKED]: HttpStatus.CONFLICT,
  // 503, which is "try again later": the request was well formed and nothing
  // about the state refuses it, and what failed is a service this one depends
  // on. Never 409, which would say the state is at fault (plan 0273).
  [ERROR_CODES.CATALOG_UNAVAILABLE]: HttpStatus.SERVICE_UNAVAILABLE,
  // 409 for the same reason and apart from it by code: the request was well
  // formed, and what it conflicts with is state that moved underneath it.
  [ERROR_CODES.STALE_QUANTITY]: HttpStatus.CONFLICT,
  // 423 rather than 429. A 429 is a statement about how fast the caller is
  // going, and slowing down fixes it; this one is a statement about the state
  // the account is in, which no amount of waiting between requests changes. It
  // stays apart from `rate_limited` at the status level as well as the code
  // level so a proxy or a log reader sees the difference too.
  [ERROR_CODES.ACCOUNT_LOCKED]: HttpStatus.LOCKED,
  // 400 rather than 404. A 404 on a create route reads as "no such route", and
  // what is wrong here is a value in the body: the code does not exist in the
  // shipped national table, which is a typo (plan 0097, section 6.1).
  [ERROR_CODES.POSTAL_CODE_UNKNOWN]: HttpStatus.BAD_REQUEST,
  // 409 for the ordinary reason: the request was well formed and the caller is
  // allowed to make it, and what refuses it is the state of the row.
  [ERROR_CODES.RUN_IN_PROGRESS]: HttpStatus.CONFLICT,
  // All three 409 for the ordinary reason, and told apart by code because the
  // client does three different things with them: ask, explain, or explain with
  // a number (plan 0112, section 7).
  [ERROR_CODES.LINE_MERGE_REQUIRED]: HttpStatus.CONFLICT,
  [ERROR_CODES.LINE_MERGE_NEEDS_APPROVAL]: HttpStatus.CONFLICT,
  [ERROR_CODES.LINE_MERGE_TOO_MANY_PRODUCTS]: HttpStatus.CONFLICT,
  // 409 as `line_merge_required` is: the add was well formed, and what stops
  // it is lines the list already holds, which only the person can choose
  // between (plan 0228).
  [ERROR_CODES.LINE_ADD_NEEDS_CHOICE]: HttpStatus.CONFLICT,
  [ERROR_CODES.LINE_CATEGORY_TAKEN]: HttpStatus.CONFLICT,
  // 409 for both, as `stale_quantity` is: the request is well formed, and what
  // refuses it is the unit the line already counts in (plan 0246).
  [ERROR_CODES.LINE_UNIT_MISMATCH]: HttpStatus.CONFLICT,
  [ERROR_CODES.LINE_UNIT_DIFFERS]: HttpStatus.CONFLICT,
  // 422 rather than 409 or 400. The body is valid against every schema, and
  // no state of the line will ever accept it: the unit is one its products
  // cannot be counted in, which is a semantic refusal of the value (plan 0246,
  // section 4.2).
  [ERROR_CODES.LINE_UNIT_NOT_OFFERED]: HttpStatus.UNPROCESSABLE_ENTITY,
  // 400, because what is wrong is a value in the body: a label of punctuation
  // makes no key, so there is nothing to register (plan 0115, section 5.3).
  [ERROR_CODES.BRAND_LABEL_EMPTY]: HttpStatus.BAD_REQUEST,
  // 409 for the ordinary reason: the request was well formed and the caller is
  // allowed to make it, and what refuses it is a row that already exists.
  [ERROR_CODES.BRAND_KEY_TAKEN]: HttpStatus.CONFLICT,
  // 400 for both of these, because what is wrong is a value in the body: a
  // brand cannot be its own spelling, and a linked brand cannot also carry a
  // chain (plan 0124, sections 2 and 3).
  [ERROR_CODES.BRAND_LINK_TO_SELF]: HttpStatus.BAD_REQUEST,
  [ERROR_CODES.BRAND_LINK_OWNS_NO_CHAIN]: HttpStatus.BAD_REQUEST,
  // 409 rather than 400, because the request is well formed and what refuses it
  // is a link some other row already holds.
  [ERROR_CODES.BRAND_LINK_TOO_DEEP]: HttpStatus.CONFLICT,
  // 409 for the same reason: the label is a perfectly good label, and what
  // refuses it is that this row is a spelling of another brand.
  [ERROR_CODES.BRAND_LINK_KEEPS_KEY]: HttpStatus.CONFLICT,
  // 409 again: the request is well formed and the caller may make it, and what
  // refuses it is that this brand is not a spelling of anything.
  [ERROR_CODES.BRAND_NOT_LINKED]: HttpStatus.CONFLICT,
  // 400, because what is wrong is a value in the body: the printed key is the
  // brand's own key (plan 0178).
  [ERROR_CODES.BRAND_HOMONYM_IS_OWN_KEY]: HttpStatus.BAD_REQUEST,
  // 409: the request is well formed and the caller may make it, and what
  // refuses it is the products and the spellings that still point at the brand.
  [ERROR_CODES.BRAND_IN_USE]: HttpStatus.CONFLICT,
  // 409: the label is a well formed label, and what refuses it is the state
  // of the registry, which a person changes (plan 0237, section 3.6).
  [ERROR_CODES.BRAND_UNREGISTERED]: HttpStatus.CONFLICT,
  // All three 409: the request is well formed, and what refuses it is the
  // state of the place, of the catalog's shops, or of the chain's scopes
  // (plan 0152).
  [ERROR_CODES.PLACE_ALREADY_IMPORTED]: HttpStatus.CONFLICT,
  [ERROR_CODES.PLACE_MATCHES_LOCATION]: HttpStatus.CONFLICT,
  // 409 for the same reason (plan 0193): what refuses the link is the chain
  // the place resolves to, and the same request with `acrossChains` succeeds.
  [ERROR_CODES.PLACE_NAMES_ANOTHER_CHAIN]: HttpStatus.CONFLICT,
  [ERROR_CODES.SCOPE_NOT_FOUND]: HttpStatus.CONFLICT,
  // 409 for the three rules of the tree that turn on another row (plan 0166):
  // the request is well formed, and what refuses it is where the named rows
  // sit, or what they hold.
  [ERROR_CODES.CATEGORY_TOO_DEEP]: HttpStatus.CONFLICT,
  [ERROR_CODES.CATEGORY_NOT_A_LEAF]: HttpStatus.CONFLICT,
  [ERROR_CODES.CATEGORY_IN_USE]: HttpStatus.CONFLICT,
  // 400, because what is wrong is a value in the body: an empty list.
  [ERROR_CODES.ITEM_NEEDS_A_CATEGORY]: HttpStatus.BAD_REQUEST,
  // 400 for the same reason: what is wrong is a value in the body, a number
  // that is not a barcode (plan 0184).
  [ERROR_CODES.ITEM_EAN_INVALID]: HttpStatus.BAD_REQUEST,
  // 409: the barcode is a real one, and another product holds it (plan 0185).
  [ERROR_CODES.ITEM_EAN_HELD]: HttpStatus.CONFLICT,
  // 409 like `stale_quantity`: the request is well formed, and the product
  // moved under the caller since it was read (plan 0237, section 3.2).
  [ERROR_CODES.ITEM_EXPECTATION_FAILED]: HttpStatus.CONFLICT,
  // 400 for both: what is wrong is a value in the body, a unit the catalog
  // does not store (plan 0237, section 3.3).
  [ERROR_CODES.ITEM_UNIT_NOT_BASE]: HttpStatus.BAD_REQUEST,
  [ERROR_CODES.ITEM_KILOGRAM_HAS_SIZE]: HttpStatus.BAD_REQUEST,
  // 400 as well: the weight and the size are values of one body (plan 0244).
  [ERROR_CODES.ITEM_APPROX_WEIGHT_BESIDE_SIZE]: HttpStatus.BAD_REQUEST,
  // 400 too: the step and the size fields are values of one body (plan 0261).
  [ERROR_CODES.ITEM_QUANTITY_STEP_NOT_ALLOWED]: HttpStatus.BAD_REQUEST,
  // 400 as well: the counts and the size are values of one body (plan 0278).
  [ERROR_CODES.ITEM_PIECE_COUNT_NOT_ALLOWED]: HttpStatus.BAD_REQUEST,
  // All four 409: the request is well formed and the caller may make it, and
  // what refuses it is the state of the products (plan 0239).
  [ERROR_CODES.ITEM_MERGED]: HttpStatus.CONFLICT,
  [ERROR_CODES.ITEM_MERGE_TWO_ARTICLES_ONE_CHAIN]: HttpStatus.CONFLICT,
  [ERROR_CODES.ITEM_MERGE_FORMAT_DIFFERS]: HttpStatus.CONFLICT,
  [ERROR_CODES.ITEM_IN_USE]: HttpStatus.CONFLICT,
  // 404, the way an unknown group id on a product write is refused, and the
  // status a read of one missing category answers with too.
  [ERROR_CODES.CATEGORY_NOT_FOUND]: HttpStatus.NOT_FOUND,
  // Plan 0167: 404 the way an unknown category is, and 409 for the two that
  // turn on another row: which shop a section belongs to (plan 0200), and
  // which section already holds a slug.
  [ERROR_CODES.SECTION_NOT_FOUND]: HttpStatus.NOT_FOUND,
  [ERROR_CODES.SECTION_OF_ANOTHER_SHOP]: HttpStatus.CONFLICT,
  [ERROR_CODES.SECTION_SLUG_TAKEN]: HttpStatus.CONFLICT,
  // 409: the reference is well formed, and another shop holds it (plan 0195).
  [ERROR_CODES.LOCATION_EXTERNAL_REF_TAKEN]: HttpStatus.CONFLICT,
  // Plan 0170: a malformed combination of query parameters, and a shop that
  // does not exist.
  [ERROR_CODES.CATALOG_LOCATION_EXCLUSIVE]: HttpStatus.BAD_REQUEST,
  [ERROR_CODES.SUPERMARKET_LOCATION_NOT_FOUND]: HttpStatus.NOT_FOUND,
  // Plan 0175: 403 because the caller is known and not allowed, which is what
  // a forbidden is, and never 401, which would sign them out.
  [ERROR_CODES.PERMISSION_REQUIRED]: HttpStatus.FORBIDDEN,
  // 409 for the ordinary reason: the request is well formed and the operator
  // may make it, and what refuses it is the kind of account it names.
  [ERROR_CODES.GUEST_HAS_NO_ROLES]: HttpStatus.CONFLICT,
  // Plan 0168: a stale base is the state moving under the caller, a 409 like
  // `stale_quantity`. A document that does not validate, or is too large, is a
  // well formed request whose content is refused, which is what a 422 is.
  [ERROR_CODES.WALK_CHANGED]: HttpStatus.CONFLICT,
  [ERROR_CODES.SHOP_MAP_INVALID]: HttpStatus.UNPROCESSABLE_ENTITY,
  [ERROR_CODES.SHOP_MAP_TOO_LARGE]: HttpStatus.UNPROCESSABLE_ENTITY,
  // Plan 0194. Both 403 for the reason `permission_required` is: the caller is
  // known and the action is refused, and a 401 would end the session.
  [ERROR_CODES.IMPERSONATION_DISABLED]: HttpStatus.FORBIDDEN,
  [ERROR_CODES.IMPERSONATION_NOT_ALLOWED]: HttpStatus.FORBIDDEN,
  // 400, the status every other single use token answers a bad value with.
  [ERROR_CODES.IMPERSONATION_CODE_INVALID]: HttpStatus.BAD_REQUEST,
  // 401 on purpose: the credential is dead, and the client must drop it.
  [ERROR_CODES.IMPERSONATION_ENDED]: HttpStatus.UNAUTHORIZED,
  // 409: the request is well formed, and what refuses it is the kind of
  // session the token belongs to.
  [ERROR_CODES.NOT_IMPERSONATING]: HttpStatus.CONFLICT,
  // Plan 0210. All three 409: the request is well formed, and what refuses
  // it is the session the caller holds, or the kind of account it names.
  [ERROR_CODES.RECOVERY_OTHER_ACCOUNT]: HttpStatus.CONFLICT,
  [ERROR_CODES.RECOVERY_NEEDS_EMAIL]: HttpStatus.CONFLICT,
  [ERROR_CODES.RECOVERY_NEEDS_PASSWORD]: HttpStatus.CONFLICT,
  // 409: the text moved under the person, as a stale quantity does. 400: the
  // request is incomplete for this deployment (plan 0231, section 4.3).
  [ERROR_CODES.TERMS_VERSION_STALE]: HttpStatus.CONFLICT,
  [ERROR_CODES.TERMS_ACCEPTANCE_MISSING]: HttpStatus.BAD_REQUEST,
  // 401: the credential the app presented proves nobody. 409: the request is
  // well formed, and what refuses it is the state of the accounts, which only
  // a sign in the person presses may change (plan 0238).
  [ERROR_CODES.INVALID_GOOGLE_TOKEN]: HttpStatus.UNAUTHORIZED,
  [ERROR_CODES.GOOGLE_SIGN_IN_NEEDS_CONSENT]: HttpStatus.CONFLICT,
  // 429 beside `rate_limited` and apart from it by code: both say "not now",
  // and only that one says how many seconds (plan 0234, section 8.1).
  [ERROR_CODES.ASSISTANT_ALLOWANCE_REACHED]: HttpStatus.TOO_MANY_REQUESTS,
  // 409: the request is well formed, and what refuses it is the state of the
  // chain or of the product (plan 0216, section 7.1). A cooldown is a 429
  // `rate_limited` instead, with the wait.
  [ERROR_CODES.PRICE_NOT_REFRESHABLE]: HttpStatus.CONFLICT,
  // Both 409: the request is well formed, and what refuses it is the state of
  // the link, which moved under the caller (backend plan 0287, section 9).
  [ERROR_CODES.INVITE_LINK_NOT_WORKING]: HttpStatus.CONFLICT,
  [ERROR_CODES.INVITE_LINK_LIMIT_BELOW_USES]: HttpStatus.CONFLICT,
  [ERROR_CODES.INVITE_LINK_NOT_FOUND]: HttpStatus.NOT_FOUND,
  [ERROR_CODES.INTERNAL]: HttpStatus.INTERNAL_SERVER_ERROR,
};
