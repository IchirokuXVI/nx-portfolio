/**
 * The entity shaped objects the fixtures produce (plan 0013, section 1).
 *
 * These are plain, framework free interfaces that mirror the columns of the
 * service entities WITHOUT importing them: the entity classes live inside each
 * app (auth / core / catalog) and are not importable across the app boundary, so
 * the fixtures library depends only on `@portfolio/luna-shopper/contracts` for
 * the shared enums and localized text. Each service's seeder maps these onto its
 * own `repo.create(...)` calls.
 *
 * Secrets are carried in their pre hash form: a credential holds a plaintext
 * `password`, which the auth seeder hashes with argon2 before insert, so the
 * stored hash is genuinely valid rather than a hand written constant that drifts.
 */

import type {
  AuthProvider,
  LineApprovalStatus,
  ListPermission,
  LocalizedSynonyms,
  LocalizedText,
  MembershipStatus,
  MergeRequestStatus,
  PriceScopeKind,
  PriceSourceKind,
  UnitOfMeasure,
  UserKind,
  ZoneRole,
  ZoneStatus,
} from '@portfolio/luna-shopper/contracts';

// --- Auth half ---------------------------------------------------------------

export interface SeedUser {
  id: string;
  kind: UserKind;
  email: string | null;
  emailVerifiedAt: Date | null;
  displayName: string | null;
  /** The global username (plan 0018): never null, and not unique. */
  username: string;
}

export interface SeedCredential {
  id: string;
  userId: string;
  /** Plaintext; the auth seeder hashes it with argon2id before insert. */
  password: string;
}

export interface SeedOAuthIdentity {
  id: string;
  userId: string;
  provider: AuthProvider;
  providerUserId: string;
}

export interface AuthSeed {
  users: SeedUser[];
  credentials: SeedCredential[];
  oauthIdentities: SeedOAuthIdentity[];
}

// --- Core half ---------------------------------------------------------------

export interface SeedZone {
  id: string;
  name: string;
  config: Record<string, unknown>;
  status: ZoneStatus;
  ownerUserId: string | null;
  markedForDeletionAt: Date | null;
}

/**
 * One invite link of a group (backend plan 0287), the only way into a group
 * since backend plan 0289. The defaults of {@link makeInviteLink} make a link
 * that works: no end, no limit, not revoked.
 */
export interface SeedInviteLink {
  id: string;
  zoneId: string;
  token: string;
  createdByUserId: string;
  createdByUsername: string;
  ttlSeconds: number | null;
  expiresAt: Date | null;
  maxUses: number | null;
  useCount: number;
  requiresApproval: boolean;
  revokedAt: Date | null;
  revokedByUserId: string | null;
}

export interface SeedMembership {
  id: string;
  zoneId: string;
  userId: string;
  username: string;
  role: ZoneRole;
  status: MembershipStatus;
  approvedByUserId: string | null;
}

export interface SeedList {
  id: string;
  zoneId: string;
  name: string;
  createdByUserId: string;
  /** Whether a new line arrives already approved (plan 0037, section 3). */
  autoApproveLines: boolean;
  /**
   * Whether the list is open to every approved member of its zone, people who
   * join later included (plan 0042, section 2.1).
   */
  sharedWithZone: boolean;
}

/**
 * One membership's permissions on one list (plan 0036).
 *
 * A set rather than a role, and never empty: an empty set is a deleted row, so a
 * seeded world states no access by having no row. Every non-empty set contains
 * `READ`, which is the invariant `setAccess` maintains in the service and the
 * fixtures have to honour or they would seed a world the service cannot produce.
 *
 * Zone OWNERs and ADMINs need no row at all. The demo world writes one for its
 * owner anyway, because she is also the creator of both lists and creation writes
 * the creator's row whoever they are; her access would be identical without it.
 */
export interface SeedListAccess {
  id: string;
  listId: string;
  membershipId: string;
  permissions: ListPermission[];
}

export interface SeedLine {
  id: string;
  listId: string;
  content: string;
  quantity: number;
  /**
   * The digest of this line's product set, or null while it is empty (plan 0048,
   * section 1.1). The products themselves are {@link SeedLineItem} rows, because
   * a line holds a set rather than the single `itemId` this replaced.
   */
  itemSetHash: string | null;
  position: number;
  approvalStatus: LineApprovalStatus;
  createdByUserId: string;
  approvedByUserId: string | null;
  version: number;
}

/**
 * One product of a line's set (plan 0048, section 1.1).
 *
 * `itemId` reaches across databases into catalog by opaque id, exactly as the
 * retired `list_lines."itemId"` did, so the demo world's fixed constants are what
 * keep the two halves consistent.
 */
export interface SeedLineItem {
  id: string;
  lineId: string;
  itemId: string;
  position: number;
}

export interface SeedComment {
  id: string;
  lineId: string;
  authorUserId: string;
  body: string;
  /** Set explicitly so the newest to oldest order is deterministic across reseeds. */
  createdAt: Date;
}

export interface SeedMergeRequest {
  id: string;
  zoneId: string;
  sourceUserId: string;
  targetUserId: string;
  requestedByUserId: string;
  status: MergeRequestStatus;
  resolvedByUserId: string | null;
}

/**
 * What one account has been shown (core plan 0145). Keyed by the account, so it
 * has no `id` of its own.
 */
export interface SeedAppState {
  userId: string;
  setupCompletedAt: Date | null;
  tourSeenAt: Date | null;
}

export interface CoreSeed {
  zones: SeedZone[];
  memberships: SeedMembership[];
  /** One working link for each group, so the seeded world can be joined. */
  inviteLinks: SeedInviteLink[];
  lists: SeedList[];
  listAccess: SeedListAccess[];
  lines: SeedLine[];
  /** The products each line stands for (plan 0048, section 1.1). */
  lineItems: SeedLineItem[];
  comments: SeedComment[];
  mergeRequests: SeedMergeRequest[];
  /**
   * The registered accounts, marked as past the setup and the tour (velista
   * `0098` and `0099`). A seeded account is an account in use, not a new one;
   * without these rows every cold start sends it to the setup's welcome.
   */
  appStates: SeedAppState[];
}

// --- Catalog half ------------------------------------------------------------

export interface SeedSupermarket {
  id: string;
  name: LocalizedText;
  logoUrl: string | null;
  websiteUrl: string | null;
  externalBrandKey: string | null;
}

/** A price scope (plan 0038, section 5.1): the set of stores charging alike. */
export interface SeedPriceScope {
  id: string;
  supermarketId: string;
  kind: PriceScopeKind;
  externalKey: string | null;
  label: LocalizedText | null;
  /**
   * How specific the scope is: lower is more specific (backend plan 0105).
   *
   * Stated rather than left to the entity's own default, because the seeder
   * inserts through the query builder and a column the fixture does not name
   * is a null in a NOT NULL column.
   */
  priority: number;
}

export interface SeedSupermarketLocation {
  id: string;
  supermarketId: string;
  /**
   * The scope this shop sells at. Since backend plan 0105 it is a row in
   * `supermarket_location_price_scopes` rather than a column on the shop, and
   * the catalog seeder writes that row; the fixture still states one scope,
   * because the demo world has one shop with one price.
   */
  priceScopeId: string;
  label: LocalizedText | null;
  address: string | null;
  city: string | null;
  country: string | null;
  postalCode: string | null;
  latitude: number | null;
  longitude: number | null;
  externalRef: string | null;
  externalProvider: string | null;
}

export interface SeedItem {
  id: string;
  name: LocalizedText;
  brand: string | null;
  imageUrl: string | null;
  sku: string | null;
  ean: string | null;
  unitSize: number | null;
  /**
   * The leaves this product sits on, by slug and in order (backend plan 0166,
   * section 5). Slugs rather than ids because a slug is the identity the
   * taxonomy is seeded by: the catalog seeder turns each into its id, and every
   * slug named here must be a leaf of the reference taxonomy.
   */
  categories: string[];
  defaultUnit: UnitOfMeasure;
  /** The group this product belongs to, or null (plan 0048, section 1). */
  productGroupId: string | null;
}

/**
 * "Milk as a thing you can buy" (plan 0048, section 1), as opposed to one
 * carton of it.
 *
 * The demo world seeds a small hand curated set rather than a generated one,
 * which is what a group is: a curation decision. Nothing derives these.
 */
export interface SeedProductGroup {
  id: string;
  name: LocalizedText;
  slug: string;
  referenceUnit: UnitOfMeasure;
  synonyms: LocalizedSynonyms;
}

/** A price, keyed on a scope since plan 0038 rather than on a store. */
export interface SeedSupermarketItem {
  id: string;
  itemId: string;
  priceScopeId: string;
  price: number | null;
  currency: string | null;
  unitPrice: number | null;
  unitPriceLabel: string | null;
  priceObservedAt: Date | null;
  priceSourceKind: PriceSourceKind;
  available: boolean;
}

/** The genuinely per store half: an aisle, and an availability override. */
export interface SeedSupermarketLocationItem {
  id: string;
  itemId: string;
  supermarketLocationId: string;
  positionInStore: string | null;
  available: boolean | null;
}

export interface CatalogSeed {
  supermarkets: SeedSupermarket[];
  priceScopes: SeedPriceScope[];
  locations: SeedSupermarketLocation[];
  /** Groups come before items: an item may point at one (plan 0048). */
  productGroups: SeedProductGroup[];
  items: SeedItem[];
  supermarketItems: SeedSupermarketItem[];
  locationItems: SeedSupermarketLocationItem[];
}

/** The whole demo world, pre partitioned by owning database. */
export interface DemoWorld {
  auth: AuthSeed;
  core: CoreSeed;
  catalog: CatalogSeed;
}
