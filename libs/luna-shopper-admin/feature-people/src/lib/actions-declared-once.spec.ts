import { TestBed } from '@angular/core/testing';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SHOPPER_RESOURCES } from './shoppers-routes';
import { zoneInviteLinkActions } from './zone-invite-link-actions';

/**
 * One place declares an action (admin plan 0045, constraints).
 *
 * The page of a person and the page of a zone each wrote their actions a
 * second time: a button, a confirmation with its own keys, and a call to the
 * directory service, beside the named action the descriptor already declared.
 * Kick and ban had two sets of translation keys, and the two had begun to say
 * different things.
 *
 * This reads the library's own sources, because "declared once" is a claim
 * about where code is and not about what it does. Three things are checked:
 *
 * - every write the directory service offers is called from exactly one file;
 * - that file is the descriptor of the resource the write is about, or the
 *   file that builds the role actions of that descriptor (admin plan 0057),
 *   or the file that builds the actions of a zone's invite links (admin plan
 *   0076);
 * - no page names the label or the confirmation of a named action.
 */

const LIB = __dirname;

/** The code, without the prose about it. Prose may name anything. */
function code(file: string): string {
  return readFileSync(join(LIB, file), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');
}

/** Every source of the library that is not a spec or a spec's helper. */
const SOURCES = readdirSync(LIB).filter(
  (file) =>
    file.endsWith('.ts') &&
    !file.endsWith('.spec.ts') &&
    !file.endsWith('.testing.ts')
);

/** Each write of the directory service, and the one file that may call it. */
const WRITES: Readonly<Record<string, string>> = {
  deleteUser: 'users.ts',
  resendVerification: 'users.ts',
  sendPasswordReset: 'users.ts',
  createRecoveryLinks: 'users.ts',
  startImpersonation: 'users.ts',
  deleteZone: 'zones.ts',
  setZoneDeletionMark: 'zones.ts',
  // A link is a row of no descriptor, so its one action is built in a file
  // of its own, which the zone's panel of links draws (admin plan 0076).
  revokeZoneInviteLink: 'zone-invite-link-actions.ts',
  approveMember: 'memberships.ts',
  rejectMember: 'memberships.ts',
  transferOwnership: 'memberships.ts',
  kickMember: 'memberships.ts',
  banMember: 'memberships.ts',
  setLineApproval: 'list-lines.ts',
  // Two named actions for each role, built in one function that `USERS`
  // spreads into its own list (admin plan 0057).
  setUserRoles: 'user-roles.ts',
};

/**
 * Each read of the directory service a page makes, and the one file that may
 * make it. A read changes nothing, so it is not an action, but the check below
 * holds every call against these two lists.
 */
const READS: Readonly<Record<string, string>> = {
  zoneInviteLinks: 'zone-invite-links-panel.ts',
};

function namedActionsOf(resource: (typeof SHOPPER_RESOURCES)[number]) {
  return TestBed.runInInjectionContext(() => resource.actions?.named?.() ?? []);
}

/** Every named action of the shoppers screens, the actions of a link too. */
function everyNamedAction() {
  return [
    ...SHOPPER_RESOURCES.flatMap((resource) => namedActionsOf(resource)),
    ...TestBed.runInInjectionContext(() => zoneInviteLinkActions()),
  ];
}

describe('where an action of the shoppers screens is declared', () => {
  it('reads the sources this spec is about', () => {
    expect(SOURCES).toEqual(
      expect.arrayContaining([
        'users.ts',
        'zones.ts',
        'memberships.ts',
        'list-lines.ts',
        'user-roles.ts',
        'person-tabs.ts',
        'zone-members-tab.ts',
        'list-lines-panel.ts',
        'zone-invite-link-actions.ts',
        'zone-invite-links-panel.ts',
      ])
    );
  });

  it.each(Object.entries({ ...WRITES, ...READS }))(
    'calls %s from %s and from nowhere else',
    (method, owner) => {
      const callers = SOURCES.filter((file) =>
        new RegExp(`\\.${method}\\(`).test(code(file))
      );

      expect(callers).toEqual([owner]);
    }
  );

  it('names every write the directory service has', () => {
    // A write added to the service and called from a page would pass the
    // check above by not being in it. So the list is held against the calls
    // the sources make on anything called a directory.
    const called = new Set<string>();
    for (const file of SOURCES) {
      for (const match of code(file).matchAll(/[dD]irectory\.(\w+)\(/g)) {
        called.add(match[1]);
      }
    }

    expect([...called].sort()).toEqual(
      [...Object.keys(WRITES), ...Object.keys(READS)].sort()
    );
  });

  it('gives every named action a name of its own', () => {
    const names = everyNamedAction().map((action) => action.name);

    expect(new Set(names).size).toBe(names.length);
    expect(names).toEqual(
      expect.arrayContaining([
        'resend-verification',
        'open-as-user',
        'give-role-admin',
        'take-role-admin',
        'give-role-premium',
        'take-role-premium',
        'delete-account',
        'mark-for-deletion',
        'restore-zone',
        'delete-zone',
        'approve-member',
        'reject-member',
        'transfer-ownership',
        'kick-member',
        'ban-member',
        'approve-line',
        'reject-line',
        'revoke-invite-link',
      ])
    );
  });

  it('writes the label and the confirmation of an action in its descriptor alone', () => {
    const keys = everyNamedAction().flatMap((action) => [
      action.label,
      ...(action.confirm === undefined
        ? []
        : [
            action.confirm.heading,
            action.confirm.body,
            action.confirm.confirm,
          ]),
    ]);
    const descriptors = new Set(Object.values(WRITES));
    const pages = SOURCES.filter((file) => !descriptors.has(file));

    const copies = pages.flatMap((file) => {
      const text = code(file);
      return [...new Set(keys)]
        .filter((key) => text.includes(`'${key}'`))
        .map((key) => `${file}: ${key}`);
    });

    expect(copies).toEqual([]);
  });

  /** The second set of kick and ban keys is gone from the catalogue too. */
  it('keeps one set of words for removing and banning a member', () => {
    const catalogue = JSON.parse(
      readFileSync(
        join(LIB, '..', '..', '..', 'ui', 'assets', 'i18n', 'en.json'),
        'utf8'
      )
    ) as { people: { zones: { confirm: Record<string, unknown> } } };

    expect(Object.keys(catalogue.people.zones.confirm).sort()).toEqual([
      'deleteZone',
      'markForDeletion',
      'revokeInviteLink',
    ]);
  });
});
