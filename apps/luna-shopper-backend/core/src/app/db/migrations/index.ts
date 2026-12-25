import { InitialCoreSchema1756000100000 } from './1756000100000-InitialCoreSchema';
import { ListPermissionsAndAutoApprove1756000200000 } from './1756000200000-ListPermissionsAndAutoApprove';
import { ListSharedWithZone1756000300000 } from './1756000300000-ListSharedWithZone';
import { VoiceComments1756000400000 } from './1756000400000-VoiceComments';
import { LineProductSet1756000600000 } from './1756000600000-LineProductSet';
import { ShoppingProfiles1756000700000 } from './1756000700000-ShoppingProfiles';
import { LineSettlements1756000800000 } from './1756000800000-LineSettlements';
import { GeneratedLists1756001000000 } from './1756001000000-GeneratedLists';
import { GeneratedListSharing1756001100000 } from './1756001100000-GeneratedListSharing';
import { SettlementParticipants1756001200000 } from './1756001200000-SettlementParticipants';
import { ParticipantUsernameAndReopen1756001300000 } from './1756001300000-ParticipantUsernameAndReopen';
import { BasketLineAuthor1756001400000 } from './1756001400000-BasketLineAuthor';
import { PostalCodeSourceAndNearby1756001500000 } from './1756001500000-PostalCodeSourceAndNearby';
import { ProfileLocationPreferences1756001600000 } from './1756001600000-ProfileLocationPreferences';
import { LineProductGroupSubscription1756001700000 } from './1756001700000-LineProductGroupSubscription';
import { CoreAudit1756001800000 } from './1756001800000-CoreAudit';
import { WaitingSettlements1756001900000 } from './1756001900000-WaitingSettlements';
import { ParticipantInvitesAndEndings1756002000000 } from './1756002000000-ParticipantInvitesAndEndings';
import { SoftDeletedLines1756002100000 } from './1756002100000-SoftDeletedLines';
import { BasketKindStatusAndSources1756002200000 } from './1756002200000-BasketKindStatusAndSources';
import { SettlementBasket1756002300000 } from './1756002300000-SettlementBasket';
import { BasketTripRows1756002400000 } from './1756002400000-BasketTripRows';
import { BasketsBecomeViews1756002500000 } from './1756002500000-BasketsBecomeViews';
import { BasketLineSkips1756002600000 } from './1756002600000-BasketLineSkips';
import { ListLineChangesAndCursors1756002700000 } from './1756002700000-ListLineChangesAndCursors';
import { BasketLinkAndAccessExpiry1756002800000 } from './1756002800000-BasketLinkAndAccessExpiry';
import { OpenBasketsByOwner1756002900000 } from './1756002900000-OpenBasketsByOwner';
import { PersonPurchases1756003000000 } from './1756003000000-PersonPurchases';
import { SettlementPricePaid1756003100000 } from './1756003100000-SettlementPricePaid';
import { GeneratedListsBecomeBaskets1756003200000 } from './1756003200000-GeneratedListsBecomeBaskets';
import { UserAppState1756003300000 } from './1756003300000-UserAppState';
import { BasketShop1756003400000 } from './1756003400000-BasketShop';
import { SettlementChain1756003500000 } from './1756003500000-SettlementChain';
import { LineFavoriteAndSupermarket1756003600000 } from './1756003600000-LineFavoriteAndSupermarket';
import { LineChangeBuyKinds1756003700000 } from './1756003700000-LineChangeBuyKinds';
import { SettlementSnapshotAndReplacement1756003800000 } from './1756003800000-SettlementSnapshotAndReplacement';
import { LineNamed1756003900000 } from './1756003900000-LineNamed';
import { AssistantAllowance1756004000000 } from './1756004000000-AssistantAllowance';
import { LineUnit1756004100000 } from './1756004100000-LineUnit';
import { SettlementApplied1756004200000 } from './1756004200000-SettlementApplied';
import { SettlementPaidFor1756004300000 } from './1756004300000-SettlementPaidFor';
import { MembershipRejected1756004400000 } from './1756004400000-MembershipRejected';
import { ZoneInviteLinks1756004500000 } from './1756004500000-ZoneInviteLinks';
import { JoinCodeGoes1756004600000 } from './1756004600000-JoinCodeGoes';
import { LineChangesKept1756004700000 } from './1756004700000-LineChangesKept';
import { LineJoinedAt1756004800000 } from './1756004800000-LineJoinedAt';
import { LineCategory1756004900000 } from './1756004900000-LineCategory';
import { LineChangeCategory1756005000000 } from './1756005000000-LineChangeCategory';
import { LineChangeSurvivor1756005100000 } from './1756005100000-LineChangeSurvivor';
import { LinePieceEstimate1756005200000 } from './1756005200000-LinePieceEstimate';
import { LineReminder1756005300000 } from './1756005300000-LineReminder';

/**
 * Every core migration, in the order TypeORM must apply them (plan 0027,
 * section 2.1).
 *
 * Explicit rather than a filesystem glob: webpack cannot follow a glob, so the
 * bundled `migrate.js` the deploy Job runs would otherwise find zero migrations
 * and report success without creating anything. See the auth index for the full
 * reasoning; this file is the same decision for core.
 */
export const CORE_MIGRATIONS = [
  InitialCoreSchema1756000100000,
  ListPermissionsAndAutoApprove1756000200000,
  ListSharedWithZone1756000300000,
  VoiceComments1756000400000,
  LineProductSet1756000600000,
  ShoppingProfiles1756000700000,
  // Plan 0047 first: it drops `list_lines.status`, and the generated list tables
  // that follow are additive and reference nothing it touches.
  LineSettlements1756000800000,
  GeneratedLists1756001000000,
  GeneratedListSharing1756001100000,
  // Last of plan 0051's, because it alters plan 0047's table rather than
  // creating one of its own, so it has to run after whichever migration did
  // (plan 0051, section 10).
  SettlementParticipants1756001200000,
  // Additive on both tables plan 0051 left behind, so it follows them (plan
  // 0054, section 5).
  ParticipantUsernameAndReopen1756001300000,
  // Additive on the lines table `GeneratedLists1756001000000` created, so it
  // follows that (plan 0055, section 8). It took the next timestamp rather than
  // 0054's because that plan landed first and the two were written in parallel;
  // they touch different columns and neither depends on the other, so the order
  // between them is only the order they arrived in.
  BasketLineAuthor1756001400000,
  // Additive on `profile_postal_codes`, which plan 0049's migration created, so
  // it follows that one and nothing else (plan 0062, section 7).
  PostalCodeSourceAndNearby1756001500000,
  // A new table hanging off `shopping_profiles`, so it follows the migration
  // that created that and nothing else (plan 0064, section 6).
  ProfileLocationPreferences1756001600000,
  // Additive on `list_lines` and `list_line_items`, which plan 0048's migration
  // shaped, plus a new table hanging off the lines. It follows those and nothing
  // else (plan 0070, section 10).
  LineProductGroupSubscription1756001700000,
  // A new table that references nothing, so it follows everything and depends on
  // none of it (plan 0077, section 8).
  CoreAudit1756001800000,
  // Alters the table `LineSettlements1756000800000` created and `plan 0054`'s
  // migration last touched, so it follows both and nothing else (plan 0093,
  // section 5).
  WaitingSettlements1756001900000,
  // Additive on `generated_list_participants`, which plan 0051's migration
  // created and plan 0054's last touched, so it follows both and nothing else
  // (plan 0114, section 3).
  ParticipantInvitesAndEndings1756002000000,
  // Additive on `list_lines`, plus the one index plan 0017's migration created
  // there made partial. It follows those and nothing else (plan 0132, section
  // 5).
  SoftDeletedLines1756002100000,
  // Rebuilds two things on `generated_lists`, which plan 0050's migration
  // created: its status enum, and the sources it kept in a `jsonb` column. Both
  // are read by every migration that touched the table before it and by none
  // after, so it follows all of them and nothing else (plan 0133, section 8).
  BasketKindStatusAndSources1756002200000,
  // Alters the table `LineSettlements1756000800000` created, which plan 0093's
  // migration last touched, and reads `generated_lists.kind`, which plan 0133's
  // creates. It follows all three and nothing else (plan 0134, section 6).
  SettlementBasket1756002300000,
  // A new table referencing `generated_lists`, which plan 0050's migration
  // created and plan 0133's last reshaped, and `list_lines`, which plan 0132's
  // last touched. Its backfill reads plan 0133's status literals, so it follows
  // that migration, plan 0132's and plan 0134's, and nothing else (plan 0135,
  // section 6).
  BasketTripRows1756002400000,
  // The centre of the plan 0130 series (plan 0136, section 9). It drops the
  // three tables `GeneratedLists1756001000000` created, the column plan 0134's
  // migration added and the two constraints plan 0093's did, and it asserts
  // plan 0134's and plan 0135's backfills before it drops anything. So it
  // follows every migration that touched `generated_list_lines`,
  // `line_settlements` or `basket_trip_rows`, and nothing else.
  BasketsBecomeViews1756002500000,
  // A new table referencing `generated_lists`, which plan 0050's migration
  // created and plan 0133's last reshaped, and `list_lines`, which plan 0132's
  // last touched. It reads nothing plan 0136's migration dropped and adds
  // nothing anything before it needs, so it follows that one and nothing else
  // (plan 0137, section 2).
  BasketLineSkips1756002600000,
  // Two new tables. The first references `shopping_lists`, which plan 0007's
  // migration created, and the second `generated_list_participants`, which plan
  // 0051's created and plan 0114's last touched. It reads nothing any earlier
  // migration wrote and adds nothing any of them needs, so it follows all of
  // them and nothing else (plan 0138, section 11).
  ListLineChangesAndCursors1756002700000,
  // Alters `generated_list_participants` and `generated_list_share_links`,
  // which plan 0051's migration created and plan 0114's last touched, and it
  // recreates plan 0114's `endedReason` constraint with a fourth value. Its
  // backfill reads plan 0114's `invitedAt` and plan 0051's `kind`, and nothing
  // any later migration wrote, so it follows every migration that touched
  // either table and nothing else (plan 0140, section 9).
  BasketLinkAndAccessExpiry1756002800000,
  // One partial index on `generated_lists`, which plan 0050's migration created
  // and plan 0133's last reshaped. It adds no column, moves no row and reads
  // nothing, so it follows that migration and nothing else (plan 0139, section
  // 9).
  OpenBasketsByOwner1756002900000,
  // One index swapped on `generated_list_participants`, which plan 0051's
  // migration created and plan 0140's last touched. It adds no column, moves no
  // row and reads nothing, so it follows every migration that touched that
  // table and nothing else (plan 0142, section 9).
  PersonPurchases1756003000000,
  // Two columns and four constraints on `line_settlements`, which plan 0047's
  // migration created and plan 0136's last reshaped. It writes no row and
  // reads none, and every constraint it adds holds over a table whose four
  // price columns are null on every existing row, so it follows every
  // migration that touched that table and nothing else (plan 0143, section 5).
  SettlementPricePaid1756003100000,
  // Three tables, two columns, twelve indexes and eleven constraints renamed,
  // and no row moved: every name plan 0050 and plan 0051 gave the basket said
  // `generated list`. It touches every table those two migrations created and
  // reads nothing, so it follows all of them and nothing else (plan 0144,
  // section 3).
  GeneratedListsBecomeBaskets1756003200000,
  // One new table, `user_app_state`. It references nothing any earlier
  // migration created, nothing references it, and it reads and writes no row,
  // so it follows every migration and none of them in particular (plan 0145,
  // section 1).
  UserAppState1756003300000,
  // One column and one check constraint on `baskets`, which plan 0144's
  // migration last renamed. Every row is null, so the check holds on the day
  // it is added; it reads and writes nothing (plan 0163, section 1).
  BasketShop1756003400000,
  // One column on `line_settlements`, and the location check that plan 0143
  // added widened to hold it. Every row is null in the new column, so the check
  // holds; it follows plan 0143's migration and nothing else (plan 0163,
  // section 5).
  SettlementChain1756003500000,
  // Two nullable columns on `list_lines`, which plan 0007's migration created
  // and plan 0132's last reshaped. Every row is null in both, and it reads and
  // writes no row, so it follows every migration that touched that table and
  // nothing else (plan 0199, section 1).
  LineFavoriteAndSupermarket1756003600000,
  // One check constraint on `list_line_changes`, which plan 0138's migration
  // created, replaced by one that allows two more kinds. It reads and writes no
  // row, so it follows that migration and nothing else (plan 0203, section 1).
  LineChangeBuyKinds1756003700000,
  // Two nullable columns and one index on `line_settlements`, which plan 0163's
  // migration last reshaped. Every row is null in both, no check changes, and
  // it reads and writes no row, so it follows every migration that touched that
  // table and nothing else (plan 0202, sections 1 and 3).
  SettlementSnapshotAndReplacement1756003800000,
  // One column with a default on `list_lines`, which plan 0199's migration last
  // touched. Every row takes the default, and it reads and writes no row, so it
  // follows every migration that touched that table and nothing else (plan
  // 0207, section 1.1).
  LineNamed1756003900000,
  // Three new tables for each person's assistant allowance. It reads and
  // writes no existing row and references no table, so it follows everything
  // (plan 0234, section 4).
  AssistantAllowance1756004000000,
  // One enum type and six columns with defaults or nulls on `list_lines`,
  // `line_settlements`, `basket_trip_rows` and `list_line_changes`. Every row
  // takes `UNIT` or null, and it reads and writes no row, so it follows every
  // migration that touched those tables (plan 0246, section 7).
  LineUnit1756004100000,
  // One column and one check on `line_settlements`, which plan 0246's
  // migration last reshaped. It fills every row from its own `quantity` and
  // reads no other table, so it follows every migration that touched that
  // table (plan 0274, section 1).
  SettlementApplied1756004200000,
  // One column and one check on `line_settlements`, after plan 0274's. It
  // fills every row from its own `unit` and reads no other table (plan 0259,
  // section 3.7).
  SettlementPaidFor1756004300000,
  // One value on the enum type of `zone_memberships.status`. It writes no row
  // and no statement names the value, which Postgres would refuse before the
  // commit (backend plan 0286, section 5).
  MembershipRejected1756004400000,
  // Two new tables, one new enum type, and one nullable column on
  // `zone_memberships`. It reads and writes no row, and names no value of
  // `membership_status`, so it may share the one transaction with plan 0286's
  // `ADD VALUE` (backend plan 0287, sections 1 to 3).
  ZoneInviteLinks1756004500000,
  // Drops `zones."joinCode"` and its unique constraint. It reads no row on the
  // way up and names no enum value, so it may share the one transaction with
  // every migration before it (backend plan 0289).
  JoinCodeGoes1756004600000,
  // Three indexes on `list_line_changes` and one dropped, plus its table
  // comment. It reads, deletes and changes no row, and names no enum value
  // (backend plan 0294).
  LineChangesKept1756004700000,
  // One column on `list_lines`, filled from each row's own `createdAt`, and
  // one index. It reads no other table and names no enum value (backend plan
  // 0296, targets 1 and 10).
  LineJoinedAt1756004800000,
  // One nullable column on `list_lines`, which plan 0296's migration last
  // touched. Every row is null, and it reads and writes no row (backend plan
  // 0297, target 1).
  LineCategory1756004900000,
  // Two nullable columns on `list_line_changes` and one more value in its check
  // of the kind, which is no enum type. It reads and writes no row (backend
  // plan 0297, D3).
  LineChangeCategory1756005000000,
  // Five nullable columns on `list_line_changes`. It reads and writes no row
  // and names no new enum value (backend plan 0297, D9).
  LineChangeSurvivor1756005100000,
  // Two nullable columns on `list_lines` and one check over them. It rewrites
  // no row, and it uses the values of `line_unit` that plan 0246 created with
  // the type, so it may share the one transaction (backend plan 0299).
  LinePieceEstimate1756005200000,
  // Three columns on `list_lines`, after plan 0299's. It fills nothing, reads
  // no other table and names no enum value (backend plan 0301).
  LineReminder1756005300000,
];
