import { IDENTITY_EVENTS } from '../lib/events/identity.events';
import { POSTAL_CODE_EVENTS } from '../lib/events/postal-code.events';
import { RealtimeEvent } from '../lib/events/realtime.events';
import { ADMIN_AUTH_PATTERNS } from '../lib/messages/admin-auth.messages';
import {
  ADMIN_BASKET_PATTERNS,
  ADMIN_LIST_PATTERNS,
  ADMIN_MEMBERSHIP_PATTERNS,
  ADMIN_ZONE_PATTERNS,
} from '../lib/messages/admin-core.messages';
import { ADMIN_USER_PATTERNS } from '../lib/messages/admin-users.messages';
import { APP_STATE_PATTERNS } from '../lib/messages/app-state.messages';
import { ASSISTANT_ALLOWANCE_PATTERNS } from '../lib/messages/assistant-allowance.messages';
import { ASSISTANT_PATTERNS } from '../lib/messages/assistant.messages';
import { AUTH_PATTERNS } from '../lib/messages/auth.messages';
import {
  ADMIN_POSTAL_CODE_PATTERNS,
  BRAND_PATTERNS,
  CATEGORY_PATTERNS,
  ITEM_PATTERNS,
  POSTAL_CODE_PATTERNS,
  PRICE_SCOPE_PATTERNS,
  PRODUCT_GROUP_PATTERNS,
  SECTION_PATTERNS,
  SUPERMARKET_ITEM_PATTERNS,
  SUPERMARKET_LOCATION_ITEM_PATTERNS,
  SUPERMARKET_LOCATION_PATTERNS,
  SUPERMARKET_PATTERNS,
} from '../lib/messages/catalog.messages';
import {
  DISCOVERED_PLACE_PATTERNS,
  HARVEST_PATTERNS,
  HARVEST_PRESET_PATTERNS,
  POSTAL_CODE_DISCOVERY_PATTERNS,
  SOURCE_ENTRY_PATTERNS,
  SUPERMARKET_SOURCE_PATTERNS,
} from '../lib/messages/harvest.messages';
import {
  IMPERSONATION_EVENTS,
  IMPERSONATION_PATTERNS,
} from '../lib/messages/impersonation.messages';
import {
  COMMENT_PATTERNS,
  LINE_PATTERNS,
  LIST_PATTERNS,
} from '../lib/messages/list.messages';
import { MERGE_PATTERNS } from '../lib/messages/merge.messages';
import { REALTIME_ACCESS_PATTERNS } from '../lib/messages/realtime.messages';
import { RECONCILIATION_PATTERNS } from '../lib/messages/reconciliation.messages';
import { SHOP_WALK_PATTERNS } from '../lib/messages/shop-walk.messages';
import { STATS_PATTERNS } from '../lib/messages/stats.messages';
import {
  MEMBERSHIP_PATTERNS,
  ZONE_PATTERNS,
} from '../lib/messages/zone.messages';
import { buildAsyncApiDocument } from './asyncapi';
import { DOMAIN_EVENT_SCHEMA_IDS } from './events/realtime.schemas';
import {
  AUTH_SCHEMA_IDS,
  createContractsAjv,
  eventContracts,
  messageContracts,
  validateEvent,
  validateMessageRequest,
  validateMessageResponse,
} from './index';
import { BASKET_SCHEMA_IDS } from './messages/basket.schemas';
import { HARVEST_SCHEMA_IDS } from './messages/harvest.schemas';
import { PURCHASE_SCHEMA_IDS } from './messages/purchase.schemas';
import { messageRequestSchemaId, messageResponseSchemaId } from './registry';
import { validateSchema } from './validator';

/** A product's leaf as every item view carries it (plan 0166, section 3). */
const MILK_CATEGORY = {
  id: 'c-milk',
  parentId: 'c-dairy-and-eggs',
  slug: 'milk',
  name: { en: 'Milk', es: 'Leche' },
};

describe('contract schemas', () => {
  it('builds a single Ajv instance with every schema (all $ids unique, all $refs resolve)', () => {
    // This is the strongest guard: Ajv throws on a duplicate $id or an
    // unresolvable $ref, so a typo in any schema fails here immediately.
    expect(() => createContractsAjv()).not.toThrow();
  });

  describe('registry completeness', () => {
    const allMessageSubjects = [
      ...Object.values(AUTH_PATTERNS),
      ...Object.values(ADMIN_AUTH_PATTERNS),
      // The back office's own reads and named actions (plan 0074).
      ...Object.values(ADMIN_USER_PATTERNS),
      // Support sessions (plan 0194).
      ...Object.values(IMPERSONATION_PATTERNS),
      ...Object.values(ADMIN_ZONE_PATTERNS),
      ...Object.values(ADMIN_MEMBERSHIP_PATTERNS),
      ...Object.values(ADMIN_LIST_PATTERNS),
      ...Object.values(ADMIN_BASKET_PATTERNS),
      ...Object.values(ADMIN_POSTAL_CODE_PATTERNS),
      ...Object.values(RECONCILIATION_PATTERNS),
      ...Object.values(ZONE_PATTERNS),
      ...Object.values(MEMBERSHIP_PATTERNS),
      ...Object.values(LIST_PATTERNS),
      ...Object.values(LINE_PATTERNS),
      ...Object.values(COMMENT_PATTERNS),
      ...Object.values(MERGE_PATTERNS),
      ...Object.values(REALTIME_ACCESS_PATTERNS),
      ...Object.values(SUPERMARKET_PATTERNS),
      ...Object.values(SUPERMARKET_LOCATION_PATTERNS),
      ...Object.values(ITEM_PATTERNS),
      ...Object.values(SUPERMARKET_ITEM_PATTERNS),
      ...Object.values(SUPERMARKET_LOCATION_ITEM_PATTERNS),
      ...Object.values(PRICE_SCOPE_PATTERNS),
      ...Object.values(PRODUCT_GROUP_PATTERNS),
      ...Object.values(BRAND_PATTERNS),
      ...Object.values(CATEGORY_PATTERNS),
      ...Object.values(SECTION_PATTERNS),
      // A shop's walks and its map (plan 0168).
      ...Object.values(SHOP_WALK_PATTERNS),
      ...Object.values(POSTAL_CODE_PATTERNS),
      ...Object.values(HARVEST_PATTERNS),
      ...Object.values(HARVEST_PRESET_PATTERNS),
      ...Object.values(DISCOVERED_PLACE_PATTERNS),
      ...Object.values(SOURCE_ENTRY_PATTERNS),
      ...Object.values(SUPERMARKET_SOURCE_PATTERNS),
      ...Object.values(POSTAL_CODE_DISCOVERY_PATTERNS),
      ...Object.values(STATS_PATTERNS),
      // What an account has been shown (plan 0145).
      ...Object.values(APP_STATE_PATTERNS),
      // The assistant, and the allowance it keeps in core (plan 0234).
      ...Object.values(ASSISTANT_PATTERNS),
      ...Object.values(ASSISTANT_ALLOWANCE_PATTERNS),
    ];

    it.each(allMessageSubjects)(
      'has a request + response schema for subject %s',
      (subject) => {
        expect(messageContracts[subject]).toBeDefined();
        const ajv = createContractsAjv();
        expect(ajv.getSchema(messageRequestSchemaId(subject))).toBeDefined();
        expect(ajv.getSchema(messageResponseSchemaId(subject))).toBeDefined();
      }
    );

    const allEventNames = [
      ...Object.values(IDENTITY_EVENTS),
      ...Object.values(IMPERSONATION_EVENTS),
      ...Object.values(RealtimeEvent),
      ...Object.values(POSTAL_CODE_EVENTS),
    ];

    it.each(allEventNames)('has a payload schema for event %s', (event) => {
      expect(eventContracts[event]).toBeDefined();
    });
  });

  describe('representative valid payloads pass', () => {
    it('auth.register request + AuthTokens response', () => {
      expect(
        validateMessageRequest('auth.register', {
          email: 'a@b.com',
          password: 'pw',
        }).valid
      ).toBe(true);
      expect(
        validateMessageResponse('auth.register', {
          userId: 'u',
          kind: 'TEMPORARY',
          username: 'Swift Sail',
          accessToken: 'a',
          refreshToken: 'r',
        }).valid
      ).toBe(true);
    });

    it('a support session: the start, the exchange and the act claim (plan 0194)', () => {
      const ajv = createContractsAjv();
      const claims = ajv.getSchema(AUTH_SCHEMA_IDS.accessTokenClaims);
      const act = { sub: 'admin', sid: 'session', until: 1_800_000_000 };

      // An ordinary token has no `act`, and a token of a session has all three.
      expect(claims?.({ sub: 'u', kind: 'REGISTERED' })).toBe(true);
      expect(claims?.({ sub: 'u', kind: 'REGISTERED', act })).toBe(true);
      expect(
        claims?.({ sub: 'u', kind: 'REGISTERED', act: { sub: 'admin' } })
      ).toBe(false);

      expect(
        validateMessageRequest('auth.impersonation.start', {
          userId: 'admin',
          adminToken: 't',
          targetUserId: 'u',
          reason: 'OTHER',
          note: 'reproducing a report',
        }).valid
      ).toBe(true);
      expect(
        validateMessageRequest('auth.impersonation.start', {
          userId: 'admin',
          targetUserId: 'u',
          reason: 'CURIOSITY',
        }).valid
      ).toBe(false);
      // The exchange answers the pair every other flow answers.
      expect(
        validateMessageResponse('auth.impersonation.exchange', {
          userId: 'u',
          kind: 'REGISTERED',
          username: 'Quiet Lantern',
          accessToken: 'a',
          refreshToken: 'r',
        }).valid
      ).toBe(true);
      // The end may name no session: an ordinary token carries none.
      expect(
        validateMessageRequest('auth.impersonation.end', { userId: 'u' }).valid
      ).toBe(true);
    });

    it('AuthTokens requires the global username (plan 0018, section 9)', () => {
      expect(
        validateMessageResponse('auth.refresh', {
          userId: 'u',
          kind: 'REGISTERED',
          accessToken: 'a',
          refreshToken: 'r',
        }).valid
      ).toBe(false);
    });

    it('auth.setUsername request defaults propagation by omitting it', () => {
      expect(
        validateMessageRequest('auth.setUsername', {
          userId: 'u',
          username: 'Vela Rápida',
        }).valid
      ).toBe(true);
      expect(
        validateMessageRequest('auth.setUsername', {
          userId: 'u',
          username: 'Vela Rápida',
          propagation: 'ALL_ZONES',
        }).valid
      ).toBe(true);
      expect(
        validateMessageRequest('auth.setUsername', {
          userId: 'u',
          username: 'Vela',
          propagation: 'EVERYWHERE',
        }).valid
      ).toBe(false);
    });

    it('auth.getProfile response (UserProfileView, nullable email)', () => {
      expect(
        validateMessageResponse('auth.getProfile', {
          userId: 'u',
          kind: 'TEMPORARY',
          username: 'Quiet Lantern',
          email: null,
          emailVerified: false,
          displayName: null,
          termsAcceptedVersion: null,
          termsAcceptedAt: null,
        }).valid
      ).toBe(true);
    });

    it('auth.acceptTerms answers the recorded row, and the legal enums are registered (plan 0231)', () => {
      expect(
        validateMessageRequest('auth.acceptTerms', {
          userId: 'u',
          version: '2026-10-28',
        }).valid
      ).toBe(true);
      expect(
        validateMessageResponse('auth.acceptTerms', {
          version: '2026-10-28',
          acceptedAt: '2026-10-28T10:00:00.000Z',
        }).valid
      ).toBe(true);
      expect(
        validateMessageResponse('assistant.capabilities', {
          answers: true,
          hears: false,
          textProvider: 'anthropic',
        }).valid
      ).toBe(true);
      expect(
        validateMessageRequest('auth.createTemporaryUser', {
          acceptedTermsVersion: '2026-10-28',
        }).valid
      ).toBe(true);
    });

    it('membership.setUsername request (plan 0018, section 5)', () => {
      expect(
        validateMessageRequest('membership.setUsername', {
          userId: 'u',
          zoneId: 'z',
          membershipId: 'm',
          username: 'Mamá',
        }).valid
      ).toBe(true);
    });

    it('user.usernameChanged event carries both names and the mode', () => {
      expect(
        validateEvent('user.usernameChanged', {
          eventId: 'e1',
          userId: 'u',
          oldUsername: 'Swift Sail',
          newUsername: 'Vela Rápida',
          propagation: 'MATCHING_ZONES',
        }).valid
      ).toBe(true);
      expect(
        validateEvent('user.usernameChanged', {
          eventId: 'e1',
          userId: 'u',
          newUsername: 'Vela',
          propagation: 'ALL_ZONES',
        }).valid
      ).toBe(false);
    });

    it('member.usernameChanged rides the domain event envelope', () => {
      expect(
        validateEvent('member.usernameChanged', {
          event: 'member.usernameChanged',
          eventId: 'e2',
          zoneId: 'z',
          payload: { id: 'm', username: 'Mamá' },
        }).valid
      ).toBe(true);
    });

    it('an event addressed to a person carries users and no zone (plan 0030)', () => {
      expect(
        validateEvent('zone.created', {
          event: 'zone.created',
          eventId: 'e3',
          userIds: ['u1'],
          payload: { id: 'z', name: 'Flat 3B' },
        }).valid
      ).toBe(true);
    });

    it('the re-published rename is a different subject from the identity event', () => {
      // Same name on the wire to the client, two envelopes on the broker
      // (plan 0030, section 4.3): the identity one is a service to service
      // message, this one is a fan-out subject.
      expect(
        validateEvent('user.usernameChanged.broadcast', {
          event: 'user.usernameChanged',
          eventId: 'e4',
          userIds: ['u1'],
          payload: { userId: 'u1', username: 'Vela Rápida' },
        }).valid
      ).toBe(true);
      expect(
        validateEvent('user.usernameChanged.broadcast', {
          eventId: 'e4',
          userId: 'u1',
          oldUsername: 'Swift Sail',
          newUsername: 'Vela Rápida',
          propagation: 'ALL_ZONES',
        }).valid
      ).toBe(false);
    });

    it('zone.create response (ownerUserId null, empty config)', () => {
      expect(
        validateMessageResponse('zone.create', {
          id: 'z',
          name: 'Home',
          status: 'ACTIVE',
          ownerUserId: null,
          config: {},
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        }).valid
      ).toBe(true);
    });

    it('line.add response (a free text line, and no trip status on it)', () => {
      expect(
        // The line, and whether the add raised one the list already held rather
        // than creating it (plan 0091, section 4), and which of the three
        // things the add did (plan 0260, section 2).
        validateMessageResponse('line.add', {
          merged: false,
          outcome: 'CREATED',
          alreadyOnList: [],
          line: {
            id: 'l',
            listId: 'li',
            content: 'Milk',
            quantity: 1,
            // Created in pieces here; a free text line counts in any of the
            // three units since the owner's ruling of 2026-11-17.
            unit: 'UNIT',
            // A free text line, which is what most lines are: an empty set and a
            // null hash, both stated rather than left out (plan 0048, 1.1).
            itemIds: [],
            pieceEstimate: null,
            reminder: { enabled: true, days: null, amount: null },
            itemSetHash: null,
            // Subscribed to nothing, stated rather than left out for the same
            // reason (plan 0070, section 9): a hand made line says so.
            productGroupId: null,
            groupItemIds: [],
            // A new line names no favourite and no chain (plan 0199, rule 7).
            favoriteItemId: null,
            preferredSupermarketId: null,
            categoryId: null,
            // A line with no product is always named (plan 0207, rule 1).
            named: true,
            position: 1,
            approvalStatus: 'PENDING',
            createdByUserId: 'u',
            approvedByUserId: null,
            version: 1,
            // A line that has just been added cannot have been bought, and both
            // indicators say so explicitly rather than by being absent (plan 0047,
            // section 5).
            boughtCount: 0,
            lastSettlementOutcome: null,
            // And the third one, which nothing can be a moment after it was typed
            // (plan 0052, section 4). Stated for the same reason: absent would
            // read as "this server does not say".
            claimed: false,
            claimedByUserId: null,
            commentCount: null,
            joinedAt: '2026-01-01T00:00:00.000Z',
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
          },
        }).valid
      ).toBe(true);
    });

    it('line.settle response (the line as it now stands, and the settlement)', () => {
      expect(
        validateMessageResponse('line.settle', {
          line: {
            id: 'l',
            listId: 'li',
            content: 'Milk',
            // Two were asked for, two were bought, and the line stays where it
            // is at zero (plan 0047, section 1).
            quantity: 0,
            unit: 'UNIT',
            itemIds: ['3f1a0c5e-2b7d-4a6f-8c91-0d2e4b6a8c13'],
            pieceEstimate: null,
            reminder: { enabled: true, days: null, amount: null },
            itemSetHash: 'h',
            // Subscribed to Milk, and the one product on it is still the
            // group's: nobody has adopted it, so a sync still looks after it
            // (plan 0070, section 9).
            productGroupId: '7c2b4d1a-8e35-4f90-b6a2-1d4c7e9b0f52',
            groupItemIds: ['3f1a0c5e-2b7d-4a6f-8c91-0d2e4b6a8c13'],
            // The one product is the favourite, and the line names a chain
            // (plan 0199, section 1).
            favoriteItemId: '3f1a0c5e-2b7d-4a6f-8c91-0d2e4b6a8c13',
            preferredSupermarketId: '5d0e7a91-3c44-4b1e-9f27-000000000001',
            categoryId: null,
            // Made from that product, and nobody typed its name (plan 0207).
            named: false,
            position: 1,
            approvalStatus: 'APPROVED',
            createdByUserId: 'u',
            approvedByUserId: 'u',
            version: 2,
            // The settle is the one write that moves these, and it counts the
            // row it just inserted: zero quantity plus a purchase on record is
            // the bought indicator, which is exactly what tells this line apart
            // from one somebody typed and never needed.
            boughtCount: 1,
            lastSettlementOutcome: 'BOUGHT',
            // Settled through, so whoever was carrying it has let it go (plan
            // 0052, section 3.3).
            claimed: false,
            claimedByUserId: null,
            commentCount: null,
            joinedAt: '2026-01-01T00:00:00.000Z',
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
          },
          settlement: {
            id: 's',
            lineId: 'l',
            listId: 'li',
            itemId: '3f1a0c5e-2b7d-4a6f-8c91-0d2e4b6a8c13',
            outcome: 'BOUGHT',
            quantity: 2,
            applied: 2,
            // Two packs at the price of a pack, which is exact (plan 0246 M7).
            unit: 'UNIT',
            estimated: false,
            settledByUserId: 'u',
            // The list page settled it, so no participant (plan 0151).
            settledByParticipantId: null,
            settledAt: '2026-01-01T00:00:00.000Z',
            // Standing, which is every settlement a settle writes (plan 0054,
            // section 3.3). Only a basket reopen sets it.
            revertedAt: null,
            // What one of them cost, the chain catchment it was read at (plan
            // 0143), and the shop, served since plan 0151.
            pricePaidCents: 129,
            paidFor: 1,
            pricePaidCurrency: 'EUR',
            priceScopeId: 'b4e2c6a8-1f37-4d95-8a0b-2c6e4f9a1d73',
            supermarketLocationId: '9a1d73b4-e2c6-4a81-b37d-95f80b2c6e4f',
          },
        }).valid
      ).toBe(true);
    });

    it('line.settlements response (a free text line, so a null itemId)', () => {
      expect(
        validateMessageResponse('line.settlements', {
          items: [
            {
              id: 's',
              lineId: 'l',
              listId: 'li',
              itemId: null,
              // Nothing was bought and the line did not move, which is a
              // settlement of zero rather than the absence of one (section 4).
              outcome: 'NOT_AVAILABLE',
              quantity: 0,
              applied: 0,
              unit: 'UNIT',
              estimated: false,
              settledByUserId: 'u',
              settledByParticipantId: null,
              settledAt: '2026-01-01T00:00:00.000Z',
              revertedAt: null,
              // A close records no price, by check constraint, and keeps the
              // scope: which chain had none is the half worth keeping (plan
              // 0143, section 3).
              pricePaidCents: null,
              paidFor: 1,
              pricePaidCurrency: null,
              priceScopeId: 'b4e2c6a8-1f37-4d95-8a0b-2c6e4f9a1d73',
              supermarketLocationId: null,
              // A free text line names no product, so it has no name of one
              // to copy (plan 0202, section 4).
              itemSnapshot: null,
            },
          ],
          nextCursor: null,
        }).valid
      ).toBe(true);
    });

    // Plan 0202, section 4: a history serves what the product was called when
    // it was bought, beside its id.
    const settlementRow = (itemSnapshot: unknown) => ({
      id: 's',
      lineId: 'l',
      listId: 'li',
      itemId: '3f1a0c5e-2b7d-4a6f-8c91-0d2e4b6a8c13',
      outcome: 'BOUGHT',
      quantity: 2,
      applied: 2,
      unit: 'UNIT',
      estimated: false,
      settledByUserId: 'u',
      settledByParticipantId: null,
      settledAt: '2026-01-01T00:00:00.000Z',
      revertedAt: null,
      pricePaidCents: 95,
      paidFor: 1,
      pricePaidCurrency: 'EUR',
      priceScopeId: 'b4e2c6a8-1f37-4d95-8a0b-2c6e4f9a1d73',
      supermarketLocationId: null,
      itemSnapshot,
    });

    it('line.settlements response with the name of the product (plan 0202)', () => {
      expect(
        validateMessageResponse('line.settlements', {
          items: [
            settlementRow({
              name: { en: 'Whole milk', es: 'Leche entera' },
              brand: 'Hacendado',
              unitSize: 1,
              packCount: 6,
              defaultUnit: 'LITER',
            }),
          ],
          nextCursor: null,
        }).valid
      ).toBe(true);
    });

    it('refuses a snapshot that carries a field the copy does not have', () => {
      expect(
        validateMessageResponse('line.settlements', {
          items: [
            settlementRow({
              name: { en: 'Whole milk' },
              brand: null,
              unitSize: null,
              packCount: null,
              defaultUnit: 'UNIT',
              sku: 'not copied',
            }),
          ],
          nextCursor: null,
        }).valid
      ).toBe(false);
    });

    it('basket.lines.product request, as the gateway builds it', () => {
      expect(
        validateMessageRequest('basket.lines.product', {
          basketId: 'b',
          participantId: 'p',
          userId: 'u',
          lineIds: ['l1', 'l2'],
          itemId: '3f1a0c5e-2b7d-4a6f-8c91-0d2e4b6a8c13',
          keep: false,
          itemSnapshot: {
            name: { es: 'Leche entera' },
            brand: null,
            unitSize: 1,
            packCount: null,
            defaultUnit: 'LITER',
          },
          prices: [
            {
              priceScopeId: 'b4e2c6a8-1f37-4d95-8a0b-2c6e4f9a1d73',
              pricePaidCents: 95,
              paidFor: 1,
              pricePaidCurrency: 'EUR',
            },
          ],
          paid: {
            priceScopeId: 'b4e2c6a8-1f37-4d95-8a0b-2c6e4f9a1d73',
            supermarketLocationId: null,
            pricePaidCents: 95,
            paidFor: 1,
            pricePaidCurrency: 'EUR',
          },
        }).valid
      ).toBe(true);
      // The three the gateway writes are optional: a change with no buy to
      // rewrite sends none of them.
      expect(
        validateMessageRequest('basket.lines.product', {
          basketId: 'b',
          participantId: 'p',
          userId: 'u',
          lineIds: ['l1'],
          itemId: '3f1a0c5e-2b7d-4a6f-8c91-0d2e4b6a8c13',
          keep: true,
        }).valid
      ).toBe(true);
      // No line named is no write.
      expect(
        validateMessageRequest('basket.lines.product', {
          basketId: 'b',
          participantId: 'p',
          userId: 'u',
          lineIds: [],
          itemId: '3f1a0c5e-2b7d-4a6f-8c91-0d2e4b6a8c13',
          keep: true,
        }).valid
      ).toBe(false);
    });

    it('basket.searchScope response with the buys of the trip (plan 0202)', () => {
      expect(
        validateMessageResponse('basket.searchScope', {
          ownerUserId: 'u',
          profileId: null,
          servesLocations: true,
          supermarketLocationId: null,
          tripBuys: {
            priceScopeIds: ['b4e2c6a8-1f37-4d95-8a0b-2c6e4f9a1d73'],
            unscoped: true,
          },
        }).valid
      ).toBe(true);
    });

    it('the basket header names its kind and its sources (plan 0133)', () => {
      // A source is what the run was asked for, so a null `listId` is a value
      // rather than an absence: it says every list of that zone.
      //
      // Asked of `basket.update`, which answers the header. The subject that
      // used to be asked here was the owner's own read, and plan 0144 removed
      // it: renaming it landed it on `basket.get`, which plan 0136 had already
      // given to the participant read of the whole basket.
      expect(
        validateMessageResponse('basket.update', {
          id: 'gl',
          kind: 'GENERATED',
          name: null,
          status: 'OPEN',
          generatedAt: '2026-01-01T00:00:00.000Z',
          sources: [
            { zoneId: 'z', listId: 'l' },
            { zoneId: 'z2', listId: null },
          ],
          supermarketLocationId: null,
        }).valid
      ).toBe(true);
    });

    it('the basket header names the shop it was started at (plan 0163)', () => {
      const header = {
        id: 'gl',
        kind: 'GENERATED',
        name: null,
        status: 'OPEN',
        generatedAt: '2026-01-01T00:00:00.000Z',
        sources: [],
      };
      expect(
        validateMessageResponse('basket.create', {
          basket: { ...header, supermarketLocationId: 'loc-1' },
          list: { ...header, supermarketLocationId: 'loc-1' },
        }).valid
      ).toBe(true);
      // Required and nullable, so a client can tell "no shop" from "not told".
      expect(validateMessageResponse('basket.update', header).valid).toBe(
        false
      );
    });

    it('a basket read names its chain and each row says where it is usually bought (plan 0165)', () => {
      expect(
        validateMessageRequest('basket.get', {
          basketId: 'gl',
          participantId: 'p',
          supermarketId: 's-1',
        }).valid
      ).toBe(true);
      expect(
        validateMessageRequest('basket.live', {
          userId: 'u',
          supermarketId: 's-1',
        }).valid
      ).toBe(true);

      const row = {
        rowKey: 'l-1',
        content: 'Milk',
        productId: null,
        categoryId: null,
        unit: 'UNIT',
        left: 1,
        bought: 0,
        asked: 1,
        boughtElsewhere: 0,
        state: 'WANTED',
        note: null,
        noteAt: null,
        mark: null,
        awaitingApproval: false,
        touchedBy: null,
        touchedAt: null,
        entries: [],
      };
      // Asked of the row itself. The answer of a write carried a row before
      // plan 0201, and it carries the entries of its lines now.
      const answer = (usual: unknown) =>
        validateSchema(BASKET_SCHEMA_IDS.rowView, { ...row, usual }).valid;

      expect(answer(null)).toBe(true);
      expect(answer({ state: 'HERE', bought: 2, of: 6 })).toBe(true);
      expect(answer({ state: 'NEVER_BOUGHT', bought: 0, of: 0 })).toBe(true);
      expect(answer({ state: 'NO_SHOP_KNOWN', bought: 0, of: 3 })).toBe(true);
      // Required and nullable, so "no shop" is never mistaken for "not told".
      expect(validateSchema(BASKET_SCHEMA_IDS.rowView, row).valid).toBe(false);
      // Counts only: seven is past the window, and nothing else may ride along.
      expect(answer({ state: 'HERE', bought: 7, of: 7 })).toBe(false);

      // What another basket bought is required on a row and on each entry, and
      // the note that says so is one of the two a row may carry (plan 0188).
      const elsewhere = (over: Record<string, unknown>) =>
        validateSchema(BASKET_SCHEMA_IDS.rowView, {
          ...row,
          usual: null,
          ...over,
        }).valid;
      const entry = {
        lineId: 'l-1',
        version: 4,
        left: 0,
        bought: 0,
        asked: 0,
        boughtElsewhere: 2,
        state: 'DONE',
        approvalStatus: 'APPROVED',
        skipped: false,
        closed: false,
        act: null,
        tripItemId: null,
        pieceEstimate: null,
        content: 'Milk',
        itemIds: [],
        favoriteItemId: null,
        canWrite: true,
        demandEditable: true,
        commentCount: null,
        preferredSupermarketId: null,
        canChooseSupermarket: false,
        categoryId: null,
      };
      expect(
        elsewhere({
          left: 0,
          asked: 0,
          boughtElsewhere: 2,
          state: 'DONE',
          note: 'BOUGHT_ON_ANOTHER_BASKET',
          noteAt: '2026-10-04T10:00:00.000Z',
          entries: [entry],
        })
      ).toBe(true);
      expect(elsewhere({ boughtElsewhere: undefined })).toBe(false);
      expect(elsewhere({ boughtElsewhere: -1 })).toBe(false);
      expect(
        elsewhere({ entries: [{ ...entry, boughtElsewhere: undefined }] })
      ).toBe(false);
      expect(elsewhere({ note: 'ELSEWHERE' })).toBe(false);
      expect(answer({ state: 'SOMEWHERE', bought: 0, of: 1 })).toBe(false);
      expect(
        answer({ state: 'HERE', bought: 1, of: 1, supermarketId: 's-1' })
      ).toBe(false);
    });

    it('a basket row is a product, and a write names its lines (plan 0201)', () => {
      const entry = {
        lineId: 'l-1',
        version: 4,
        left: 1,
        bought: 1,
        asked: 2,
        boughtElsewhere: 0,
        state: 'PARTLY',
        approvalStatus: 'APPROVED',
        skipped: false,
        closed: false,
        act: null,
        tripItemId: 'i-9',
        pieceEstimate: null,
        content: 'Milk',
        itemIds: ['i-1', 'i-2'],
        favoriteItemId: null,
        canWrite: false,
        demandEditable: true,
        commentCount: 3,
        commentListId: 'list-1',
        preferredSupermarketId: 'sm-1',
        canChooseSupermarket: true,
        categoryId: 'c-1',
      };
      const row = {
        rowKey: 'l-1',
        content: 'Milk',
        productId: 'i-9',
        categoryId: null,
        unit: 'UNIT',
        left: 1,
        bought: 1,
        asked: 2,
        boughtElsewhere: 0,
        state: 'PARTLY',
        note: null,
        noteAt: null,
        mark: null,
        awaitingApproval: false,
        touchedBy: null,
        touchedAt: null,
        entries: [entry],
        usual: null,
      };
      const rowValid = (over: Record<string, unknown>) =>
        validateSchema(BASKET_SCHEMA_IDS.rowView, { ...row, ...over }).valid;

      expect(rowValid({})).toBe(true);
      expect(rowValid({ productId: null })).toBe(true);
      // A row is one unit and says which (plan 0246 M6).
      expect(rowValid({ unit: 'GRAM' })).toBe(true);
      expect(rowValid({ unit: undefined })).toBe(false);
      expect(rowValid({ unit: 'KILOGRAM' })).toBe(false);
      // Required and nullable: a row by name says so.
      expect(rowValid({ productId: undefined })).toBe(false);
      // And its category, which is null when it has none (plan 0298).
      expect(rowValid({ productId: null, categoryId: 'c-1' })).toBe(true);
      expect(rowValid({ categoryId: undefined })).toBe(false);
      // The union of the product sets left the wire.
      expect(rowValid({ optionIds: ['i-1'] })).toBe(false);
      for (const field of [
        'content',
        'itemIds',
        'favoriteItemId',
        'canWrite',
        'tripItemId',
        'commentCount',
        'preferredSupermarketId',
        'canChooseSupermarket',
        'categoryId',
      ]) {
        expect(rowValid({ entries: [{ ...entry, [field]: undefined }] })).toBe(
          false
        );
      }
      // A count of zero or more, or null for a reader who cannot read the
      // list; a list read and not written is optional and never null (0281).
      expect(rowValid({ entries: [{ ...entry, commentCount: 0 }] })).toBe(true);
      expect(rowValid({ entries: [{ ...entry, commentCount: null }] })).toBe(
        true
      );
      expect(rowValid({ entries: [{ ...entry, commentCount: -1 }] })).toBe(
        false
      );
      expect(
        rowValid({ entries: [{ ...entry, commentListId: undefined }] })
      ).toBe(true);
      expect(rowValid({ entries: [{ ...entry, commentListId: null }] })).toBe(
        false
      );
      // Redaction by absence: only an entry on a served list names it.
      expect(rowValid({ entries: [{ ...entry, listId: 'list-1' }] })).toBe(
        true
      );

      // What a write answers: the lines, the progress, and no row.
      const progress = { done: 0, unavailable: 0, total: 1, pending: 1 };
      const result = (payload: unknown) =>
        validateMessageResponse('basket.row.settle', payload).valid;
      expect(result({ entries: [entry], progress })).toBe(true);
      // A line that left the basket is absent, so no entry is an answer.
      expect(result({ entries: [], progress })).toBe(true);
      expect(result({ entries: [entry], progress, skippedCount: 1 })).toBe(
        true
      );
      expect(result({ progress })).toBe(false);
      expect(result({ entries: [entry], progress, row })).toBe(false);
      expect(
        result({ entries: [entry], progress, replacedRowKey: 'l-2' })
      ).toBe(false);

      // Every write names its lines, one at least and each one time.
      const settle = (over: Record<string, unknown>) =>
        validateMessageRequest('basket.row.settle', {
          basketId: 'b-1',
          participantId: 'p-1',
          rowKey: 'l-1',
          lineIds: ['l-1', 'l-2'],
          outcome: 'BOUGHT',
          quantity: 1,
          unit: 'UNIT',
          from: 2,
          ...over,
        }).valid;
      expect(settle({})).toBe(true);
      expect(settle({ itemId: 'i-9' })).toBe(true);
      // The settle names its unit, always (plan 0246, section 3.5).
      expect(settle({ unit: 'GRAM', quantity: 750 })).toBe(true);
      expect(settle({ unit: undefined })).toBe(false);
      expect(settle({ lineIds: undefined })).toBe(false);
      expect(settle({ lineIds: [] })).toBe(false);
      expect(settle({ lineIds: ['l-1', 'l-1'] })).toBe(false);
      expect(
        settle({ lineIds: Array.from({ length: 100 }, (_, i) => `l-${i}`) })
      ).toBe(true);
      expect(
        settle({ lineIds: Array.from({ length: 101 }, (_, i) => `l-${i}`) })
      ).toBe(false);

      const named = { basketId: 'b-1', participantId: 'p-1', rowKey: 'l-1' };
      expect(
        validateMessageRequest('basket.row.revert', {
          ...named,
          target: 'CLOSE',
        }).valid
      ).toBe(false);
      expect(
        validateMessageRequest('basket.row.revert', {
          ...named,
          lineIds: ['l-1'],
          target: 'CLOSE',
        }).valid
      ).toBe(true);
      // Both directions of a skip share one schema, which plan 0201
      // registered: it was declared before and left out of the list.
      for (const pattern of ['basket.row.skip', 'basket.row.unskip']) {
        expect(
          validateMessageRequest(pattern, { ...named, lineIds: ['l-1'] }).valid
        ).toBe(true);
        expect(validateMessageRequest(pattern, { ...named }).valid).toBe(false);
      }
      // The preferred chain of a row's lines, set and cleared (plan 0283).
      const chain = '3f1a0c5e-2b7d-4a6f-8c91-0d2e4b6a8c13';
      expect(
        validateMessageRequest('basket.row.supermarket.set', {
          ...named,
          lineIds: ['l-1'],
          supermarketId: chain,
        }).valid
      ).toBe(true);
      expect(
        validateMessageRequest('basket.row.supermarket.set', {
          ...named,
          lineIds: ['l-1'],
        }).valid
      ).toBe(false);
      expect(
        validateMessageRequest('basket.row.supermarket.clear', {
          ...named,
          lineIds: ['l-1'],
        }).valid
      ).toBe(true);
      expect(
        validateMessageRequest('basket.row.supermarket.clear', {
          ...named,
          lineIds: ['l-1'],
          supermarketId: chain,
        }).valid
      ).toBe(false);
      expect(
        validateMessageRequest('basket.row.rename', {
          ...named,
          userId: 'u-1',
          content: 'Oat milk',
        }).valid
      ).toBe(false);
      expect(
        validateMessageRequest('basket.row.rename', {
          ...named,
          userId: 'u-1',
          lineIds: ['l-1'],
          content: 'Oat milk',
        }).valid
      ).toBe(true);
      // A change of demand names its one line, always.
      expect(
        validateMessageRequest('basket.row.demand', {
          ...named,
          quantity: 2,
          from: 0,
        }).valid
      ).toBe(false);
      expect(
        validateMessageRequest('basket.row.demand', {
          ...named,
          lineId: 'l-1',
          quantity: 2,
          unit: 'UNIT',
          from: 0,
        }).valid
      ).toBe(true);
      // And its unit, checked like a delta's (plan 0246, section 3.4).
      expect(
        validateMessageRequest('basket.row.demand', {
          ...named,
          lineId: 'l-1',
          quantity: 2,
          from: 0,
        }).valid
      ).toBe(false);

      // The read carries the picks of the gateway.
      const picks = [{ lineId: 'l-1', itemId: 'i-2' }];
      expect(
        validateMessageRequest('basket.get', {
          basketId: 'b-1',
          participantId: 'p-1',
          picks,
        }).valid
      ).toBe(true);
      expect(
        validateMessageRequest('basket.live', { userId: 'u-1', picks }).valid
      ).toBe(true);
      expect(
        validateMessageRequest('basket.get', {
          basketId: 'b-1',
          participantId: 'p-1',
          picks: [{ lineId: 'l-1' }],
        }).valid
      ).toBe(false);

      // The lines that need a price.
      expect(
        validateMessageRequest('basket.priceChoices', {
          basketId: 'b-1',
          participantId: 'p-1',
        }).valid
      ).toBe(true);
      expect(
        validateMessageRequest('basket.live.priceChoices', { userId: 'u-1' })
          .valid
      ).toBe(true);
      const choices = {
        basketId: 'b-1',
        participantId: 'p-1',
        // The unit and the amount the pick orders by (plan 0246, section 4.3).
        lines: [
          {
            lineId: 'l-1',
            itemIds: ['i-1', 'i-2'],
            unit: 'GRAM',
            quantity: 500,
            pieceEstimate: { amount: 125, unit: 'GRAM' },
          },
        ],
      };
      for (const pattern of [
        'basket.priceChoices',
        'basket.live.priceChoices',
      ]) {
        expect(validateMessageResponse(pattern, choices).valid).toBe(true);
        expect(
          validateMessageResponse(pattern, { ...choices, lines: [] }).valid
        ).toBe(true);
        expect(
          validateMessageResponse(pattern, { lines: choices.lines }).valid
        ).toBe(false);
      }

      // The lists that can still take a product.
      expect(
        validateMessageRequest('basket.productLists', {
          basketId: 'b-1',
          participantId: 'p-1',
          itemId: 'i-1',
        }).valid
      ).toBe(true);
      expect(
        validateMessageRequest('basket.productLists', {
          basketId: 'b-1',
          participantId: 'p-1',
        }).valid
      ).toBe(false);
      const list = {
        listId: 'list-1',
        listName: 'Weekly',
        zoneId: 'z-1',
        zoneName: 'Flat',
        lineId: 'l-1',
        lineName: 'Milk',
        quantity: 0,
      };
      const lists = (over: Record<string, unknown>) =>
        validateMessageResponse('basket.productLists', {
          lists: [{ ...list, ...over }],
        }).valid;
      expect(lists({})).toBe(true);
      // A list that holds no line with the product.
      expect(lists({ lineId: null, lineName: null, quantity: null })).toBe(
        true
      );
      expect(lists({ quantity: -1 })).toBe(false);
      expect(lists({ zoneName: undefined })).toBe(false);
      expect(
        validateMessageResponse('basket.productLists', { lists: [] }).valid
      ).toBe(true);
      // Why the answer is empty (plan 0280, target 3).
      for (const pattern of ['basket.productLists', 'basket.row.lists']) {
        expect(
          validateMessageResponse(pattern, {
            lists: [],
            reason: 'ON_EVERY_LIST',
          }).valid
        ).toBe(true);
        expect(
          validateMessageResponse(pattern, { lists: [], reason: 'NONE' }).valid
        ).toBe(false);
      }
      // The lists that can take a row with no product.
      expect(
        validateMessageRequest('basket.row.lists', {
          basketId: 'b-1',
          participantId: 'p-1',
          rowKey: 'l-1',
        }).valid
      ).toBe(true);
      expect(
        validateMessageRequest('basket.row.lists', {
          basketId: 'b-1',
          participantId: 'p-1',
        }).valid
      ).toBe(false);
    });

    it('a basket event states what moved on its lines, and an entry what a patch needs (plan 0204)', () => {
      const patch = {
        lineId: 'l-1',
        version: 4,
        // What `left` and `bought` count (plan 0246, section 3.6).
        unit: 'GRAM',
        left: 2,
        bought: 1,
        asked: 3,
        boughtElsewhere: 0,
        state: 'PARTLY',
        approvalStatus: 'APPROVED',
        skipped: false,
        closed: false,
        act: {
          participantId: 'p-1',
          at: '2026-10-13T10:00:00.000Z',
          outcome: 'BOUGHT',
        },
        // The product of the buy, which can move the line to another row (plan
        // 0201, section 1). Required, and null when no buy named one.
        tripItemId: 'i-1',
        // What the line says one piece is (plan 0299), null when nothing.
        pieceEstimate: null,
      };
      const event = (payload: unknown) =>
        validateSchema(BASKET_SCHEMA_IDS.linesChangedEvent, payload).valid;

      // An envelope written before the plan has the ids alone, and still reads.
      expect(event({ lineIds: ['l-1'] })).toBe(true);
      expect(event({ lineIds: [] })).toBe(true);
      expect(event({ lineIds: ['l-1'], entries: [patch] })).toBe(true);
      expect(
        event({ lineIds: ['l-1', 'l-2'], entries: [patch], marksMoved: true })
      ).toBe(true);
      // A skip is an act that is no settlement, and nobody may be its actor.
      expect(
        event({
          lineIds: ['l-1'],
          entries: [
            {
              ...patch,
              skipped: true,
              state: 'SKIPPED',
              act: { ...patch.act, participantId: null, outcome: 'SKIPPED' },
            },
          ],
        })
      ).toBe(true);
      expect(
        event({ lineIds: ['l-1'], entries: [{ ...patch, act: null }] })
      ).toBe(true);
      expect(
        event({ lineIds: ['l-1'], entries: [{ ...patch, tripItemId: null }] })
      ).toBe(true);
      // A patch always says its unit, so a client can tell the line moved row.
      expect(
        event({ lineIds: ['l-1'], entries: [{ ...patch, unit: undefined }] })
      ).toBe(false);

      // A room holds guests: a patch names no list, no basket and no account,
      // and it says nothing that only one reader may be told.
      for (const leaked of [
        { listId: 'list-1' },
        { zoneId: 'z-1' },
        { basketId: 'b-1' },
        { userId: 'u-1' },
        { demandEditable: true },
        { content: 'Milk' },
        // What an entry gained with plan 0201 and a room may not carry.
        { canWrite: true },
        { itemIds: ['i-1'] },
        { favoriteItemId: 'i-1' },
        // Per reader since plan 0281.
        { commentCount: 2 },
        { commentListId: 'list-1' },
        // Read again with the row since plan 0283, never patched.
        { preferredSupermarketId: 'sm-1' },
        { canChooseSupermarket: true },
      ]) {
        expect(
          event({ lineIds: ['l-1'], entries: [{ ...patch, ...leaked }] })
        ).toBe(false);
      }
      expect(event({ lineIds: ['l-1'], basketId: 'b-1' })).toBe(false);
      // Every value of a patch is stated: a patch with a field left out could
      // not be applied without guessing.
      for (const field of Object.keys(patch)) {
        expect(
          event({
            lineIds: ['l-1'],
            entries: [{ ...patch, [field]: undefined }],
          })
        ).toBe(false);
      }
      expect(
        event({
          lineIds: ['l-1'],
          entries: [{ ...patch, act: { ...patch.act, outcome: 'RETURNED' } }],
        })
      ).toBe(false);

      // The marks alone: the two numbers of a read, and a mark for each line.
      expect(
        validateMessageRequest('basket.changes.marks', {
          basketId: 'b-1',
          participantId: 'p-1',
        }).valid
      ).toBe(true);
      const marks = (over: Record<string, unknown>) =>
        validateMessageResponse('basket.changes.marks', {
          unseenChangeCount: 2,
          newestUnseenChangeId: 'c-9',
          lines: [
            { lineId: 'l-1', mark: 'ADDED' },
            { lineId: 'l-2', mark: 'CHANGED' },
          ],
          ...over,
        }).valid;
      expect(marks({})).toBe(true);
      expect(
        marks({ unseenChangeCount: 0, newestUnseenChangeId: null, lines: [] })
      ).toBe(true);
      expect(marks({ lines: [{ lineId: 'l-1', mark: 'NEW' }] })).toBe(false);
      expect(
        marks({ lines: [{ lineId: 'l-1', mark: 'ADDED', listId: 'x' }] })
      ).toBe(false);
      expect(marks({ rows: [] })).toBe(false);
    });

    it('supermarketLocation.shopAvailability answers a shop and its three availability states (plan 0163)', () => {
      expect(
        validateMessageRequest('supermarketLocation.shopAvailability', {
          supermarketLocationId: 'loc-1',
          itemIds: ['i-1'],
        }).valid
      ).toBe(true);
      expect(
        validateMessageResponse('supermarketLocation.shopAvailability', {
          location: {
            id: 'loc-1',
            supermarketId: 's-1',
            priceScopeId: 'ps-store',
            priceScopeIds: ['ps-store', 'ps-region'],
            label: null,
            address: null,
            city: null,
            country: null,
            postalCode: '14008',
            postalCodeSource: null,
            latitude: null,
            longitude: null,
            externalRef: null,
            externalProvider: null,
            footprintM2: 1200,
            sections: [{ id: 'sec-1', name: { es: 'Frescos' } }],
            hasMap: false,
          },
          supermarket: {
            id: 's-1',
            name: { en: 'Lidl', es: 'Lidl' },
            logoUrl: null,
            websiteUrl: null,
            externalBrandKey: null,
            defaultPriceScopeId: null,
            linkedImagesEnabled: false,
          },
          availability: [
            { itemId: 'i-1', available: true },
            { itemId: 'i-2', available: false },
            { itemId: 'i-3', available: null },
          ],
        }).valid
      ).toBe(true);
    });

    it('supermarketLocation.priceStack answers a shop, its chain and its scope stack (plan 0170)', () => {
      expect(
        validateMessageRequest('supermarketLocation.priceStack', {
          supermarketLocationId: 'loc-1',
        }).valid
      ).toBe(true);
      expect(
        validateMessageRequest('supermarketLocation.priceStack', {
          supermarketLocationId: '',
        }).valid
      ).toBe(false);
      const view = {
        id: 'loc-1',
        supermarketId: 's-1',
        priceScopeIds: ['ps-store', 'ps-region'],
      };
      expect(
        validateMessageResponse('supermarketLocation.priceStack', view).valid
      ).toBe(true);
      // An empty stack is still a stack, and a missing one is not.
      expect(
        validateMessageResponse('supermarketLocation.priceStack', {
          ...view,
          priceScopeIds: [],
        }).valid
      ).toBe(true);
      expect(
        validateMessageResponse('supermarketLocation.priceStack', {
          id: 'loc-1',
          supermarketId: 's-1',
        }).valid
      ).toBe(false);
      // The stack and nothing more: the rest of the shop is not this answer's.
      expect(
        validateMessageResponse('supermarketLocation.priceStack', {
          ...view,
          label: null,
        }).valid
      ).toBe(false);
    });

    it('supermarketLocation.update takes a size and refuses to clear one (plan 0176)', () => {
      const update = { userId: 'u-1', supermarketLocationId: 'loc-1' };
      expect(
        validateMessageRequest('supermarketLocation.update', {
          ...update,
          footprintM2: 3002,
        }).valid
      ).toBe(true);
      expect(
        validateMessageRequest('supermarketLocation.update', {
          ...update,
          footprintM2: null,
        }).valid
      ).toBe(false);
      expect(
        validateMessageRequest('supermarketLocation.update', {
          ...update,
          footprintM2: 12.5,
        }).valid
      ).toBe(false);
    });

    it('supermarketItem.setAvailability takes an entry with no flag when an instant is given (plan 0220)', () => {
      const request = (entry: Record<string, unknown>) =>
        validateMessageRequest('supermarketItem.setAvailability', {
          userId: 'u-1',
          priceScopeId: 'scope-1',
          entries: [{ itemId: 'item-1', ...entry }],
        }).valid;
      expect(request({ available: true })).toBe(true);
      expect(request({ outOfStock: true })).toBe(true);
      expect(request({ delisted: false })).toBe(true);
      expect(request({ available: false, delisted: true })).toBe(true);
      // An entry that states nothing is refused.
      expect(request({})).toBe(false);
      expect(request({ available: 'yes' })).toBe(false);
    });

    it('basket.participant.list response names an account (plan 0054, section 2)', () => {
      // The two names are separate fields, and both are required: a registered
      // participant who typed nothing on the join screen still has an account
      // name, which is what stops a screen drawing a role where a name belongs.
      expect(
        validateMessageResponse('basket.participant.list', {
          participants: [
            {
              id: 'p',
              kind: 'REGISTERED',
              displayName: null,
              username: 'Swift Sail',
              guestNumber: null,
              userId: 'u',
              joinedAt: '2026-01-01T00:00:00.000Z',
              lastSeenAt: '2026-01-01T00:00:00.000Z',
              shareLinkId: 'sl',
              // A person the owner added by name never expires (plan 0140).
              expiresAt: null,
            },
            // A guest has no account behind them, so both a null typed name and
            // a null username, and the number is what the screen falls back to.
            // They came by a link, so their access ends (plan 0140, section 5).
            {
              id: 'p2',
              kind: 'GUEST',
              displayName: null,
              username: null,
              guestNumber: 2,
              userId: null,
              joinedAt: '2026-01-01T00:00:00.000Z',
              lastSeenAt: '2026-01-01T00:00:00.000Z',
              shareLinkId: 'sl',
              expiresAt: '2026-01-01T12:00:00.000Z',
            },
          ],
        }).valid
      ).toBe(true);
    });

    it('merge.request response (PENDING, unresolved)', () => {
      expect(
        validateMessageResponse('merge.request', {
          id: 'm',
          zoneId: 'z',
          sourceUserId: 's',
          targetUserId: 't',
          requestedByUserId: 'r',
          status: 'PENDING',
          resolvedByUserId: null,
        }).valid
      ).toBe(true);
    });

    it('realtime.checkZoneAccess response', () => {
      expect(
        validateMessageResponse('realtime.checkZoneAccess', { allowed: true })
          .valid
      ).toBe(true);
    });

    it('line.added domain event envelope', () => {
      expect(
        validateEvent('line.added', {
          event: 'line.added',
          eventId: 'e1',
          zoneId: 'z',
          listId: 'l',
          payload: { id: 'l1' },
        }).valid
      ).toBe(true);
    });

    it('presence.listUpdated event (ListPresence)', () => {
      expect(
        validateEvent('presence.listUpdated', {
          listId: 'l',
          viewers: [],
          editors: [],
        }).valid
      ).toBe(true);
    });

    it('catalog.itemGroupChanged, with a null on each end (plan 0070)', () => {
      // A move between two groups, a join, and a departure. All three are one
      // event shape, and both ends are **null** rather than absent when the
      // product belongs to no group: an absent field would leave the consumer
      // guessing which half of the sync to run.
      expect(
        validateEvent('catalog.itemGroupChanged', {
          eventId: 'e1',
          itemId: 'i1',
          from: 'g-old',
          to: 'g-new',
        }).valid
      ).toBe(true);
      expect(
        validateEvent('catalog.itemGroupChanged', {
          eventId: 'e2',
          itemId: 'i1',
          from: null,
          to: 'g-new',
        }).valid
      ).toBe(true);
      expect(
        validateEvent('catalog.itemGroupChanged', {
          eventId: 'e3',
          itemId: 'i1',
          from: 'g-old',
          to: null,
        }).valid
      ).toBe(true);
      // Without the event id there is nothing for the consumer's inbox to
      // dedupe on, which is the whole of its at least once protection.
      expect(
        validateEvent('catalog.itemGroupChanged', {
          itemId: 'i1',
          from: null,
          to: 'g-new',
        }).valid
      ).toBe(false);
    });

    it('catalog.productGroupDeleted (plan 0070, section 5)', () => {
      expect(
        validateEvent('catalog.productGroupDeleted', {
          eventId: 'e1',
          productGroupId: 'g1',
        }).valid
      ).toBe(true);
    });

    it('user.deleted event and auth.deleteAccount response (plan 0011)', () => {
      expect(validateEvent('user.deleted', { userId: 'u' }).valid).toBe(true);
      expect(
        validateMessageResponse('auth.deleteAccount', {
          userId: 'u',
          deleted: true,
        }).valid
      ).toBe(true);
    });

    it('line.add request may carry a product set (plan 0048, section 1.1)', () => {
      // Picking a group in the composer copies its members here, so a set of
      // several is the ordinary case rather than the exotic one.
      expect(
        validateMessageRequest('line.add', {
          userId: 'u',
          listId: 'li',
          content: 'Milk',
          itemIds: ['item-1', 'item-2'],
        }).valid
      ).toBe(true);
      // ...and omitting it entirely is still a plain line.
      expect(
        validateMessageRequest('line.add', {
          userId: 'u',
          listId: 'li',
          content: 'Something for dinner',
        }).valid
      ).toBe(true);
    });

    it('line.update request takes a favourite and a chain, each an id, a null or absent (plan 0199)', () => {
      const base = { userId: 'u', lineId: 'l' };
      // Absent leaves both alone, and is the request every older client sends.
      expect(validateMessageRequest('line.update', base).valid).toBe(true);
      expect(
        validateMessageRequest('line.update', {
          ...base,
          favoriteItemId: '3f1a0c5e-2b7d-4a6f-8c91-0d2e4b6a8c13',
          preferredSupermarketId: '5d0e7a91-3c44-4b1e-9f27-000000000001',
        }).valid
      ).toBe(true);
      // Null clears, so it is a value the request may carry.
      expect(
        validateMessageRequest('line.update', {
          ...base,
          favoriteItemId: null,
          preferredSupermarketId: null,
        }).valid
      ).toBe(true);
      expect(
        validateMessageRequest('line.update', { ...base, favoriteItemId: 7 })
          .valid
      ).toBe(false);
      expect(
        validateMessageRequest('line.update', {
          ...base,
          preferredSupermarketId: ['chain'],
        }).valid
      ).toBe(false);
    });

    it('a line without its favourite or its chain is not a LineView (plan 0199)', () => {
      const line = {
        id: 'l',
        listId: 'li',
        content: 'Milk',
        quantity: 1,
        unit: 'UNIT',
        itemIds: [],
        pieceEstimate: null,
        reminder: { enabled: true, days: null, amount: null },
        itemSetHash: null,
        productGroupId: null,
        groupItemIds: [],
        favoriteItemId: null,
        preferredSupermarketId: null,
        categoryId: null,
        named: true,
        position: 1,
        approvalStatus: 'PENDING',
        createdByUserId: 'u',
        approvedByUserId: null,
        version: 1,
        boughtCount: 0,
        lastSettlementOutcome: null,
        claimed: false,
        claimedByUserId: null,
        commentCount: null,
        joinedAt: '2026-01-01T00:00:00.000Z',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      };
      expect(validateMessageResponse('line.update', line).valid).toBe(true);
      // `named` since plan 0207: required for the reason the other two are.
      for (const field of [
        'favoriteItemId',
        'preferredSupermarketId',
        'categoryId',
        'named',
      ]) {
        const { [field]: _dropped, ...without } = line as Record<
          string,
          unknown
        >;
        expect(validateMessageResponse('line.update', without).valid).toBe(
          false
        );
      }
      // A boolean and nothing else: null would read as "not named" on a client.
      expect(
        validateMessageResponse('line.update', { ...line, named: null }).valid
      ).toBe(false);
    });

    it('a change states the category on both sides, an id or null (backend plan 0297)', () => {
      const change = {
        id: 'ch',
        kind: 'CATEGORY_CHANGED',
        at: '2026-01-01T00:00:00.000Z',
        unseen: true,
        rowKey: 'l',
        contentBefore: null,
        contentAfter: null,
        quantityBefore: null,
        quantityAfter: null,
        approvalBefore: null,
        approvalAfter: null,
        categoryIdBefore: null,
        categoryIdAfter: 'c',
        actor: null,
        origin: null,
      };
      const valid = (item: Record<string, unknown>) =>
        validateMessageResponse('basket.changes.list', {
          items: [item],
          nextCursor: null,
        }).valid;

      expect(valid(change)).toBe(true);
      expect(valid({ ...change, categoryIdAfter: 7 })).toBe(false);
      for (const field of ['categoryIdBefore', 'categoryIdAfter'] as const) {
        const { [field]: _dropped, ...without } = change;
        expect(valid(without)).toBe(false);
      }
    });

    it('a line carries its comment count, a number or null and never absent (plan 0214)', () => {
      const line = {
        id: 'l',
        listId: 'li',
        content: 'Milk',
        quantity: 1,
        unit: 'UNIT',
        itemIds: [],
        pieceEstimate: null,
        reminder: { enabled: true, days: null, amount: null },
        itemSetHash: null,
        productGroupId: null,
        groupItemIds: [],
        favoriteItemId: null,
        preferredSupermarketId: null,
        categoryId: null,
        named: true,
        position: 1,
        approvalStatus: 'PENDING',
        createdByUserId: 'u',
        approvedByUserId: null,
        version: 1,
        boughtCount: 0,
        lastSettlementOutcome: null,
        claimed: false,
        claimedByUserId: null,
        commentCount: 2,
        joinedAt: '2026-01-01T00:00:00.000Z',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      };
      const valid = (value: unknown) =>
        validateMessageResponse('line.update', value).valid;
      expect(valid(line)).toBe(true);
      expect(valid({ ...line, commentCount: null })).toBe(true);
      expect(valid({ ...line, commentCount: -1 })).toBe(false);
      const { commentCount: _dropped, ...without } = line;
      expect(valid(without)).toBe(false);
    });

    it('a line carries when it joined its list, never absent (backend plan 0296)', () => {
      const line = {
        id: 'l',
        listId: 'li',
        content: 'Milk',
        quantity: 1,
        unit: 'UNIT',
        itemIds: [],
        pieceEstimate: null,
        reminder: { enabled: true, days: null, amount: null },
        itemSetHash: null,
        productGroupId: null,
        groupItemIds: [],
        favoriteItemId: null,
        preferredSupermarketId: null,
        categoryId: null,
        named: true,
        position: 1,
        approvalStatus: 'PENDING',
        createdByUserId: 'u',
        approvedByUserId: null,
        version: 1,
        boughtCount: 0,
        lastSettlementOutcome: null,
        claimed: false,
        claimedByUserId: null,
        commentCount: null,
        joinedAt: '2026-12-18T10:00:00.123Z',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      };
      const valid = (value: unknown) =>
        validateMessageResponse('line.update', value).valid;
      expect(valid(line)).toBe(true);
      const { joinedAt: _dropped, ...without } = line;
      expect(valid(without)).toBe(false);
      expect(valid({ ...line, joinedAt: 'yesterday' })).toBe(false);
    });

    it('every write of a line takes an optional boolean `named` (plan 0207)', () => {
      const add = { userId: 'u', listId: 'li', content: 'Oat drink' };
      const requests: [string, Record<string, unknown>][] = [
        ['line.add', add],
        ['line.addMany', { userId: 'u', listId: 'li', items: [] }],
        ['line.update', { userId: 'u', lineId: 'l' }],
        [
          'basket.line.add',
          {
            basketId: 'b',
            participantId: 'p',
            userId: 'u',
            targetListId: 'li',
            content: 'Oat drink',
          },
        ],
      ];
      for (const [pattern, base] of requests) {
        const withFlag = (named: unknown) =>
          pattern === 'line.addMany'
            ? { ...base, items: [{ content: 'Oat drink', named }] }
            : { ...base, named };
        const without =
          pattern === 'line.addMany'
            ? { ...base, items: [{ content: 'Oat drink' }] }
            : base;

        expect(validateMessageRequest(pattern, without).valid).toBe(true);
        expect(validateMessageRequest(pattern, withFlag(false)).valid).toBe(
          true
        );
        expect(validateMessageRequest(pattern, withFlag('no')).valid).toBe(
          false
        );
      }
    });

    it('every write of a line takes an optional, nullable `categoryId` (backend plan 0297)', () => {
      const category = '5d0e7a91-3c44-4b1e-9f27-000000000009';
      const item = { content: 'Bread' };
      const requests: [
        string,
        (fields: Record<string, unknown>) => Record<string, unknown>,
      ][] = [
        ['line.add', (f) => ({ userId: 'u', listId: 'li', ...item, ...f })],
        [
          'line.addMany',
          (f) => ({ userId: 'u', listId: 'li', items: [{ ...item, ...f }] }),
        ],
        ['line.update', (f) => ({ userId: 'u', lineId: 'l', ...f })],
        [
          'basket.line.add',
          (f) => ({
            basketId: 'b',
            participantId: 'p',
            userId: 'u',
            targetListId: 'li',
            ...item,
            ...f,
          }),
        ],
      ];
      for (const [pattern, body] of requests) {
        const valid = (fields: Record<string, unknown>) =>
          validateMessageRequest(pattern, body(fields)).valid;

        expect(valid({})).toBe(true);
        expect(valid({ categoryId: category })).toBe(true);
        expect(valid({ categoryId: null })).toBe(true);
        expect(valid({ categoryId: 7 })).toBe(false);
      }
    });

    it('a line answers its category, an id or null and never a number (backend plan 0297)', () => {
      const line = {
        id: 'l',
        listId: 'li',
        content: 'Bread',
        quantity: 1,
        unit: 'UNIT',
        itemIds: [],
        reminder: { enabled: true, days: null, amount: null },
        itemSetHash: null,
        productGroupId: null,
        groupItemIds: [],
        favoriteItemId: null,
        preferredSupermarketId: null,
        categoryId: '5d0e7a91-3c44-4b1e-9f27-000000000009',
        pieceEstimate: null,
        named: true,
        position: 1,
        approvalStatus: 'PENDING',
        createdByUserId: 'u',
        approvedByUserId: null,
        version: 1,
        boughtCount: 0,
        lastSettlementOutcome: null,
        claimed: false,
        claimedByUserId: null,
        commentCount: null,
        joinedAt: '2026-01-01T00:00:00.000Z',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      };
      const valid = (value: unknown) =>
        validateMessageResponse('line.update', value).valid;
      expect(valid(line)).toBe(true);
      expect(valid({ ...line, categoryId: null })).toBe(true);
      expect(valid({ ...line, categoryId: 7 })).toBe(false);
    });

    it('catalog item.create request + item.search response (plan 0012)', () => {
      expect(
        validateMessageRequest('item.create', {
          userId: 'owner',
          name: { en: 'Milk', es: 'Leche' },
          categoryIds: ['c-milk'],
          defaultUnit: 'LITER',
        }).valid
      ).toBe(true);
      expect(
        validateMessageResponse('item.search', {
          items: [
            {
              id: 'i',
              name: { en: 'Milk', es: 'Leche' },
              brand: null,
              imageUrl: null,
              imageSource: null,
              imageSupermarketId: null,
              ownImageUrl: null,
              images: [],
              sku: null,
              ean: null,
              eans: [],
              unitSize: null,
              packCount: null,
              pieceCount: null,
              categories: [MILK_CATEGORY],
              defaultUnit: 'LITER',
              productGroupId: null,
            },
          ],
          nextCursor: null,
        }).valid
      ).toBe(true);
    });

    it('a product names its leaves, one or more, and never an enum (plan 0166)', () => {
      const create = (fields: Record<string, unknown>) =>
        validateMessageRequest('item.create', {
          userId: 'owner',
          name: { en: 'Pizza', es: 'Pizza' },
          defaultUnit: 'UNIT',
          ...fields,
        }).valid;
      expect(create({ categoryIds: ['c-pizzas', 'c-frozen-meals'] })).toBe(
        true
      );
      // A product always has a category, so the list is required and not empty.
      expect(create({})).toBe(false);
      expect(create({ categoryIds: [] })).toBe(false);
      // The twelve value column is gone from the wire.
      expect(create({ categoryIds: ['c-pizzas'], category: 'FROZEN' })).toBe(
        false
      );

      const update = (categoryIds: unknown) =>
        validateMessageRequest('item.update', {
          userId: 'owner',
          itemId: 'i',
          categoryIds,
        }).valid;
      expect(update(['c-pizzas'])).toBe(true);
      expect(update([])).toBe(false);

      const view = (categories: unknown) =>
        validateMessageResponse('item.get', {
          id: 'i',
          name: { en: 'Milk', es: 'Leche' },
          brand: null,
          imageUrl: null,
          imageSource: null,
          imageSupermarketId: null,
          ownImageUrl: null,
          images: [],
          sku: null,
          ean: null,
          eans: [],
          unitSize: null,
          packCount: null,
          pieceCount: null,
          categories,
          defaultUnit: 'LITER',
          productGroupId: null,
        }).valid;
      expect(view([MILK_CATEGORY])).toBe(true);
      expect(view([])).toBe(false);
      // A product is only ever on a leaf, so the parent is never null.
      expect(view([{ ...MILK_CATEGORY, parentId: null }])).toBe(false);

      expect(
        validateMessageRequest('item.search', {
          userId: 'u',
          categoryId: 'c-dairy-and-eggs',
        }).valid
      ).toBe(true);
      expect(
        validateMessageRequest('item.search', {
          userId: 'u',
          category: 'DAIRY',
        }).valid
      ).toBe(false);
    });

    it('a product names its leaves by id or by slug, never both (plan 0237, section 3.4)', () => {
      const create = (fields: Record<string, unknown>) =>
        validateMessageRequest('item.create', {
          userId: 'owner',
          name: { en: 'Blender', es: 'Batidora' },
          defaultUnit: 'UNIT',
          ...fields,
        }).valid;
      expect(create({ categorySlugs: ['small-appliances'] })).toBe(true);
      expect(
        create({ categoryIds: ['c-1'], categorySlugs: ['small-appliances'] })
      ).toBe(false);
      expect(create({ categorySlugs: [] })).toBe(false);

      const update = (fields: Record<string, unknown>) =>
        validateMessageRequest('item.updateMany', {
          userId: 'owner',
          items: [{ itemId: 'i', ...fields }],
        }).valid;
      expect(update({ categorySlugs: ['small-appliances'] })).toBe(true);
      expect(update({ packCount: 6 })).toBe(true);
      expect(
        update({ categoryIds: ['c-1'], categorySlugs: ['small-appliances'] })
      ).toBe(false);
    });

    it('item.updateMany is the update op of the items batch (plan 0166)', () => {
      expect(
        validateMessageRequest('item.updateMany', {
          userId: 'owner',
          items: [
            { itemId: 'i-1', categoryIds: ['c-ice-cream'] },
            { itemId: 'i-2', categoryIds: ['c-ice-cream', 'c-other-frozen'] },
          ],
        }).valid
      ).toBe(true);
      expect(
        validateMessageRequest('item.updateMany', {
          userId: 'owner',
          items: [],
        }).valid
      ).toBe(false);
      expect(
        validateMessageRequest('item.updateMany', {
          userId: 'owner',
          items: [{ categoryIds: ['c-ice-cream'] }],
        }).valid
      ).toBe(false);
      expect(
        validateMessageResponse('item.updateMany', { items: [] }).valid
      ).toBe(true);
    });

    it('the category tree, and its admin reads and writes (plan 0166)', () => {
      const root = {
        id: 'c-frozen',
        parentId: null,
        slug: 'frozen',
        name: { en: 'Frozen', es: 'Congelados' },
        position: 8,
        itemCount: 12,
      };
      const leaf = {
        ...root,
        id: 'c-ice-cream',
        parentId: 'c-frozen',
        slug: 'ice-cream',
        name: { en: 'Ice cream', es: 'Helados' },
        position: 3,
        itemCount: 4,
      };
      expect(
        validateMessageRequest('category.tree', { userId: 'harvester' }).valid
      ).toBe(true);
      expect(
        validateMessageResponse('category.tree', { categories: [root, leaf] })
          .valid
      ).toBe(true);
      expect(
        validateMessageResponse('category.list', {
          items: [leaf],
          nextCursor: null,
        }).valid
      ).toBe(true);
      expect(
        validateMessageRequest('category.list', {
          userId: 'owner',
          kind: 'leaf',
        }).valid
      ).toBe(true);
      expect(
        validateMessageRequest('category.list', {
          userId: 'owner',
          kind: 'branch',
        }).valid
      ).toBe(false);

      expect(
        validateMessageRequest('category.create', {
          userId: 'owner',
          parentId: 'c-frozen',
          slug: 'frozen-desserts',
          name: { es: 'Postres congelados' },
        }).valid
      ).toBe(true);
      expect(
        validateMessageRequest('category.create', {
          userId: 'owner',
          slug: 'frozen',
          name: {},
        }).valid
      ).toBe(false);
      // The slug is an identity: an edit cannot carry one.
      expect(
        validateMessageRequest('category.update', {
          userId: 'owner',
          categoryId: 'c-frozen',
          slug: 'frozen-food',
        }).valid
      ).toBe(false);
      expect(
        validateMessageRequest('category.update', {
          userId: 'owner',
          categoryId: 'c-ice-cream',
          parentId: null,
          position: 0,
        }).valid
      ).toBe(true);
      expect(
        validateMessageResponse('category.delete', { id: 'c-ice-cream' }).valid
      ).toBe(true);
    });

    describe('shop sections (plan 0167, as plan 0200 left it)', () => {
      const section = {
        id: 's-pizzas',
        supermarketLocationId: 'loc-1',
        slug: 'pizzas',
        name: { es: 'Pizzas' },
        position: 3,
        categoryIds: ['c-pizzas'],
      };

      it('a section belongs to a shop, covers roots and leaves, and may cover none', () => {
        const create = (fields: Record<string, unknown>) =>
          validateMessageRequest('section.create', {
            userId: 'owner',
            supermarketLocationId: 'loc-1',
            slug: 'frozen',
            name: { en: 'Frozen', es: 'Congelados' },
            ...fields,
          }).valid;
        expect(create({ categoryIds: ['c-frozen', 'c-pizzas'] })).toBe(true);
        // What a map walk creates: an aisle that covers nothing yet.
        expect(create({ categoryIds: [] })).toBe(true);
        expect(create({})).toBe(false);
        expect(create({ categoryIds: ['c-frozen', 'c-frozen'] })).toBe(false);
        // A new section goes after the last one, so a create names no place.
        expect(create({ categoryIds: [], position: 0 })).toBe(false);
        // A chain has no sections.
        expect(
          validateMessageRequest('section.create', {
            userId: 'owner',
            supermarketId: 'mercadona',
            slug: 'frozen',
            name: { es: 'Congelados' },
            categoryIds: [],
          }).valid
        ).toBe(false);

        // The slug is an identity: an edit cannot carry one.
        expect(
          validateMessageRequest('section.update', {
            userId: 'owner',
            sectionId: 's-pizzas',
            categoryIds: ['c-pizzas'],
            position: 1,
          }).valid
        ).toBe(true);
        expect(
          validateMessageRequest('section.update', {
            userId: 'owner',
            sectionId: 's-pizzas',
            slug: 'pizza',
          }).valid
        ).toBe(false);

        expect(validateMessageResponse('section.get', section).valid).toBe(
          true
        );
        expect(validateMessageResponse('section.create', section).valid).toBe(
          true
        );
        // The chain id and the shop count left with the chain's sections.
        const { supermarketLocationId: _shop, ...ofNoShop } = section;
        expect(
          validateMessageResponse('section.get', {
            ...ofNoShop,
            supermarketId: 'mercadona',
          }).valid
        ).toBe(false);
        expect(
          validateMessageResponse('section.get', {
            ...section,
            locationCount: 12,
          }).valid
        ).toBe(false);
        expect(
          validateMessageResponse('section.delete', { id: 's-pizzas' }).valid
        ).toBe(true);
      });

      it('a shop’s list is read with no account, and carries no source', () => {
        expect(
          validateMessageRequest('section.forLocation', {
            supermarketLocationId: 'loc-1',
          }).valid
        ).toBe(true);
        expect(
          validateMessageResponse('section.forLocation', {
            sections: [section],
          }).valid
        ).toBe(true);
        expect(
          validateMessageResponse('section.forLocation', { sections: [] }).valid
        ).toBe(true);
        for (const source of ['LOCATION', 'CHAIN']) {
          expect(
            validateMessageResponse('section.forLocation', {
              sections: [section],
              source,
            }).valid
          ).toBe(false);
        }

        const put = (sectionIds: unknown) =>
          validateMessageRequest('section.setForLocation', {
            userId: 'owner',
            supermarketLocationId: 'loc-1',
            sectionIds,
          }).valid;
        expect(put(['s-pizzas', 's-frozen'])).toBe(true);
        // Empty orders nothing, and is still a well formed request.
        expect(put([])).toBe(true);
        expect(put(['s-pizzas', 's-pizzas'])).toBe(false);
        expect(put(undefined)).toBe(false);
      });

      it('no subject lists the sections of a chain, and none pins a product', () => {
        const subjects = Object.values(SECTION_PATTERNS) as string[];
        expect(subjects).not.toContain('section.list');
        expect(subjects).not.toContain('section.listPins');
        expect(subjects).not.toContain('section.setPins');
      });

      it('the read answers many products at one shop, and no product is pinned', () => {
        expect(
          validateMessageRequest('section.itemsAtLocation', {
            supermarketLocationId: 'loc-1',
            itemIds: ['i-pizza', 'i-milk'],
          }).valid
        ).toBe(true);
        expect(
          validateMessageRequest('section.itemsAtLocation', {
            supermarketLocationId: 'loc-1',
          }).valid
        ).toBe(false);
        const answer = (step: string) =>
          validateMessageResponse('section.itemsAtLocation', {
            items: [{ itemId: 'i-pizza', sectionIds: [], step }],
          }).valid;
        expect(answer('COVERED')).toBe(true);
        expect(answer('NONE')).toBe(true);
        expect(answer('PINNED')).toBe(false);
        expect(answer('GUESSED')).toBe(false);
        expect(
          validateMessageResponse('section.itemsAtLocation', {
            source: 'CHAIN',
            items: [],
          }).valid
        ).toBe(false);
      });

      it('a basket product at a shop may carry its sections, and need not', () => {
        const validate = createContractsAjv().getSchema(
          'luna://basket/BasketProductView'
        );
        const product = {
          id: 'i-pizza',
          name: { es: 'Pizza' },
          brand: null,
          imageUrl: null,
          imageSource: null,
          imageSupermarketId: null,
          ownImageUrl: null,
          images: [],
          sku: null,
          ean: null,
          eans: [],
          unitSize: null,
          packCount: null,
          pieceCount: null,
          categories: [MILK_CATEGORY],
          defaultUnit: 'UNIT',
          productGroupId: null,
          atShop: null,
        };
        expect(validate?.(product)).toBe(true);
        expect(validate?.({ ...product, sectionIds: [] })).toBe(true);
        expect(validate?.({ ...product, sectionIds: ['s-pizzas'] })).toBe(true);
        expect(validate?.({ ...product, sectionIds: null })).toBe(false);
      });
    });

    it('the harvest create override names leaf slugs (plan 0166)', () => {
      expect(
        validateMessageRequest('sourceEntry.createItem', {
          userId: 'owner',
          entryId: 'e',
          categorySlugs: ['ice-cream'],
        }).valid
      ).toBe(true);
      expect(
        validateMessageRequest('sourceEntry.createItem', {
          userId: 'owner',
          entryId: 'e',
          categorySlugs: [],
        }).valid
      ).toBe(false);
      expect(
        validateMessageRequest('sourceEntry.createItem', {
          userId: 'owner',
          entryId: 'e',
          category: 'FROZEN',
        }).valid
      ).toBe(false);
    });

    it('a pack count is a whole number from 2 to 1000, or null (plan 0162)', () => {
      const update = (packCount: unknown) =>
        validateMessageRequest('item.update', {
          userId: 'owner',
          itemId: 'i',
          packCount,
        }).valid;
      expect(update(6)).toBe(true);
      expect(update(null)).toBe(true);
      expect(update(1)).toBe(false);
      expect(update(1001)).toBe(false);
      expect(update(2.5)).toBe(false);

      expect(
        validateMessageRequest('item.fillPackCounts', {
          userId: 'harvester',
          entries: [{ itemId: 'i', packCount: 6 }],
        }).valid
      ).toBe(true);
      expect(
        validateMessageRequest('item.fillPackCounts', {
          userId: 'harvester',
          entries: [{ itemId: 'i', packCount: null }],
        }).valid
      ).toBe(false);
      expect(
        validateMessageResponse('item.fillPackCounts', { written: 3 }).valid
      ).toBe(true);
    });

    it('a weight fill carries grams above zero and answers three counts (plan 0244)', () => {
      const fill = (approxWeight: unknown) =>
        validateMessageRequest('item.setApproxWeights', {
          userId: 'harvester',
          entries: [{ itemId: 'i', approxWeight }],
        }).valid;
      expect(fill(1560)).toBe(true);
      expect(fill(1560.5)).toBe(true);
      expect(fill(0)).toBe(false);
      expect(fill(null)).toBe(false);
      expect(
        validateMessageResponse('item.setApproxWeights', {
          written: 3,
          skippedHasSize: 1,
          skippedSetByAdmin: 0,
          skippedHasStep: 2,
        }).valid
      ).toBe(true);
      expect(
        validateMessageResponse('item.setApproxWeights', { written: 3 }).valid
      ).toBe(false);
    });

    it('a product view states its step from the list, and a write leaves the list to catalog (plan 0261)', () => {
      const view = (extra: Record<string, unknown>) =>
        validateMessageResponse('item.get', {
          id: 'i',
          name: { en: 'Chicken', es: 'Pollo' },
          brand: null,
          imageUrl: null,
          imageSource: null,
          imageSupermarketId: null,
          ownImageUrl: null,
          images: [],
          sku: null,
          ean: null,
          eans: [],
          unitSize: null,
          packCount: null,
          pieceCount: null,
          categories: [MILK_CATEGORY],
          defaultUnit: 'KILOGRAM',
          productGroupId: null,
          ...extra,
        }).valid;
      // Not required, so a view built before the plan still validates.
      expect(view({})).toBe(true);
      expect(view({ quantityStep: null })).toBe(true);
      expect(view({ quantityStep: 100 })).toBe(true);
      expect(view({ quantityStep: 30 })).toBe(false);
      expect(view({ quantityStep: '100' })).toBe(false);

      // Catalog, not the schema, refuses a step off the list, so a caller on
      // the bus meets `item_quantity_step_not_allowed` and not a schema error.
      const update = (quantityStep: unknown) =>
        validateMessageRequest('item.update', {
          userId: 'owner',
          itemId: 'i',
          quantityStep,
          expect: { quantityStep: null },
        }).valid;
      expect(update(100)).toBe(true);
      expect(update(30)).toBe(true);
      expect(update(null)).toBe(true);
      expect(update(2.5)).toBe(false);
      expect(
        validateMessageRequest('item.create', {
          userId: 'owner',
          name: { es: 'Pollo' },
          categoryIds: ['c'],
          defaultUnit: 'KILOGRAM',
          quantityStep: 100,
        }).valid
      ).toBe(true);
      expect(
        validateMessageRequest('item.createMany', {
          userId: 'owner',
          items: [
            {
              name: { es: 'Pollo' },
              categoryIds: ['c'],
              defaultUnit: 'KILOGRAM',
              quantityStep: 100,
            },
          ],
        }).valid
      ).toBe(true);
      expect(
        validateMessageRequest('item.updateMany', {
          userId: 'owner',
          items: [{ itemId: 'i', quantityStep: 250 }],
        }).valid
      ).toBe(true);
    });

    it('a piece count is a whole number from 2 to 10000, or null, on the view and every write (plan 0278)', () => {
      const product = {
        id: 'i',
        name: { en: 'Candies', es: 'Caramelos' },
        brand: null,
        imageUrl: null,
        imageSource: null,
        imageSupermarketId: null,
        ownImageUrl: null,
        images: [],
        sku: null,
        ean: null,
        eans: [],
        unitSize: 70,
        packCount: 2,
        categories: [MILK_CATEGORY],
        defaultUnit: 'GRAM',
        productGroupId: null,
      };
      const view = (pieceCount: unknown) =>
        validateMessageResponse('item.get', { ...product, pieceCount }).valid;
      // Required, as the pack count is: catalog fills it on every view.
      expect(validateMessageResponse('item.get', product).valid).toBe(false);
      for (const pieceCount of [null, 2, 100, 10000]) {
        expect(view(pieceCount)).toBe(true);
      }
      for (const pieceCount of [1, 10001, 2.5, '100']) {
        expect(view(pieceCount)).toBe(false);
      }
      // The basket's product spreads the view's fields, so it carries it too.
      const basketProduct = createContractsAjv().getSchema(
        'luna://basket/BasketProductView'
      );
      expect(
        basketProduct?.({ ...product, pieceCount: 100, atShop: null })
      ).toBe(true);
      expect(basketProduct?.({ ...product, atShop: null })).toBe(false);

      const writes = (pieceCount: unknown) => [
        validateMessageRequest('item.create', {
          userId: 'owner',
          name: { es: 'Caramelos' },
          categoryIds: ['c'],
          defaultUnit: 'GRAM',
          unitSize: 35,
          pieceCount,
        }).valid,
        validateMessageRequest('item.createMany', {
          userId: 'owner',
          items: [
            {
              name: { es: 'Caramelos' },
              categoryIds: ['c'],
              defaultUnit: 'GRAM',
              unitSize: 35,
              pieceCount,
            },
          ],
        }).valid,
        validateMessageRequest('item.update', {
          userId: 'owner',
          itemId: 'i',
          pieceCount,
        }).valid,
        validateMessageRequest('item.updateMany', {
          userId: 'owner',
          items: [{ itemId: 'i', pieceCount }],
        }).valid,
      ];
      for (const pieceCount of [null, 2, 50, 10000]) {
        expect(writes(pieceCount)).toEqual([true, true, true, true]);
      }
      for (const pieceCount of [1, 10001, 2.5]) {
        expect(writes(pieceCount)).toEqual([false, false, false, false]);
      }

      // An expectation compares a value, so it states no bounds.
      const expecting = (pieceCount: unknown) =>
        validateMessageRequest('item.update', {
          userId: 'owner',
          itemId: 'i',
          sku: 'X',
          expect: { pieceCount },
        }).valid;
      expect(expecting(null)).toBe(true);
      expect(expecting(100)).toBe(true);
      expect(expecting(2.5)).toBe(false);
    });

    it('a create and an edit state a weight and who wrote it (plan 0244)', () => {
      const create = (extra: Record<string, unknown>) =>
        validateMessageRequest('item.create', {
          userId: 'harvester',
          name: { es: 'Queso' },
          categoryIds: ['c'],
          defaultUnit: 'KILOGRAM',
          ...extra,
        }).valid;
      expect(create({ approxWeight: 1560, approxWeightSetBy: 'SOURCE' })).toBe(
        true
      );
      expect(create({ approxWeight: null })).toBe(true);
      expect(create({ approxWeightSetBy: 'RUN' })).toBe(false);
      expect(
        validateMessageRequest('item.update', {
          userId: 'owner',
          itemId: 'i',
          approxWeight: 1560,
          expect: { approxWeight: null },
        }).valid
      ).toBe(true);
      // Catalog, not the schema, refuses SOURCE from a person: the schema
      // cannot tell a service from an operator.
      expect(
        validateMessageRequest('item.update', {
          userId: 'harvester',
          itemId: 'i',
          approxWeight: 1560,
          approxWeightSetBy: 'SOURCE',
        }).valid
      ).toBe(true);
      expect(
        validateMessageRequest('item.update', {
          userId: 'harvester',
          itemId: 'i',
          approxWeightSetBy: 'RUN',
        }).valid
      ).toBe(false);
      expect(
        validateMessageRequest('item.updateMany', {
          userId: 'harvester',
          items: [{ itemId: 'i', approxWeightSetBy: 'SOURCE' }],
        }).valid
      ).toBe(true);
    });

    it('a create names the row it is for, and the lookup reads it back (plan 0244, section 7.4)', () => {
      const create = (createdFromEntry: unknown) =>
        validateMessageRequest('item.create', {
          userId: 'harvester',
          name: { es: 'Queso' },
          categoryIds: ['c'],
          defaultUnit: 'KILOGRAM',
          createdFromEntry,
        }).valid;
      expect(create('s1:24700')).toBe(true);
      expect(create('')).toBe(false);
      expect(create(null)).toBe(false);
      expect(
        validateMessageRequest('item.findCreatedFromEntry', {
          userId: 'harvester',
          createdFromEntry: 's1:24700',
        }).valid
      ).toBe(true);
      expect(
        validateMessageRequest('item.findCreatedFromEntry', {
          userId: 'harvester',
        }).valid
      ).toBe(false);
      expect(
        validateMessageResponse('item.findCreatedFromEntry', { item: null })
          .valid
      ).toBe(true);
      expect(
        validateMessageResponse('item.findCreatedFromEntry', {}).valid
      ).toBe(false);
    });

    it('an item search with scopes quotes a price on the item (plan 0048)', () => {
      // `bestOffer` is optional and absent everywhere else, which is what let it
      // be added to the one view every catalog read already answers with.
      expect(
        validateMessageResponse('item.search', {
          items: [
            {
              id: 'i',
              name: { en: 'Milk', es: 'Leche' },
              brand: 'Pascual',
              imageUrl: null,
              imageSource: null,
              imageSupermarketId: null,
              ownImageUrl: null,
              images: [],
              sku: null,
              ean: null,
              eans: [],
              unitSize: 1,
              packCount: 6,
              pieceCount: null,
              categories: [MILK_CATEGORY],
              defaultUnit: 'LITER',
              productGroupId: 'g',
              bestOffer: {
                itemId: 'i',
                priceScopeId: 's',
                price: 1.15,
                currency: 'EUR',
                unitPrice: 1.15,
                unitPriceLabel: 'L',
                observedAt: '2026-08-30T10:00:00.000Z',
                sourceKind: 'OFFICIAL_API',
                stale: false,
              },
            },
          ],
          nextCursor: null,
        }).valid
      ).toBe(true);
    });

    it('item.searchOffers returns a group with no priced member (plan 0048, section 3)', () => {
      // The case, not the edge case: the harvester is off outside development,
      // so a group whose members carry no price is most of the catalog, and it
      // still has to be suggestible.
      expect(
        validateMessageResponse('item.searchOffers', {
          items: [
            {
              group: {
                id: 'g',
                name: { en: 'Milk', es: 'Leche' },
                slug: 'milk',
                referenceUnit: 'LITER',
                synonyms: { en: ['milk'], es: ['leche'] },
              },
              cheapestItem: null,
              offer: null,
              // Unpriced and still worth choosing: the members are what the
              // composer attaches, and they exist whether or not anybody has a
              // price for them.
              itemIds: ['i1', 'i2'],
            },
          ],
          nextCursor: null,
        }).valid
      ).toBe(true);
    });

    it('item.searchOffers must say which products a group holds (plan 0048, section 1.1)', () => {
      // Required rather than optional, because the client's whole use of a group
      // suggestion is the set: a response without it produces a row that offers
      // to add zero products and a line with none attached.
      expect(
        validateMessageResponse('item.searchOffers', {
          items: [
            {
              group: {
                id: 'g',
                name: { en: 'Milk', es: 'Leche' },
                slug: 'milk',
                referenceUnit: 'LITER',
                synonyms: { en: ['milk'], es: ['leche'] },
              },
              cheapestItem: null,
              offer: null,
            },
          ],
          nextCursor: null,
        }).valid
      ).toBe(false);
    });

    it('item.searchOffers takes scopes, and takes none (plan 0048, section 3.1)', () => {
      expect(
        validateMessageRequest('item.searchOffers', {
          userId: 'u',
          query: 'leche',
          priceScopeIds: ['s1', 's2'],
        }).valid
      ).toBe(true);
      // No scopes is not an error. It means no prices, and the suggestions still
      // work; resolving a default from the profile is plan 0049.
      expect(
        validateMessageRequest('item.searchOffers', {
          userId: 'u',
          query: 'leche',
        }).valid
      ).toBe(true);
    });

    it('productGroup.create requires a slug and a reference unit (plan 0048)', () => {
      expect(
        validateMessageRequest('productGroup.create', {
          userId: 'owner',
          name: { en: 'Milk', es: 'Leche' },
          slug: 'milk',
          referenceUnit: 'LITER',
          synonyms: { en: ['milk'], es: ['leche'] },
        }).valid
      ).toBe(true);
      // Without the unit there is no answer to "cheaper per what", which is the
      // only question a group exists to make askable.
      expect(
        validateMessageRequest('productGroup.create', {
          userId: 'owner',
          name: { en: 'Milk', es: 'Leche' },
          slug: 'milk',
        }).valid
      ).toBe(false);
    });

    it('harvest.spawn request + harvest.run.get response (plan 0038)', () => {
      expect(
        validateMessageRequest('harvest.spawn', {
          userId: 'owner',
          mode: 'STORE_DISCOVERY',
          postalCode: '14013',
          country: 'ES',
          radiusMetres: 3000,
        }).valid
      ).toBe(true);
      expect(
        validateMessageResponse('harvest.run.get', {
          id: 'r',
          // Null because a store discovery run belongs to a postal code and a
          // radius, not to one chain (plan 0038, section 4.2).
          supermarketId: null,
          sourceId: null,
          mode: 'STORE_DISCOVERY',
          trigger: 'MANUAL',
          status: 'RUNNING',
          requestedAt: '2026-08-30T10:00:00.000Z',
          startedAt: '2026-08-30T10:00:01.000Z',
          finishedAt: null,
          heartbeatAt: '2026-08-30T10:00:11.000Z',
          totalPlanned: 26,
          processed: 12,
          created: 12,
          updated: 0,
          unchanged: 0,
          notFound: 0,
          // Nothing a store discovery run does is skipped by a rule, and it
          // reads no document: both fields are stated rather than left out
          // (plan 0081, section 7).
          skipped: 0,
          failed: 0,
          stage: 'OVERPASS',
          stageLabel: 'Querying OpenStreetMap',
          warnings: [],
          documentSha256: null,
          abortRequestedAt: null,
          error: null,
          // Empty: a run says nothing beyond its counters until it has something
          // to say, which for a store discovery is never (plan 0085).
          report: {},
          correlationId: 'c',
          requestedByUserId: 'owner',
          // Null on a run whose writes still stand, and stated rather than
          // left out: a revert is a fact about the run and every field of the
          // view is required (plan 0082, section 5).
          revertedAt: null,
          revertedByUserId: null,
          revertedPriceCount: null,
        }).valid
      ).toBe(true);
    });

    it('itemPrice.addBatch writes one kind for one scope with its run (plan 0080, section 9)', () => {
      expect(
        validateMessageRequest('itemPrice.addBatch', {
          userId: 'owner',
          priceScopeId: 'scope-1',
          sourceKind: 'OFFICIAL_API',
          sourceRunId: 'run-1',
          entries: [
            {
              itemId: 'i',
              price: 1.8,
              currency: 'EUR',
              unitPrice: 4.5,
              // The source's own label, verbatim. It reads "100 ml" on a per
              // litre number, which is why it is text and not a unit.
              unitPriceLabel: '100 ml',
              observedAt: '2026-08-30T10:00:00.000Z',
            },
          ],
        }).valid
      ).toBe(true);
      expect(
        validateMessageResponse('itemPrice.addBatch', {
          inserted: 1,
          confirmed: 0,
        }).valid
      ).toBe(true);
    });

    it('itemPrice.add refuses a caller supplied override snapshot (plan 0080, section 4.2)', () => {
      const request = {
        userId: 'owner',
        itemId: 'i',
        priceScopeId: 'scope-1',
        sourceKind: 'ADMIN',
        price: 1.29,
        currency: 'EUR',
      };
      expect(validateMessageRequest('itemPrice.add', request).valid).toBe(true);
      expect(
        validateMessageRequest('itemPrice.add', {
          ...request,
          overrides: { OFFICIAL_API: { price: 1.19, unitPrice: null } },
        }).valid
      ).toBe(false);
      expect(
        validateMessageResponse('itemPrice.add', {
          id: 'p1',
          itemId: 'i',
          priceScopeId: 'scope-1',
          sourceKind: 'ADMIN',
          price: 1.29,
          currency: 'EUR',
          unitPrice: null,
          unitPriceLabel: null,
          observedAt: '2026-09-05T10:00:00.000Z',
          lastObservedAt: '2026-09-05T10:00:00.000Z',
          validFrom: null,
          validUntil: null,
          sourceRunId: null,
          lastObservedRunId: null,
          overrides: { OFFICIAL_API: { price: 1.19, unitPrice: null } },
          protectedUntil: '2026-09-12T10:00:00.000Z',
          // No leaflet wrote this row, so it has no tile behind it (plan 0081,
          // section 6.4).
          details: null,
        }).valid
      ).toBe(true);
    });

    it('supermarketItem.get answers the materialized row with its flag (plan 0080, section 7)', () => {
      expect(
        validateMessageResponse('supermarketItem.get', {
          id: 'si',
          itemId: 'i',
          priceScopeId: 'scope-1',
          price: 1.19,
          currency: 'EUR',
          unitPrice: null,
          unitPriceLabel: null,
          observedAt: '2026-08-30T10:00:00.000Z',
          sourceKind: 'OFFICIAL_API',
          stale: true,
          validUntil: null,
          itemPriceId: 'p1',
          available: true,
        }).valid
      ).toBe(true);
    });

    it('zone.get response carries the summary and the preview (plan 0017)', () => {
      expect(
        validateMessageResponse('zone.get', {
          id: 'z',
          name: 'Home',
          status: 'ACTIVE',
          ownerUserId: 'u',
          config: {},
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
          myRole: 'OWNER',
          myStatus: 'APPROVED',
          counts: {
            memberCount: 3,
            listCount: 2,
            pendingRequestCount: 1,
            firstPendingRequesterName: 'Ines',
          },
          lists: [
            { id: 'l', name: 'Groceries', lineCount: 12, wantedCount: 7 },
          ],
          ownerUsername: 'Marc',
        }).valid
      ).toBe(true);
    });

    it('a zone summary may withhold governance and preview nothing (plan 0017, section 6)', () => {
      expect(
        validateMessageResponse('zone.get', {
          id: 'z',
          name: 'Home',
          status: 'ACTIVE',
          ownerUserId: 'u',
          config: {},
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
          myRole: 'MEMBER',
          myStatus: 'APPROVED',
          counts: {
            memberCount: 3,
            listCount: 0,
            pendingRequestCount: null,
            firstPendingRequesterName: null,
          },
          lists: [],
          ownerUsername: 'Marc',
        }).valid
      ).toBe(true);
    });

    it('a pending applicant is named the approver but no governance (plan 0024, section 2)', () => {
      // The combination the waiting card needs, and the one a careless
      // authorization change is most likely to break in either direction.
      expect(
        validateMessageResponse('zone.get', {
          id: 'z',
          name: 'Flat 3B',
          status: 'ACTIVE',
          ownerUserId: 'u',
          config: {},
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
          myRole: 'MEMBER',
          myStatus: 'PENDING',
          counts: {
            memberCount: 3,
            listCount: 0,
            pendingRequestCount: null,
            firstPendingRequesterName: null,
          },
          lists: [],
          ownerUsername: 'Marc',
        }).valid
      ).toBe(true);
    });

    it('a zone that lost its owner has no owner name (plan 0024, section 2.2)', () => {
      expect(
        validateMessageResponse('zone.get', {
          id: 'z',
          name: 'Home',
          status: 'ACTIVE',
          ownerUserId: null,
          config: {},
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
          myRole: 'ADMIN',
          myStatus: 'APPROVED',
          counts: {
            memberCount: 3,
            listCount: 0,
            pendingRequestCount: 0,
            firstPendingRequesterName: null,
          },
          lists: [],
          ownerUsername: null,
        }).valid
      ).toBe(true);
    });

    it('a zone carries no join code (backend plan 0289)', () => {
      expect(
        validateMessageResponse('zone.create', {
          id: 'z',
          name: 'Home',
          joinCode: 'ABCD1234',
          status: 'ACTIVE',
          ownerUserId: null,
          config: {},
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        }).valid
      ).toBe(false);
    });

    it('zone.join takes a token and refuses a code (backend plan 0289)', () => {
      const join = (body: Record<string, unknown>) =>
        validateMessageRequest('zone.join', {
          userId: 'u',
          username: 'Ana',
          ...body,
        }).valid;
      expect(join({ inviteToken: 'k3Y9xQ2mVb7nP4wR8tL1sD6fG0hJ5aZc' })).toBe(
        true
      );
      expect(join({ joinCode: 'ABCD1234' })).toBe(false);
      expect(join({})).toBe(false);
    });

    it('zone.countsMine response (plan 0017, section 3.5)', () => {
      expect(
        validateMessageResponse('zone.countsMine', {
          owned: 1,
          joined: 2,
          pending: 1,
          total: 3,
        }).valid
      ).toBe(true);
    });

    it('membership.list request and page (plan 0017, section 5)', () => {
      expect(
        validateMessageRequest('membership.list', {
          userId: 'u',
          zoneId: 'z',
          statuses: ['PENDING'],
          order: 'joined',
        }).valid
      ).toBe(true);
      expect(
        validateMessageResponse('membership.list', {
          items: [
            {
              id: 'm',
              zoneId: 'z',
              userId: 'u',
              username: 'Ines',
              role: 'MEMBER',
              status: 'PENDING',
              createdAt: '2026-01-01T00:00:00.000Z',
              updatedAt: '2026-01-01T00:00:00.000Z',
            },
          ],
          nextCursor: null,
        }).valid
      ).toBe(true);
    });

    it('list.create response carries its line counts (plan 0017, section 3.4)', () => {
      expect(
        validateMessageResponse('list.create', {
          id: 'l',
          zoneId: 'z',
          name: 'Groceries',
          createdByUserId: 'u',
          counts: { lineCount: 0, wantedCount: 0 },
          autoApproveLines: false,
          sharedWithZone: true,
          myPermissions: ['READ', 'WRITE', 'DECIDE', 'MANAGE'],
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        }).valid
      ).toBe(true);
    });

    it('list.getAccess returns the stored rows only (plan 0036, section 6)', () => {
      expect(
        validateMessageResponse('list.getAccess', {
          listId: 'l',
          entries: [{ membershipId: 'm', permissions: ['READ', 'DECIDE'] }],
        }).valid
      ).toBe(true);
    });

    it('zone.countsUpdated travels in the domain event envelope (plan 0017, section 9)', () => {
      expect(
        validateEvent('zone.countsUpdated', {
          event: 'zone.countsUpdated',
          eventId: 'e1',
          zoneId: 'z',
          payload: {
            zoneId: 'z',
            counts: {
              memberCount: 3,
              pendingRequestCount: null,
              firstPendingRequesterName: null,
            },
          },
        }).valid
      ).toBe(true);
    });

    it('stats.identity and stats.core (plan 0017, section 8)', () => {
      expect(validateMessageRequest('stats.identity', {}).valid).toBe(true);
      expect(
        validateMessageResponse('stats.identity', {
          users: 10,
          registeredUsers: 7,
          temporaryUsers: 3,
        }).valid
      ).toBe(true);
      expect(
        validateMessageResponse('stats.core', { zones: 4, activeZones: 3 })
          .valid
      ).toBe(true);
    });
  });

  describe('malformed payloads fail', () => {
    it('rejects a basket that does not say what kind it is (plan 0133)', () => {
      // Required, with no default on the wire and none on the column either: a
      // basket whose kind nothing states is one seven queries would each answer
      // differently about.
      expect(
        validateMessageResponse('basket.get', {
          id: 'gl',
          name: null,
          status: 'OPEN',
          generatedAt: '2026-01-01T00:00:00.000Z',
          sources: [],
          lines: [],
        }).valid
      ).toBe(false);
    });

    it('missing a required field', () => {
      expect(
        validateMessageRequest('auth.register', { email: 'a@b.com' }).valid
      ).toBe(false);
    });

    it('a bad enum value', () => {
      expect(
        validateMessageResponse('zone.create', {
          id: 'z',
          name: 'Home',
          status: 'FOO',
          ownerUserId: null,
          config: {},
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        }).valid
      ).toBe(false);
    });

    it('a wrong scalar type', () => {
      expect(
        validateMessageRequest('zone.listMine', {
          userId: 'u',
          limit: '10',
        }).valid
      ).toBe(false);
    });

    it('an unexpected extra property', () => {
      expect(
        validateMessageRequest('zone.create', {
          userId: 'u',
          name: 'Home',
          username: 'me',
          evil: true,
        }).valid
      ).toBe(false);
    });

    it('null where a string is required', () => {
      expect(
        validateMessageResponse('zone.create', {
          id: 'z',
          name: null,
          status: 'ACTIVE',
          ownerUserId: null,
          config: {},
        }).valid
      ).toBe(false);
    });

    it('accepts null for a genuinely nullable field (regression guard)', () => {
      expect(
        validateMessageResponse('zone.create', {
          id: 'z',
          name: 'Home',
          status: 'ACTIVE',
          ownerUserId: null,
          config: {},
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        }).valid
      ).toBe(true);
    });

    describe('a name in one language (plan 0079)', () => {
      const create = (name: unknown) =>
        validateMessageRequest('supermarket.create', { userId: 'owner', name })
          .valid;

      it('accepts a name in either language alone, or both', () => {
        expect(create({ es: 'Leche' })).toBe(true);
        expect(create({ en: 'Milk' })).toBe(true);
        expect(create({ en: 'Milk', es: 'Leche' })).toBe(true);
      });

      it('refuses a name in no language', () => {
        expect(create({})).toBe(false);
      });

      it('refuses null: a missing language is an absent key, not a null one', () => {
        expect(create({ en: null, es: 'Leche' })).toBe(false);
      });

      it('refuses a blank string in any language', () => {
        expect(create({ en: '', es: 'Leche' })).toBe(false);
      });

      it('refuses a language the catalog does not serve', () => {
        expect(create({ fr: 'Lait' })).toBe(false);
      });
    });

    it('catalog item.create rejects a missing required enum (plan 0012)', () => {
      expect(
        validateMessageRequest('item.create', {
          userId: 'owner',
          name: { en: 'Milk', es: 'Leche' },
          defaultUnit: 'LITER',
        }).valid
      ).toBe(false);
    });

    it('a zone summary must not omit the counts block (plan 0017)', () => {
      expect(
        validateMessageResponse('zone.get', {
          id: 'z',
          name: 'Home',
          status: 'ACTIVE',
          ownerUserId: 'u',
          config: {},
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
          myRole: 'OWNER',
          myStatus: 'APPROVED',
          lists: [],
        }).valid
      ).toBe(false);
    });

    it('a zone summary must carry the owner name, even as null (plan 0024)', () => {
      expect(
        validateMessageResponse('zone.get', {
          id: 'z',
          name: 'Home',
          status: 'ACTIVE',
          ownerUserId: 'u',
          config: {},
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
          myRole: 'OWNER',
          myStatus: 'APPROVED',
          counts: {
            memberCount: 1,
            listCount: 0,
            pendingRequestCount: 0,
            firstPendingRequesterName: null,
          },
          lists: [],
        }).valid
      ).toBe(false);
    });

    it('stats takes no arguments (plan 0017, section 8)', () => {
      expect(validateMessageRequest('stats.core', { zoneId: 'z' }).valid).toBe(
        false
      );
    });
  });
});

describe('the shops near a point and the recent shops (plan 0164)', () => {
  const candidate = {
    id: 'loc-1',
    supermarketId: 's-1',
    supermarketName: { en: 'Lidl', es: 'Lidl' },
    supermarketLogoUrl: null,
    label: null,
    address: 'Calle Mayor 3',
    city: 'Córdoba',
    postalCode: '14001',
    inProfile: true,
    sections: [],
    distanceMetres: 120,
    excluded: false,
  };

  it('supermarketLocation.nearby takes a point with the profile, and answers a pick or a reason', () => {
    expect(
      validateMessageRequest('supermarketLocation.nearby', {
        latitude: 37.88,
        longitude: -4.77,
        accuracyMetres: 12,
        profilePostalCodes: ['14001'],
        excludedSupermarketIds: [],
        excludedSupermarketLocationIds: [],
      }).valid
    ).toBe(true);
    expect(
      validateMessageRequest('supermarketLocation.nearby', {
        latitude: 91,
        longitude: -4.77,
        accuracyMetres: 12,
        profilePostalCodes: [],
        excludedSupermarketIds: [],
        excludedSupermarketLocationIds: [],
      }).valid
    ).toBe(false);
    expect(
      validateMessageResponse('supermarketLocation.nearby', {
        candidates: [candidate],
        pick: { locationId: 'loc-1', distanceMetres: 120 },
        noPick: null,
      }).valid
    ).toBe(true);
    for (const noPick of [
      'NONE_NEARBY',
      'LOW_ACCURACY',
      'AMBIGUOUS',
      'OUTSIDE_PROFILE',
    ]) {
      expect(
        validateMessageResponse('supermarketLocation.nearby', {
          candidates: [],
          pick: null,
          noPick,
        }).valid
      ).toBe(true);
    }
    expect(
      validateMessageResponse('supermarketLocation.nearby', {
        candidates: [],
        pick: null,
        noPick: 'SOMEWHERE_ELSE',
      }).valid
    ).toBe(false);
    // A candidate always says whether the profile refuses it.
    const { excluded: _excluded, ...unmarked } = candidate;
    expect(
      validateMessageResponse('supermarketLocation.nearby', {
        candidates: [unmarked],
        pick: null,
        noPick: 'AMBIGUOUS',
      }).valid
    ).toBe(false);
  });

  it('supermarketLocation.shopsById answers the shop view of plan 0163', () => {
    expect(
      validateMessageRequest('supermarketLocation.shopsById', {
        supermarketLocationIds: ['loc-1'],
        profilePostalCodes: [],
      }).valid
    ).toBe(true);
    const { distanceMetres: _d, excluded: _e, ...shop } = candidate;
    expect(
      validateMessageResponse('supermarketLocation.shopsById', {
        shops: [shop],
      }).valid
    ).toBe(true);
  });

  it('purchase.recentShops answers ids and dates for one account', () => {
    expect(
      validateMessageRequest('purchase.recentShops', { userId: 'u-1' }).valid
    ).toBe(true);
    expect(
      validateMessageResponse('purchase.recentShops', {
        shops: [
          {
            supermarketLocationId: 'loc-1',
            lastBoughtAt: '2026-09-20T10:00:00.000Z',
          },
        ],
      }).valid
    ).toBe(true);
  });
});

describe('what a shop picker row needs (plan 0170)', () => {
  it('section.namesForLocations takes up to 200 shops and answers a map of names', () => {
    expect(
      validateMessageRequest('section.namesForLocations', {
        supermarketLocationIds: ['loc-1', 'loc-2'],
      }).valid
    ).toBe(true);
    expect(
      validateMessageRequest('section.namesForLocations', {
        supermarketLocationIds: Array.from({ length: 201 }, (_, i) => `l${i}`),
      }).valid
    ).toBe(false);
    expect(
      validateMessageResponse('section.namesForLocations', {
        locations: {
          'loc-1': [{ id: 'sec-1', name: { es: 'Frescos' } }],
          'loc-2': [],
        },
      }).valid
    ).toBe(true);
  });

  it('refuses a shop view with no sections or no logo, because both are always present', () => {
    const shop = {
      id: 'loc-1',
      supermarketId: 's-1',
      supermarketName: { en: 'Lidl', es: 'Lidl' },
      supermarketLogoUrl: null,
      label: null,
      address: null,
      city: null,
      postalCode: null,
      inProfile: false,
      sections: [],
    };
    const { sections: _sections, ...noSections } = shop;
    const { supermarketLogoUrl: _logo, ...noLogo } = shop;
    const answer = (shops: object[]) =>
      validateMessageResponse('supermarketLocation.shopsById', { shops }).valid;
    expect(answer([shop])).toBe(true);
    expect(answer([noSections])).toBe(false);
    expect(answer([noLogo])).toBe(false);
  });
});

/** Every `$ref` anywhere under a value, depth first. */
function refsIn(value: unknown, into: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const item of value) {
      refsIn(item, into);
    }
  } else if (value !== null && typeof value === 'object') {
    for (const [key, inner] of Object.entries(value)) {
      if (key === '$ref' && typeof inner === 'string') {
        into.push(inner);
      } else {
        refsIn(inner, into);
      }
    }
  }
  return into;
}

describe('the AsyncAPI document (plan 0209, section 3.3)', () => {
  const document = buildAsyncApiDocument() as {
    channels: Record<string, { subscribe?: { message: { payload: unknown } } }>;
    components: { schemas: Record<string, unknown> };
  };

  it('resolves every $ref it holds to one of its own schemas', () => {
    const refs = refsIn(document);
    expect(refs.length).toBeGreaterThan(0);
    const missing = [...new Set(refs)].filter(
      (ref) => !(ref in document.components.schemas)
    );
    expect(missing).toEqual([]);
  });

  it('names the payload of each basket event, and of no other event', () => {
    const payloadOf = (event: string) =>
      document.channels[event]?.subscribe?.message.payload;
    expect(payloadOf(RealtimeEvent.BasketLinesChanged)).toEqual({
      $ref: DOMAIN_EVENT_SCHEMA_IDS.basketLinesChangedEnvelope,
    });
    expect(payloadOf(RealtimeEvent.BasketUpdated)).toEqual({
      $ref: DOMAIN_EVENT_SCHEMA_IDS.basketUpdatedEnvelope,
    });
    // Each envelope's payload is the event's own schema.
    const envelopePayload = (id: string) =>
      (
        document.components.schemas[id] as {
          properties: { payload: unknown };
        }
      ).properties.payload;
    expect(
      envelopePayload(DOMAIN_EVENT_SCHEMA_IDS.basketLinesChangedEnvelope)
    ).toEqual({ $ref: BASKET_SCHEMA_IDS.linesChangedEvent });
    expect(
      envelopePayload(DOMAIN_EVENT_SCHEMA_IDS.basketUpdatedEnvelope)
    ).toEqual({ $ref: BASKET_SCHEMA_IDS.updatedEvent });
    // Every other domain event still has a payload of any shape.
    expect(payloadOf(RealtimeEvent.LineAdded)).toEqual({
      $ref: DOMAIN_EVENT_SCHEMA_IDS.domainEventEnvelope,
    });
  });

  it('checks the payload of a basket event against its schema', () => {
    const envelope = {
      event: RealtimeEvent.BasketUpdated,
      eventId: 'e-1',
      userIds: ['u-1'],
      basketIds: ['b-1'],
      payload: {
        basketId: 'b-1',
        kind: 'GENERATED',
        name: null,
        status: 'FINISHED',
      },
    };
    expect(validateEvent(RealtimeEvent.BasketUpdated, envelope).valid).toBe(
      true
    );
    // The header of a basket names its sources, which a guest may not see.
    expect(
      validateEvent(RealtimeEvent.BasketUpdated, {
        ...envelope,
        payload: { ...envelope.payload, sources: [] },
      }).valid
    ).toBe(false);
    expect(
      validateEvent(RealtimeEvent.BasketLinesChanged, {
        ...envelope,
        event: RealtimeEvent.BasketLinesChanged,
        payload: { lineIds: ['l-1'], marksMoved: true },
      }).valid
    ).toBe(true);
    expect(
      validateEvent(RealtimeEvent.BasketLinesChanged, {
        ...envelope,
        event: RealtimeEvent.BasketLinesChanged,
        payload: { lineIds: ['l-1'], listId: 'list-1' },
      }).valid
    ).toBe(false);
  });

  it('no longer declares the single basketId on the envelope', () => {
    expect(
      validateEvent(RealtimeEvent.LineAdded, {
        event: RealtimeEvent.LineAdded,
        eventId: 'e-1',
        basketId: 'b-1',
        payload: {},
      }).valid
    ).toBe(false);
  });
});

describe('a basket request carries no default target list (plan 0209, section 3.1)', () => {
  it('refuses defaultTargetListId on basket.create and basket.update', () => {
    expect(validateMessageRequest('basket.create', { userId: 'u' }).valid).toBe(
      true
    );
    expect(
      validateMessageRequest('basket.create', {
        userId: 'u',
        defaultTargetListId: null,
      }).valid
    ).toBe(false);
    expect(
      validateMessageRequest('basket.update', {
        userId: 'u',
        basketId: 'b',
      }).valid
    ).toBe(true);
    expect(
      validateMessageRequest('basket.update', {
        userId: 'u',
        basketId: 'b',
        defaultTargetListId: 'l',
      }).valid
    ).toBe(false);
  });
});

describe('a line edit may say what it saw (plan 0209, section 2.2)', () => {
  it('takes an optional whole number from 0', () => {
    const edit = { userId: 'u', lineId: 'l', quantity: 3 };
    expect(validateMessageRequest('line.update', edit).valid).toBe(true);
    expect(
      validateMessageRequest('line.update', { ...edit, from: 0 }).valid
    ).toBe(true);
    expect(
      validateMessageRequest('line.update', { ...edit, from: -1 }).valid
    ).toBe(false);
    expect(
      validateMessageRequest('line.update', { ...edit, from: 1.5 }).valid
    ).toBe(false);
  });
});

describe('a line counts in a unit (plan 0246)', () => {
  it('an add may name its unit, and absent is UNIT', () => {
    const add = { userId: 'u', listId: 'li', content: 'Cheese' };
    expect(validateMessageRequest('line.add', add).valid).toBe(true);
    expect(
      validateMessageRequest('line.add', {
        ...add,
        unit: 'GRAM',
        quantity: 300,
      }).valid
    ).toBe(true);
    // Kilos never reach the wire.
    expect(
      validateMessageRequest('line.add', { ...add, unit: 'KILOGRAM' }).valid
    ).toBe(false);
    // Every quantity stays a whole number: 0.3 kg is 300 g.
    expect(
      validateMessageRequest('line.add', {
        ...add,
        unit: 'GRAM',
        quantity: 0.3,
      }).valid
    ).toBe(false);
    expect(
      validateMessageRequest('line.addMany', {
        userId: 'u',
        listId: 'li',
        items: [{ content: 'Cheese', unit: 'GRAM', quantity: 300 }],
      }).valid
    ).toBe(true);
    expect(
      validateMessageRequest('line.update', {
        userId: 'u',
        lineId: 'l',
        unit: 'MILLILITER',
        quantity: 1000,
      }).valid
    ).toBe(true);
  });

  it('an edit may say what one piece is, or clear it (plan 0299)', () => {
    const update = (pieceEstimate: unknown) =>
      validateMessageRequest('line.update', {
        userId: 'u',
        lineId: 'l',
        pieceEstimate,
      }).valid;
    expect(update({ amount: 125, unit: 'GRAM' })).toBe(true);
    expect(update({ amount: 250, unit: 'MILLILITER' })).toBe(true);
    expect(update(null)).toBe(true);
    for (const bad of [
      { amount: 0, unit: 'GRAM' },
      { amount: 1.5, unit: 'GRAM' },
      { amount: 100000, unit: 'GRAM' },
      { amount: 1, unit: 'UNIT' },
      { amount: 125 },
      125,
    ]) {
      expect(update(bad)).toBe(false);
    }
  });

  it('an edit may choose when a line is suggested again, key by key (plan 0301)', () => {
    const update = (reminder: unknown) =>
      validateMessageRequest('line.update', {
        userId: 'u',
        lineId: 'l',
        reminder,
      }).valid;
    for (const good of [
      { enabled: false },
      { days: 1 },
      { days: 365, amount: null },
      { days: null, amount: 99999 },
      { enabled: true, days: 14, amount: 2 },
    ]) {
      expect(update(good)).toBe(true);
    }
    for (const bad of [
      null,
      14,
      { enabled: null },
      { days: 0 },
      { days: 366 },
      { days: 1.5 },
      { amount: 0 },
      { amount: 100000 },
      { every: 3 },
    ]) {
      expect(update(bad)).toBe(false);
    }
  });

  it('the gateway may send core the sizes of the products of an add (plan 0299)', () => {
    const sizing = {
      'i-1': { defaultUnit: 'KILOGRAM', unitSize: null, approxWeight: null },
    };
    const add = { userId: 'u', listId: 'li', content: 'Onions', sizing };
    expect(validateMessageRequest('line.add', add).valid).toBe(true);
    expect(
      validateMessageRequest('line.addMany', {
        userId: 'u',
        listId: 'li',
        items: [{ content: 'Onions', sizing }],
      }).valid
    ).toBe(true);
    expect(
      validateMessageRequest('line.add', {
        ...add,
        sizing: { 'i-1': { defaultUnit: 'KILOGRAM' } },
      }).valid
    ).toBe(false);
  });

  it('a delta and a settle name their unit, always (M8)', () => {
    const delta = { userId: 'u', lineId: 'l', delta: 250 };
    expect(
      validateMessageRequest('line.addQuantity', { ...delta, unit: 'GRAM' })
        .valid
    ).toBe(true);
    expect(validateMessageRequest('line.addQuantity', delta).valid).toBe(false);
    const settle = { userId: 'u', lineId: 'l', outcome: 'BOUGHT', quantity: 1 };
    expect(
      validateMessageRequest('line.settle', { ...settle, unit: 'UNIT' }).valid
    ).toBe(true);
    expect(validateMessageRequest('line.settle', settle).valid).toBe(false);
  });

  describe('a raise takes the extra into the ask (plan 0276, spec 17)', () => {
    const delta = { userId: 'u', lineId: 'l', delta: 2, unit: 'UNIT' };
    const line = {
      id: 'l',
      listId: 'li',
      content: 'Milk',
      quantity: 1,
      unit: 'UNIT',
      itemIds: [],
      pieceEstimate: null,
      reminder: { enabled: true, days: null, amount: null },
      itemSetHash: null,
      productGroupId: null,
      groupItemIds: [],
      favoriteItemId: null,
      preferredSupermarketId: null,
      categoryId: null,
      named: true,
      position: 1,
      approvalStatus: 'APPROVED',
      createdByUserId: 'u',
      approvedByUserId: 'u',
      version: 2,
      boughtCount: 4,
      lastSettlementOutcome: 'BOUGHT',
      claimed: false,
      claimedByUserId: null,
      commentCount: null,
      joinedAt: '2026-01-01T00:00:00.000Z',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const extra = {
      above: 3,
      countable: 2,
      buyers: [{ userId: 'u' }, { userId: null }],
    };
    const row = {
      entries: [],
      progress: { done: 0, unavailable: 0, total: 0, pending: 0 },
    };

    const requests: [string, Record<string, unknown>][] = [
      ['line.addQuantity', delta],
      ['line.update', { userId: 'u', lineId: 'l', quantity: 3 }],
      ['line.add', { userId: 'u', listId: 'li', content: 'Milk' }],
      [
        'basket.line.add',
        {
          basketId: 'b',
          participantId: 'p',
          userId: 'u',
          targetListId: 'li',
          content: 'Milk',
        },
      ],
      [
        'basket.row.demand',
        {
          basketId: 'b',
          participantId: 'p',
          rowKey: 'l',
          lineId: 'l',
          quantity: 2,
          unit: 'UNIT',
          from: 0,
        },
      ],
    ];

    it.each(requests)(
      '%s takes reportExtra as a boolean and nothing else',
      (pattern, request) => {
        for (const reportExtra of [true, false]) {
          expect(
            validateMessageRequest(pattern, { ...request, reportExtra }).valid
          ).toBe(true);
        }
        expect(
          validateMessageRequest(pattern, { ...request, reportExtra: 'true' })
            .valid
        ).toBe(false);
      }
    );

    it('refuses countExtra on a delta, which no longer exists', () => {
      expect(
        validateMessageRequest('line.addQuantity', {
          ...delta,
          countExtra: true,
        }).valid
      ).toBe(false);
    });

    it('answers a delta, an edit and an add with and without extra', () => {
      for (const pattern of ['line.addQuantity', 'line.update']) {
        expect(validateMessageResponse(pattern, line).valid).toBe(true);
        expect(validateMessageResponse(pattern, { ...line, extra }).valid).toBe(
          true
        );
        expect(
          validateMessageResponse(pattern, {
            ...line,
            extra: { above: 0, countable: 0, buyers: [] },
          }).valid
        ).toBe(true);
      }
      const added = {
        line,
        merged: true,
        outcome: 'RAISED',
        alreadyOnList: [],
      };
      expect(validateMessageResponse('line.add', added).valid).toBe(true);
      expect(
        validateMessageResponse('line.add', { ...added, extra }).valid
      ).toBe(true);
    });

    it('answers a row write with and without extra, and the count with counted', () => {
      for (const pattern of ['basket.row.demand', 'basket.line.add']) {
        expect(validateMessageResponse(pattern, row).valid).toBe(true);
        expect(validateMessageResponse(pattern, { ...row, extra }).valid).toBe(
          true
        );
      }
      expect(
        validateMessageResponse('basket.row.countExtra', {
          ...row,
          counted: 2,
        }).valid
      ).toBe(true);
    });

    it('refuses an extra that names a participant, misses a field or keeps the old counted', () => {
      for (const bad of [
        {
          above: 1,
          countable: 1,
          buyers: [{ userId: 'u', participantId: 'p' }],
        },
        { above: 1, buyers: [] },
        { above: 1, counted: 1, buyers: [] },
      ]) {
        expect(
          validateMessageResponse('line.addQuantity', { ...line, extra: bad })
            .valid
        ).toBe(false);
      }
    });

    it('takes a count of the line and answers it with counted', () => {
      const count = {
        userId: 'u',
        lineId: 'l',
        unit: 'UNIT',
        amount: 2,
        expect: 4,
      };
      expect(validateMessageRequest('line.countExtra', count).valid).toBe(true);
      for (const missing of ['unit', 'amount', 'expect']) {
        const partial: Record<string, unknown> = { ...count };
        delete partial[missing];
        expect(validateMessageRequest('line.countExtra', partial).valid).toBe(
          false
        );
      }
      expect(
        validateMessageRequest('line.countExtra', { ...count, amount: 0 }).valid
      ).toBe(false);
      expect(
        validateMessageRequest('line.countExtra', { ...count, amount: '2' })
          .valid
      ).toBe(false);
      expect(
        validateMessageResponse('line.countExtra', { ...line, counted: 2 })
          .valid
      ).toBe(true);
      expect(validateMessageResponse('line.countExtra', line).valid).toBe(
        false
      );
      expect(
        validateMessageRequest('basket.row.countExtra', {
          basketId: 'b',
          participantId: 'p',
          rowKey: 'l',
          lineId: 'l',
          unit: 'UNIT',
          amount: 2,
          expect: 2,
        }).valid
      ).toBe(true);
    });
  });

  it('a purchase entry states what it bought per unit and whether its spend is an estimate', () => {
    const entry = {
      id: 'e',
      kind: 'SESSION',
      name: null,
      open: false,
      startedAt: '2026-11-05T10:00:00.000Z',
      endedAt: '2026-11-05T10:30:00.000Z',
      settledLineCount: 2,
      anyBoughtLineCount: 2,
      lineCount: 2,
      boughtLineCount: 2,
      bought: { UNIT: 3, GRAM: 750 },
      estimated: true,
      spent: { cents: 1123, currency: 'EUR' },
      unpricedCount: 0,
    };
    const valid = (value: unknown) =>
      validateSchema(PURCHASE_SCHEMA_IDS.entryView, value).valid;
    expect(valid(entry)).toBe(true);
    expect(valid({ ...entry, bought: {}, estimated: false })).toBe(true);
    // A unit that bought nothing is omitted, not zero, and no other key rides.
    expect(valid({ ...entry, bought: { UNIT: 0 } })).toBe(false);
    expect(valid({ ...entry, bought: { KILOGRAM: 1 } })).toBe(false);
    expect(valid({ ...entry, bought: undefined })).toBe(false);
    expect(valid({ ...entry, estimated: undefined })).toBe(false);
  });

  it('a purchase row says what its quantity counts', () => {
    const row = {
      id: 's',
      itemId: 'i-1',
      itemSnapshot: null,
      outcome: 'BOUGHT',
      quantity: 750,
      unit: 'GRAM',
      estimated: true,
      pricePaid: { cents: 995, currency: 'EUR' },
      // The price of a kilo, so one price buys 1000 g (plan 0259).
      paidFor: 1000,
      priceScopeId: null,
      supermarketLocationId: null,
      settledAt: '2026-11-05T10:00:00.000Z',
      lineId: null,
      listId: null,
      listName: null,
      zoneId: null,
      content: null,
    };
    const valid = (value: unknown) =>
      validateSchema(PURCHASE_SCHEMA_IDS.rowView, value).valid;
    expect(valid(row)).toBe(true);
    expect(valid({ ...row, unit: undefined })).toBe(false);
    expect(valid({ ...row, estimated: undefined })).toBe(false);
    // What one price buys is required and positive (plan 0259).
    expect(valid({ ...row, paidFor: undefined })).toBe(false);
    expect(valid({ ...row, paidFor: 0 })).toBe(false);
  });
});

describe('a line holds up to 99 999 of its unit (plan 0262, 2026-11-17)', () => {
  it('a delta reaches the ceiling in both directions and stops there', () => {
    const delta = { userId: 'u', lineId: 'l', unit: 'GRAM' };
    const valid = (value: number) =>
      validateMessageRequest('line.addQuantity', { ...delta, delta: value })
        .valid;
    expect(valid(99999)).toBe(true);
    expect(valid(-99999)).toBe(true);
    expect(valid(100000)).toBe(false);
    expect(valid(-100000)).toBe(false);
  });

  it('an edit sets a line to the ceiling and not past it', () => {
    const edit = { userId: 'u', lineId: 'l', unit: 'GRAM' };
    const valid = (quantity: number) =>
      validateMessageRequest('line.update', { ...edit, quantity }).valid;
    expect(valid(99999)).toBe(true);
    expect(valid(100000)).toBe(false);
  });

  it('a basket demand names the whole ask, which can pass the ceiling (plan 0274)', () => {
    const demand = {
      basketId: 'b',
      participantId: 'p',
      rowKey: 'r',
      lineId: 'l',
      unit: 'GRAM',
      from: 0,
    };
    const valid = (quantity: number) =>
      validateSchema(BASKET_SCHEMA_IDS.demandRequest, { ...demand, quantity })
        .valid;
    // The ask is the line plus what this basket's buys met of it, so a line at
    // the ceiling with units bought toward it asks more than the ceiling. Core
    // holds the line after the write to the ceiling; the schema does not guess.
    expect(valid(99999)).toBe(true);
    expect(valid(100000)).toBe(true);
    expect(valid(-1)).toBe(false);
    expect(valid(1.5)).toBe(false);
  });

  it('a line stored above the ceiling is named as it is, so it can be stepped down', () => {
    // Only 100 000 can be stored in production, the ceiling before the
    // ruling. What the client saw is no write, so it has no ceiling.
    expect(
      validateMessageRequest('line.update', {
        userId: 'u',
        lineId: 'l',
        quantity: 99999,
        from: 100000,
      }).valid
    ).toBe(true);
    expect(
      validateMessageRequest('line.addQuantity', {
        userId: 'u',
        lineId: 'l',
        unit: 'UNIT',
        delta: -1,
        expect: 100000,
      }).valid
    ).toBe(true);
    expect(
      validateSchema(BASKET_SCHEMA_IDS.demandRequest, {
        basketId: 'b',
        participantId: 'p',
        rowKey: 'r',
        lineId: 'l',
        unit: 'UNIT',
        quantity: 99999,
        from: 100000,
      }).valid
    ).toBe(true);
  });
});

describe('a decision may expect what the row says (plan 0277)', () => {
  const observed = {
    name: 'Leche semidesnatada',
    brand: 'Marca',
    ean: null,
    sizeFormat: '1 L',
    unitSize: 1,
    sizeUnit: 'LITER',
    packCount: null,
    soldByWeight: false,
    approxWeight: null,
    packaging: 'Brik',
  };
  const valid = (expectation: unknown) =>
    validateSchema(HARVEST_SCHEMA_IDS.sourceEntryExpectation, expectation)
      .valid;

  it('takes the status with observed, with lastSeenAt, or with both', () => {
    expect(valid({ status: 'UNRESOLVED', observed })).toBe(true);
    expect(
      valid({ status: 'UNRESOLVED', lastSeenAt: '2026-01-01T00:00:00.000Z' })
    ).toBe(true);
    expect(
      valid({
        status: 'CANDIDATE',
        lastSeenAt: '2026-01-01T00:00:00.000Z',
        observed,
      })
    ).toBe(true);
  });

  it('refuses an observed with a field left out, since a partial one guards less', () => {
    for (const field of Object.keys(observed)) {
      const partial: Record<string, unknown> = { ...observed };
      delete partial[field];
      expect(valid({ status: 'UNRESOLVED', observed: partial })).toBe(false);
    }
  });

  it('refuses an expectation with no status', () => {
    expect(valid({ observed })).toBe(false);
  });

  it('takes a null packaging and refuses one that is not a string (decision 154a)', () => {
    expect(
      valid({
        status: 'UNRESOLVED',
        observed: { ...observed, packaging: null },
      })
    ).toBe(true);
    expect(
      valid({ status: 'UNRESOLVED', observed: { ...observed, packaging: 5 } })
    ).toBe(false);
  });

  it('reaches the decisions request inside an operation', () => {
    expect(
      validateMessageRequest('sourceEntry.applyDecisions', {
        userId: 'u',
        operations: [
          {
            op: 'accept',
            entryId: 'e',
            itemId: 'i',
            expect: { status: 'UNRESOLVED', observed },
          },
        ],
      }).valid
    ).toBe(true);
  });
});

describe('a create from a queued row may state its piece count (plan 0285)', () => {
  const perRow = (pieceCount?: unknown) =>
    validateMessageRequest('sourceEntry.createItem', {
      userId: 'owner',
      entryId: 'e',
      ...(pieceCount === undefined ? {} : { pieceCount }),
    }).valid;
  const bulk = (pieceCount?: unknown) =>
    validateMessageRequest('sourceEntry.applyDecisions', {
      userId: 'owner',
      operations: [
        {
          op: 'createItem',
          entryId: 'e',
          ref: 'r',
          item: pieceCount === undefined ? {} : { pieceCount },
          expect: {
            status: 'UNRESOLVED',
            lastSeenAt: '2026-01-01T00:00:00.000Z',
          },
        },
      ],
    }).valid;

  it.each([
    ['the per row route', perRow],
    ['the bulk createItem operation', bulk],
  ])('%s takes it absent, null and in bounds', (_, valid) => {
    expect(valid()).toBe(true);
    expect(valid(null)).toBe(true);
    expect(valid(2)).toBe(true);
    expect(valid(50)).toBe(true);
    expect(valid(10000)).toBe(true);
  });

  it.each([
    ['the per row route', perRow],
    ['the bulk createItem operation', bulk],
  ])('%s refuses 1, 10001 and 2.5', (_, valid) => {
    expect(valid(1)).toBe(false);
    expect(valid(10001)).toBe(false);
    expect(valid(2.5)).toBe(false);
  });
});

describe('how many lines draw a category (plan 0297, D8)', () => {
  it('asks about one category and answers a count', () => {
    const ask = (body: object) =>
      validateMessageRequest('adminCategory.usage', body).valid;
    expect(ask({ userId: 'admin', adminToken: 't', categoryId: 'c' })).toBe(
      true
    );
    expect(ask({ userId: 'admin', adminToken: 't' })).toBe(false);

    const answer = (body: object) =>
      validateMessageResponse('adminCategory.usage', body).valid;
    expect(answer({ categoryId: 'c', listLineCount: 0 })).toBe(true);
    expect(answer({ categoryId: 'c', listLineCount: -1 })).toBe(false);
    // A count and nothing about a line.
    expect(answer({ categoryId: 'c', listLineCount: 1, lines: [] })).toBe(
      false
    );
  });
});

describe('a line is suggested by time alone (plan 0301)', () => {
  it('a suggestion says whether its time was chosen, and keeps the old fields', () => {
    const row = {
      lineId: 'l',
      reason: 'PERIOD',
      periodDays: 14,
      chosen: true,
      daysSinceBought: 12,
      tripsWith: null,
      tripsSeen: null,
      quantity: 2,
    };
    const answer = (item: unknown) =>
      validateMessageResponse('list.suggestions', { items: [item] }).valid;
    expect(answer(row)).toBe(true);
    expect(answer({ ...row, chosen: undefined })).toBe(false);
  });

  it('one line answers what was calculated, null where nothing was', () => {
    const answer = (view: unknown) =>
      validateMessageResponse('list.lineReminder', view).valid;
    expect(
      answer({
        lineId: 'l',
        calculatedDays: 7,
        calculatedAmount: 2,
        purchases: 3,
        daysSinceBought: 0,
        stopped: false,
      })
    ).toBe(true);
    expect(
      answer({
        lineId: 'l',
        calculatedDays: null,
        calculatedAmount: null,
        purchases: 0,
        daysSinceBought: null,
        stopped: false,
      })
    ).toBe(true);
    expect(answer({ lineId: 'l' })).toBe(false);
  });
});
