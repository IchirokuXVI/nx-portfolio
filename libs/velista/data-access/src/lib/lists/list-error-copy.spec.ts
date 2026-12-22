import { GatewayError, NetworkError } from '../errors';
import {
  correlationIdOf,
  listErrorEffect,
  listErrorKey,
  type ListOperation,
} from './list-error-copy';

/**
 * Plan 0012, section 5.7: every row of the table renders its own copy.
 *
 * The gateway gives every code one message, so the server's `message` reads identically
 * for every 403 in the product. The client keys its own copy on **code plus operation**,
 * and this is the assertion that the pairing is actually made rather than a `switch`
 * that falls through to the generic sentence for everything.
 */
function gateway(
  code: GatewayError['code'],
  status = 400,
  correlationId = 'ref-1'
): GatewayError {
  return new GatewayError({ code, status, correlationId });
}

describe('listErrorKey', () => {
  describe('reading the list', () => {
    it('says the list is not available when it is gone', () => {
      expect(listErrorKey(gateway('not_found', 404), 'lines.read').key).toBe(
        'list.error.notAvailable'
      );
    });

    it('says exactly the same thing when access was withdrawn', () => {
      // Deliberately identical copy. The two are indistinguishable to the person
      // reading them, and a distinction drawn here would be for the developer.
      expect(listErrorKey(gateway('forbidden', 403), 'lines.read').key).toBe(
        'list.error.notAvailable'
      );
    });
  });

  it('never says a read was not saved (plan 0228)', () => {
    for (const operation of ['lines.read', 'comments.read'] as const) {
      expect(listErrorKey(gateway('conflict', 409), operation).key).toBe(
        'zone.error.refused'
      );
    }
  });

  describe('writing a line', () => {
    it('tells a reader what they can and cannot do', () => {
      expect(listErrorKey(gateway('forbidden', 403), 'lines.write').key).toBe(
        'list.error.readOnly'
      );
    });

    it('tells a demoted staff member their role changed', () => {
      expect(listErrorKey(gateway('forbidden', 403), 'lines.decide').key).toBe(
        'list.error.roleChanged'
      );
    });

    it.each(['lines.write', 'lines.decide'] as const)(
      'never says the list is gone for a %s, whose line may be what is gone (plan 0228)',
      (operation) => {
        expect(listErrorKey(gateway('not_found', 404), operation).key).toBe(
          'list.error.refused'
        );
        expect(
          listErrorKey(
            new GatewayError({
              code: 'not_found',
              status: 404,
              correlationId: 'ref-1',
              serverMessage: 'No lo encontramos.',
            }),
            operation
          )
        ).toEqual({ key: null, text: 'No lo encontramos.', kind: 'refused' });
      }
    );

    it('says the same for a manage operation, which is a different rule', () => {
      expect(listErrorKey(gateway('forbidden', 403), 'list.manage').key).toBe(
        'list.error.roleChanged'
      );
    });
  });

  describe('merging two lines by id (velista 0221)', () => {
    it('says it was not accepted for a line that is gone, or a gateway with no such route', () => {
      expect(listErrorKey(gateway('not_found', 404), 'lines.merge').key).toBe(
        'list.error.refused'
      );
    });

    it('says why for each refusal of the merge', () => {
      expect(listErrorKey(gateway('forbidden', 403), 'lines.merge').key).toBe(
        'list.error.readOnly'
      );
      expect(
        listErrorKey(gateway('line_unit_differs', 409), 'lines.merge').key
      ).toBe('list.error.unitDiffers');
      expect(
        listErrorKey(gateway('line_merge_needs_approval', 409), 'lines.merge')
          .key
      ).toBe('list.error.mergeNeedsApproval');
      expect(
        listErrorKey(gateway('validation_failed', 400), 'lines.merge').key
      ).toBe('list.error.refused');
    });
  });

  describe('a refused validation', () => {
    it('says the sentence the server wrote about it (plan 0228)', () => {
      const refused = new GatewayError({
        code: 'validation_failed',
        status: 400,
        correlationId: 'ref-1',
        serverMessage: 'El nombre no puede estar vacío.',
      });

      expect(listErrorKey(refused, 'lines.write')).toEqual({
        key: null,
        text: 'El nombre no puede estar vacío.',
        kind: 'refused',
      });
    });

    it('says it was not accepted when the server wrote none', () => {
      expect(
        listErrorKey(gateway('validation_failed', 400), 'lines.write')
      ).toEqual({ key: 'list.error.refused', text: null, kind: 'refused' });
    });
  });

  describe('the rest', () => {
    it('asks somebody adding too fast to slow down', () => {
      expect(
        listErrorKey(gateway('rate_limited', 429), 'lines.write').key
      ).toBe('list.error.tooFast');
    });

    it('falls back to the generic sentence for an internal failure', () => {
      expect(listErrorKey(gateway('internal', 500), 'lines.write').key).toBe(
        'list.error.failed'
      );
    });

    it('does not claim to know why a request never arrived', () => {
      const error = new NetworkError('ref-2', 'lines.write');

      expect(listErrorKey(error, 'lines.write').key).toBe('list.error.failed');
    });

    it('handles something that is not an error object at all', () => {
      expect(listErrorKey('nope', 'lines.write').key).toBe(
        'list.error.refused'
      );
    });
  });

  it('gives every operation a key, and a refused read the one that is true of a read', () => {
    // A guard against a `switch` growing a case that returns undefined.
    const operations: readonly ListOperation[] = [
      'lines.read',
      'lines.write',
      'lines.decide',
      'comments',
      'comments.read',
      'list.manage',
      'lines.merge',
    ];

    for (const operation of operations) {
      for (const code of [
        'not_found',
        'forbidden',
        'validation_failed',
        'rate_limited',
        'internal',
      ] as const) {
        expect(listErrorKey(gateway(code), operation).key).toMatch(
          /^(list\.error\.|zone\.error\.refused$)/
        );
      }
    }
  });
});

/**
 * The structural half. Two of these change what the page **is** rather than what it
 * says, which is why the effect is decided separately from the copy.
 */
describe('listErrorEffect', () => {
  it('leaves the page alone after a refused write, and lets the sentence out', () => {
    // The `read-only` effect is gone with plan 0030 section 3: `myPermissions` is how
    // the client learns the caller is a reader, so there is nothing structural left to
    // apply, and a case that only swallowed the failure would leave a refused write with
    // no visible outcome at all. `listErrorKey` still answers for it.
    expect(listErrorEffect(gateway('forbidden', 403), 'lines.write')).toBe(
      'none'
    );
    expect(listErrorKey(gateway('forbidden', 403), 'lines.write').key).toBe(
      'list.error.readOnly'
    );
  });

  it('does the same for a refused comment', () => {
    expect(listErrorEffect(gateway('forbidden', 403), 'comments')).toBe('none');
    expect(listErrorKey(gateway('forbidden', 403), 'comments').key).toBe(
      'list.error.readOnly'
    );
  });

  it('takes the page away when the list cannot be read', () => {
    expect(listErrorEffect(gateway('not_found', 404), 'lines.read')).toBe(
      'gone'
    );
    expect(listErrorEffect(gateway('forbidden', 403), 'lines.read')).toBe(
      'gone'
    );
  });

  it('leaves the page alone for a caller who lost DECIDE', () => {
    // The page stays and the decision buttons leave, which the abilities recompute from
    // `myPermissions` when `list.myAccessChanged` reaches `ListStore` (backend plan
    // 0036, section 8). Nothing structural happens here.
    expect(listErrorEffect(gateway('forbidden', 403), 'lines.decide')).toBe(
      'none'
    );
  });

  it('does nothing for a failure that never reached the gateway', () => {
    expect(
      listErrorEffect(new NetworkError('ref-3', 'lines.write'), 'lines.write')
    ).toBe('none');
  });
});

describe('correlationIdOf', () => {
  it('hands back the reference a gateway failure carried', () => {
    expect(correlationIdOf(gateway('internal', 500, 'ref-9'))).toBe('ref-9');
  });

  it('is null when there is nothing to quote', () => {
    expect(correlationIdOf(new Error('boom'))).toBeNull();
  });
});
