import {
  toInviteLinkPreview,
  toJoinWaitReason,
} from './invite-link-preview-mappers';

describe('toInviteLinkPreview (velista 0216, rule D4)', () => {
  const wire = {
    zoneName: 'Casa',
    invitedBy: 'Marta',
    requiresApproval: false,
    viewer: 'MEMBER',
    zoneId: 'z1',
  };

  it('maps a working link', () => {
    expect(toInviteLinkPreview(wire)).toEqual({
      zoneName: 'Casa',
      invitedBy: 'Marta',
      requiresApproval: false,
      viewer: 'MEMBER',
      zoneId: 'z1',
    });
  });

  it('keeps a null viewer, which is a preview read with no session', () => {
    expect(toInviteLinkPreview({ ...wire, viewer: null })?.viewer).toBeNull();
  });

  it('reads a standing it does not know as NONE, never as raw text', () => {
    expect(
      toInviteLinkPreview({ ...wire, viewer: 'SUSPENDED_FOREVER' })?.viewer
    ).toBe('NONE');
  });

  it('reads an absent zoneId as null', () => {
    const { zoneId: _absent, ...rest } = wire;
    expect(toInviteLinkPreview(rest)?.zoneId).toBeNull();
  });

  it('reads anything but a JSON true as a link that lets people straight in', () => {
    expect(
      toInviteLinkPreview({ ...wire, requiresApproval: 'yes' })
        ?.requiresApproval
    ).toBe(false);
  });

  it('refuses a preview that cannot name the group', () => {
    expect(toInviteLinkPreview({ ...wire, zoneName: '' })).toBeNull();
    expect(toInviteLinkPreview({ ...wire, zoneName: 3 })).toBeNull();
    expect(toInviteLinkPreview(null)).toBeNull();
  });
});

describe('toJoinWaitReason', () => {
  it('is null for a person who is in', () => {
    expect(toJoinWaitReason(null, 'APPROVED')).toBeNull();
  });

  it('passes the three reasons through', () => {
    expect(toJoinWaitReason('LINK', 'PENDING')).toBe('LINK');
    expect(toJoinWaitReason('KICKED', 'PENDING')).toBe('KICKED');
    expect(toJoinWaitReason('REJECTED', 'PENDING')).toBe('REJECTED');
  });

  it('reads an unknown reason as the plain wait', () => {
    expect(toJoinWaitReason('BOARDED', 'PENDING')).toBe('LINK');
  });

  it('never sends somebody who waits to a group page over a missing reason', () => {
    expect(toJoinWaitReason(undefined, 'PENDING')).toBe('LINK');
    expect(toJoinWaitReason(null, 'PENDING')).toBe('LINK');
  });

  it('never sends somebody who is in home over a reason beside APPROVED', () => {
    expect(toJoinWaitReason('BOARDED', 'APPROVED')).toBeNull();
    expect(toJoinWaitReason('LINK', 'APPROVED')).toBeNull();
    expect(toJoinWaitReason('KICKED', 'APPROVED')).toBeNull();
  });
});
