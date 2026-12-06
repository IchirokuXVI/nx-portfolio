import {
  INVITE_LINK_VIEWER_FALLBACK,
  INVITE_LINK_VIEWERS,
  JOIN_WAIT_REASON_FALLBACK,
  JOIN_WAIT_REASONS,
  type InviteLinkPreview,
  type JoinWaitReason,
  type MembershipStatus,
} from '@portfolio/velista/models';
import { isRecord, oneOf, str } from './primitives';

/**
 * From `zone.InviteLinkPreviewView` (backend `0288`), or null when the group cannot be
 * named. A page that cannot say which group it is offers no join.
 *
 * `viewer` is null when the server sent null, which is a preview read with no session.
 * A standing this build does not know reads as `NONE`, never as raw text.
 */
export function toInviteLinkPreview(raw: unknown): InviteLinkPreview | null {
  if (!isRecord(raw)) {
    return null;
  }

  const zoneName = str(raw['zoneName']);
  if (zoneName === null || zoneName === '') {
    return null;
  }

  const viewer = raw['viewer'];

  return {
    zoneName,
    invitedBy: str(raw['invitedBy']) ?? '',
    requiresApproval: raw['requiresApproval'] === true,
    viewer:
      viewer === null || viewer === undefined
        ? null
        : oneOf(viewer, INVITE_LINK_VIEWERS, INVITE_LINK_VIEWER_FALLBACK),
    zoneId: str(raw['zoneId']) || null,
  };
}

/**
 * The `waitReason` of a join through a link (backend `0288`, target 4): null when the
 * person is in, else why they wait.
 *
 * The status the same answer carries is the floor. A membership that is not
 * `APPROVED` waits whatever the reason field says, so a missing or unknown reason
 * beside it reads as the plain wait, and nobody is sent to a group page they cannot
 * open.
 */
export function toJoinWaitReason(
  raw: unknown,
  status: MembershipStatus
): JoinWaitReason | null {
  if (raw === null || raw === undefined) {
    return status === 'APPROVED' ? null : JOIN_WAIT_REASON_FALLBACK;
  }

  return oneOf(raw, JOIN_WAIT_REASONS, JOIN_WAIT_REASON_FALLBACK);
}
