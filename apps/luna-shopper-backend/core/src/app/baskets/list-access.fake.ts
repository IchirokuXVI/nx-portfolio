import { ListPermission } from '@portfolio/luna-shopper/contracts';

/** What a zone owner holds on every list of the zone: the derived staff grant. */
const ALL_FOUR: readonly ListPermission[] = [
  ListPermission.READ,
  ListPermission.WRITE,
  ListPermission.DECIDE,
  ListPermission.MANAGE,
];

/**
 * `ListAccessService.permissionsAmong` for a spec whose fixtures make the
 * basket owners the zone owners and grant nobody else anything.
 *
 * Keyed on the account asked about, because the read asks it twice: once for
 * the basket's owner (`demandEditable`, plan 0131) and once for the reader,
 * whose answer decides whose comments are counted (plan 0281). An owner holds
 * all four on every list asked about. Anybody else holds nothing, so the map
 * names no list for them, which is what the real query answers an account with
 * no approved membership.
 *
 * `owners` is read on every call, so a spec that makes a new owner per test
 * adds it to the set it passed.
 */
export function fakeOwnerListAccess(owners: ReadonlySet<string>) {
  return {
    permissionsAmong: async (
      userId: string,
      listIds: readonly string[]
    ): Promise<Map<string, Set<ListPermission>>> =>
      owners.has(userId)
        ? new Map(listIds.map((listId) => [listId, new Set(ALL_FOUR)]))
        : new Map(),
  };
}
