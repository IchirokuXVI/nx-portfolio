import { ACCOUNT_ROLES, PERMISSIONS } from '../lib/enums/account-role.enums';
import {
  AllowanceLimit,
  AllowancePeriod,
  AllowancePurpose,
  AllowanceReserveOutcome,
  AllowanceScope,
  AssistantRole,
  ListResolutionBranch,
} from '../lib/enums/assistant.enums';
import {
  AuthProvider,
  ImpersonationReason,
  UserKind,
  UsernamePropagation,
} from '../lib/enums/auth.enums';
import {
  OriginUnavailableReason,
  ParticipantKind,
} from '../lib/enums/basket.enums';
import {
  CommentTranscription,
  LineApprovalStatus,
  LineStatus,
  LineSuggestionReason,
  ListPermission,
  SettlementOutcome,
  TripKind,
  TripRowOutcome,
} from '../lib/enums/list.enums';
import { MergeRequestStatus } from '../lib/enums/merge.enums';
import {
  InviteLinkState,
  InviteLinkUseOutcome,
  InviteLinkViewer,
  JoinWaitReason,
  MembershipStatus,
  ZoneRole,
  ZoneStatus,
} from '../lib/enums/zone.enums';
import { AiTextProvider } from '../lib/legal/legal-settings';
import { ADD_LINE_OUTCOMES } from '../lib/messages/list.messages';
import { LINE_UNITS } from '../lib/units/line-unit';
import { enumOf, JsonSchema, schemaId } from './builders';

/**
 * One schema per wire enum, its `enum` list pinned to the runtime enum's values
 * via `Object.values`. Because the schema derives from the same TypeScript enum
 * the services use, a value renamed in one place fails the contract tests until
 * it is renamed everywhere (plan 0010, section 2).
 */
export const ENUM_IDS = {
  userKind: schemaId('enums/UserKind'),
  /** A role on a velista account (plan 0175). */
  accountRole: schemaId('enums/AccountRole'),
  /** What a role grants (plan 0175). */
  permission: schemaId('enums/Permission'),
  authProvider: schemaId('enums/AuthProvider'),
  usernamePropagation: schemaId('enums/UsernamePropagation'),
  /** Why an operator opened the app as a user (plan 0194). */
  impersonationReason: schemaId('enums/ImpersonationReason'),
  zoneStatus: schemaId('enums/ZoneStatus'),
  zoneRole: schemaId('enums/ZoneRole'),
  membershipStatus: schemaId('enums/MembershipStatus'),
  /** Where an invite link stands, and what became of one person (plan 0287). */
  inviteLinkState: schemaId('enums/InviteLinkState'),
  inviteLinkUseOutcome: schemaId('enums/InviteLinkUseOutcome'),
  /** Why a join with a link waits, and who opens a preview (plan 0288). */
  joinWaitReason: schemaId('enums/JoinWaitReason'),
  inviteLinkViewer: schemaId('enums/InviteLinkViewer'),
  listPermission: schemaId('enums/ListPermission'),
  lineApprovalStatus: schemaId('enums/LineApprovalStatus'),
  lineStatus: schemaId('enums/LineStatus'),
  settlementOutcome: schemaId('enums/SettlementOutcome'),
  commentTranscription: schemaId('enums/CommentTranscription'),
  mergeRequestStatus: schemaId('enums/MergeRequestStatus'),
  assistantRole: schemaId('enums/AssistantRole'),
  listResolutionBranch: schemaId('enums/ListResolutionBranch'),
  /** Who is acting on a shared basket (plan 0051, section 3). */
  participantKind: schemaId('enums/ParticipantKind'),
  /** Why a matching list cannot be adopted into a basket line (plan 0057, section 3.2). */
  originUnavailableReason: schemaId('enums/OriginUnavailableReason'),
  /** A basket, or a run of purchases made by hand (plan 0122, section 3). */
  tripKind: schemaId('enums/TripKind'),
  /** What one trip did to one zone line (plan 0122, section 4). */
  tripRowOutcome: schemaId('enums/TripRowOutcome'),
  /** Why a line at zero is offered back to its list (plan 0123, section 5). */
  lineSuggestionReason: schemaId('enums/LineSuggestionReason'),
  /** Who answers a typed assistant turn, for the policy (plan 0231, section 2). */
  aiTextProvider: schemaId('enums/AiTextProvider'),
  /** The assistant allowance (plan 0234, sections 5 and 8.1). */
  allowancePurpose: schemaId('enums/AllowancePurpose'),
  allowanceReserveOutcome: schemaId('enums/AllowanceReserveOutcome'),
  allowanceScope: schemaId('enums/AllowanceScope'),
  allowancePeriod: schemaId('enums/AllowancePeriod'),
  allowanceLimit: schemaId('enums/AllowanceLimit'),
  /** What a line's quantity counts (plan 0246, section 1). */
  lineUnit: schemaId('enums/LineUnit'),
  /** What an add did (plan 0260, section 2). */
  addLineOutcome: schemaId('enums/AddLineOutcome'),
} as const;

export const enumSchemas: JsonSchema[] = [
  enumOf(ENUM_IDS.userKind, Object.values(UserKind)),
  enumOf(ENUM_IDS.accountRole, ACCOUNT_ROLES),
  enumOf(ENUM_IDS.permission, PERMISSIONS),
  enumOf(ENUM_IDS.authProvider, Object.values(AuthProvider)),
  enumOf(ENUM_IDS.usernamePropagation, Object.values(UsernamePropagation)),
  enumOf(ENUM_IDS.impersonationReason, Object.values(ImpersonationReason)),
  enumOf(ENUM_IDS.zoneStatus, Object.values(ZoneStatus)),
  enumOf(ENUM_IDS.zoneRole, Object.values(ZoneRole)),
  enumOf(ENUM_IDS.membershipStatus, Object.values(MembershipStatus)),
  enumOf(ENUM_IDS.inviteLinkState, Object.values(InviteLinkState)),
  enumOf(ENUM_IDS.inviteLinkUseOutcome, Object.values(InviteLinkUseOutcome)),
  enumOf(ENUM_IDS.joinWaitReason, Object.values(JoinWaitReason)),
  enumOf(ENUM_IDS.inviteLinkViewer, Object.values(InviteLinkViewer)),
  enumOf(ENUM_IDS.listPermission, Object.values(ListPermission)),
  enumOf(ENUM_IDS.lineApprovalStatus, Object.values(LineApprovalStatus)),
  enumOf(ENUM_IDS.lineStatus, Object.values(LineStatus)),
  enumOf(ENUM_IDS.settlementOutcome, Object.values(SettlementOutcome)),
  enumOf(ENUM_IDS.commentTranscription, Object.values(CommentTranscription)),
  enumOf(ENUM_IDS.mergeRequestStatus, Object.values(MergeRequestStatus)),
  enumOf(ENUM_IDS.assistantRole, Object.values(AssistantRole)),
  enumOf(ENUM_IDS.listResolutionBranch, Object.values(ListResolutionBranch)),
  enumOf(ENUM_IDS.participantKind, Object.values(ParticipantKind)),
  enumOf(
    ENUM_IDS.originUnavailableReason,
    Object.values(OriginUnavailableReason)
  ),
  enumOf(ENUM_IDS.tripKind, Object.values(TripKind)),
  enumOf(ENUM_IDS.tripRowOutcome, Object.values(TripRowOutcome)),
  enumOf(ENUM_IDS.lineSuggestionReason, Object.values(LineSuggestionReason)),
  enumOf(ENUM_IDS.aiTextProvider, Object.values(AiTextProvider)),
  enumOf(ENUM_IDS.allowancePurpose, Object.values(AllowancePurpose)),
  enumOf(
    ENUM_IDS.allowanceReserveOutcome,
    Object.values(AllowanceReserveOutcome)
  ),
  enumOf(ENUM_IDS.allowanceScope, Object.values(AllowanceScope)),
  enumOf(ENUM_IDS.allowancePeriod, Object.values(AllowancePeriod)),
  enumOf(ENUM_IDS.allowanceLimit, Object.values(AllowanceLimit)),
  enumOf(ENUM_IDS.lineUnit, LINE_UNITS),
  enumOf(ENUM_IDS.addLineOutcome, ADD_LINE_OUTCOMES),
];
