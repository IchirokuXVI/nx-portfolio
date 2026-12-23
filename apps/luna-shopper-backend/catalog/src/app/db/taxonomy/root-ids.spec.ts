import { referenceCategoryRows } from './categories';

/**
 * The root categories that `list_lines."categoryId"` in core can hold, by id
 * (backend plan 0297, D6; plan 0298). Core stores the id with no foreign key,
 * so a root that leaves the tree leaves lines behind that name nothing.
 *
 * Written out and never derived: a root that goes, or that takes another slug
 * and so another id, has to fail here.
 */
const ROOT_IDS = [
  '143b7670-7498-522a-a45e-24f868bd95c3', // fruits
  'e5161363-bc79-522f-9bfd-a33b62a1d754', // vegetables
  '8e62d255-5fc6-5358-a995-976fdced09a1', // meats
  '090f4da3-ad1d-5f87-b2da-bb1ac0062a85', // fish-and-seafood
  'c4e0fef7-bb0e-5e62-929d-9157082d5b5a', // charcuterie
  'e92e3d54-813f-5419-ab85-895bc217aa97', // cheeses
  '1e2d7d3d-3f84-5948-a425-1b6e6f9095c6', // eggs-milk-and-butter
  'a4665011-cd7c-5c7a-937b-a567653fb568', // bakery
  'dfb77ab3-ea25-5b1a-81a3-83cc41073d35', // yoghurts-and-desserts
  'bb9b2c00-a633-565a-bde6-b6f541aac804', // frozen-foods-and-ice-cream
  '5152b830-6ecc-5936-bd44-ea0f69a22458', // rice-pasta-and-pulses
  '271876fb-f43c-59f4-9ef2-d058734eee7b', // oils-sauces-and-spices
  'c2843001-bd1f-5066-bc7d-38a190bc9b79', // canned-food-broths-and-creams
  '64b3abcc-eaa0-57b1-a801-e1b948a7f30f', // coffee-cocoa-and-infusions
  'a160b56e-31d8-53f6-a150-884c6ce2428c', // pastries-cakes-and-sugar
  '84d0ae6a-760b-53cd-a0b5-393694b4e715', // biscuits-cereals-and-jams
  '5e817e44-729f-58e9-9447-ca50d62c33ee', // chocolates-and-sweets
  '10590a25-d04c-59ee-b4d8-f90d812c5b4c', // prepared-meals-and-pizzas
  'fd2027d1-26ee-5559-9257-b257a6f1704b', // snacks-and-nuts
  '1da0ace6-e812-548d-94de-647ba510155c', // water-and-soft-drinks
  '4ac096a2-9a80-5187-ac8c-fba435c89c17', // juices-and-smoothies
  '2f70c214-fd2b-54b7-9087-4eae83b9109a', // beers-wines-and-spirits
  '6f36b5fe-ca6b-551c-bf4a-edc091bd2f53', // cleaning-and-home
  '9c220970-3337-5c31-b222-0c5afa93a71e', // hygiene-and-body-care
  'fd11fa10-1647-5be9-b727-25e39c044a9c', // hair-and-perfumery
  '53f27bc4-c5d6-5588-84ac-30c5ccb3ec2f', // health-and-pharmacy
  '756454a0-5100-5b16-87a7-14f8eefc16d9', // children
  '82c4f0aa-2ff9-5a7f-8de6-b0716cd35bc6', // pets
  '2ab68bf5-a4b2-5045-8b98-54ee1f642426', // makeup
  '48eb5d9d-36a1-5dec-afe6-813968269fd0', // home-and-garden
  'ace64951-b050-5fa4-b43a-2066881bcf68', // leisure-and-stationery
  '07dc8f63-0c2a-5637-abcd-36d85eaeb3ec', // clothing-and-accessories
  '024bf597-b8f7-5a3a-8f11-34cd180df94f', // other
];

const RULE =
  'Plan 0297, D6: a plan that takes a root category away rewrites list_lines."categoryId" in core in the same release, from its static table of old id to new id. A root with a successor is remapped by a core migration. A root with none has its lines set to no category by a release task. Do that first, then change ROOT_IDS.';

describe('the root ids a line can store (plan 0297, D6)', () => {
  const roots = referenceCategoryRows().filter((row) => row.parentId === null);
  const now = new Set(roots.map((root) => root.id));

  /** What to do about the difference, or null when there is none. */
  const complaint = (ids: readonly string[], rule: string): string | null =>
    ids.length === 0 ? null : `${ids.join(', ')}. ${rule}`;

  it('keeps every root it had', () => {
    const gone = ROOT_IDS.filter((id) => !now.has(id));

    expect(complaint(gone, RULE)).toBeNull();
  });

  it('lists every root it has, so a later removal is noticed', () => {
    const added = roots
      .filter((root) => !ROOT_IDS.includes(root.id))
      .map((root) => `'${root.id}', // ${root.slug}`);

    expect(
      complaint(added, 'A new root category: add it to ROOT_IDS.')
    ).toBeNull();
  });
});
