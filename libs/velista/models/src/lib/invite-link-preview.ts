/**
 * Where the caller of an invite link preview stands in the group (backend `0288`).
 *
 * `NONE` is somebody with a session and no membership. A preview read with no session
 * answers no standing at all, which the model says with `null`.
 */
export const INVITE_LINK_VIEWERS = [
  'NONE',
  'MEMBER',
  'WAITING',
  'KICKED',
  'REJECTED',
  'BANNED',
] as const;

export type InviteLinkViewer = (typeof INVITE_LINK_VIEWERS)[number];

/**
 * A standing this build does not know reads as `NONE`: the page offers the join, and
 * the server, which knows, decides what the press does.
 */
export const INVITE_LINK_VIEWER_FALLBACK: InviteLinkViewer = 'NONE';

/**
 * Why a join through a link left the person waiting (backend `0288`, target 4): the
 * link asks first, or an admin removed or rejected them before.
 */
export const JOIN_WAIT_REASONS = ['LINK', 'KICKED', 'REJECTED'] as const;

export type JoinWaitReason = (typeof JOIN_WAIT_REASONS)[number];

/**
 * A reason this build does not know reads as `LINK`, the plain wait: the person goes
 * home, where the notice says they asked. Nothing claims they were removed before.
 */
export const JOIN_WAIT_REASON_FALLBACK: JoinWaitReason = 'LINK';

/** What the page a link opens knows before anybody presses (velista `0216`). */
export interface InviteLinkPreview {
  readonly zoneName: string;
  /** The username of whoever made the link. */
  readonly invitedBy: string;
  readonly requiresApproval: boolean;
  /** Null when the preview was read with no session. */
  readonly viewer: InviteLinkViewer | null;
  /** Present only for a member and for a person who waits. */
  readonly zoneId: string | null;
}
