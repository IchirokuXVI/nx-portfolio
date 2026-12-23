// Cross service contracts for the Luna Shopper backend: enums, NATS message
// subjects and payloads, and event names shared by the gateway and the polyglot
// services. Add to these as each domain slice lands (plans 0005+).

// Shared
export * from './lib/pagination';

// The one brand key function, shared by catalog, the harvester and the gateway
// (plan 0115, section 2). Browser reachable: it names no `process`.
export * from './lib/brands/brand-key';
// The printed words that are never a brand (plan 0178). Browser reachable too.
export * from './lib/brands/never-a-brand';

// The unit a source's size is in, and the one conversion every adapter reads a
// printed size through (plan 0177). Browser reachable, as the brand key is.
export * from './lib/units/source-size';
// What a verbatim unit price label means (plan 0157), read by catalog and by
// the harvester (plan 0189). Browser reachable too.
export * from './lib/units/unit-basis';
// The catalog's own comparison figure and its basis (plan 0245), derived from
// the till price and the item's size. Browser reachable too.
export * from './lib/units/comparable-price';
// What a line's quantity counts, the amount of a line and the price of one
// (plan 0246). Browser reachable too: velista mirrors both functions.
export * from './lib/units/line-amount';
export * from './lib/units/line-convert';
export * from './lib/units/line-paid';
export * from './lib/units/line-unit';
// The step a curator gives a product sold by the kilo (plan 0261). Browser
// reachable too: velista steps a line by it.
export * from './lib/units/quantity-step';

// The one barcode reader, shared by catalog, the harvester and the gateway
// (plan 0184). Browser reachable, as the brand key is.
export * from './lib/barcodes/gtin';

// Enums
export * from './lib/enums/account-role.enums';
export * from './lib/enums/assistant.enums';
export * from './lib/enums/auth.enums';
export * from './lib/enums/basket.enums';
export * from './lib/enums/catalog.enums';
export * from './lib/enums/harvest.enums';
export * from './lib/enums/list.enums';
export * from './lib/enums/merge.enums';
export * from './lib/enums/profile.enums';
export * from './lib/enums/realtime.enums';
export * from './lib/enums/zone.enums';

// The legal documents and what a deployment states about itself (plan 0231).
// Browser reachable: velista reads the version functions too.
export * from './lib/legal/legal-documents';
export * from './lib/legal/legal-settings';

// Messages
export * from './lib/messages/admin-auth.messages';
export * from './lib/messages/admin-core.messages';
export * from './lib/messages/admin-dashboard.messages';
export * from './lib/messages/admin-users.messages';
export * from './lib/messages/app-state.messages';
export * from './lib/messages/assistant-allowance.messages';
export * from './lib/messages/assistant.messages';
export * from './lib/messages/auth.messages';
export * from './lib/messages/basket-changes.messages';
export * from './lib/messages/basket-sharing.messages';
export * from './lib/messages/basket.messages';
export * from './lib/messages/catalog.messages';
export * from './lib/messages/harvest.messages';
export * from './lib/messages/impersonation.messages';
export * from './lib/messages/list.messages';
export * from './lib/messages/merge.messages';
export * from './lib/messages/profile.messages';
export * from './lib/messages/purchase.messages';
export * from './lib/messages/realtime.messages';
export * from './lib/messages/reconciliation.messages';
export * from './lib/messages/shop-walk.messages';
export * from './lib/messages/stats.messages';
export * from './lib/messages/zone-invite-link.messages';
export * from './lib/messages/zone.messages';

// Events
export * from './lib/events/catalog.events';
export * from './lib/events/identity.events';
export * from './lib/events/postal-code.events';
export * from './lib/events/realtime.events';

// JSON Schemas + validator (plan 0010): the language neutral, cross-service
// contract. Every NATS message and event payload has a schema here, validated in
// tests, so a future .NET/Spring service can hold the same contract.
export * from './schemas';

// The harvester's alerts to the owner (plan 0218): the kind and status of an
// alert row, and the one test subject.
export * from './lib/enums/harvest-alert.enums';
export * from './lib/messages/harvest-alert.messages';
// A probe per chain checks the storefront shape (plan 0219): the status, the
// views, the subjects, and the step helpers every adapter library's `probe`
// shares. Framework free and browser reachable.
export * from './lib/enums/source-probe.enums';
export * from './lib/messages/source-probe.messages';
export * from './lib/probes/source-probe-steps';
// A shopper refreshes the price of one product (plan 0216): the status and
// the refusal of a refresh, its views and its three subjects.
export * from './lib/enums/price-refresh.enums';
export * from './lib/messages/price-refresh.messages';
