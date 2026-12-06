import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';
import { BaseEntity } from './base.entity';
import { Zone } from './zone.entity';

/**
 * One invite link of a group (backend plan 0287, section 1).
 *
 * A link belongs to the admin who made it and outlives that admin's role:
 * people may still hold it, so a demotion, a departure or a removal leaves it
 * working, and any staff member revokes it.
 *
 * ## Whether it works is never stored
 *
 * A link works when it is not revoked, its end is null or in the future, and
 * its limit is null or above `useCount`. That is one SQL fragment on the
 * database clock (`inviteLinkWorks` in `zone-invite-link.sql.ts`), used by
 * every read and write. A link becomes expired by the clock alone, with no
 * write, and no caller compares a date in TypeScript.
 *
 * ## Why `token` is not hashed
 *
 * For the reason plan 0051 gave for the basket link: this is an invitation, and
 * the admin has to be able to copy it again tomorrow, from another device. A
 * revoked row is kept, because the people who came through it are history.
 */
@Entity({ name: 'zone_invite_links' })
// The caller's newest link of a group, which `current` and every new link read.
@Index('ix_zone_invite_links_zone_maker', [
  'zoneId',
  'createdByUserId',
  'createdAt',
])
// The history of a group, newest first.
@Index('ix_zone_invite_links_zone_created', ['zoneId', 'createdAt'])
export class ZoneInviteLink extends BaseEntity {
  @Column({ type: 'uuid' })
  zoneId!: string;

  @ManyToOne(() => Zone, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'zoneId' })
  zone!: Zone;

  /** `randomBytes(24)` as base64url: 32 characters. Unique, stored plain. */
  @Index('uq_zone_invite_links_token', { unique: true })
  @Column({ type: 'varchar', length: 64 })
  token!: string;

  @Column({ type: 'uuid' })
  createdByUserId!: string;

  /** The maker's name in the group at the moment they made it. */
  @Column({ type: 'varchar' })
  createdByUsername!: string;

  /** The chosen time in seconds, or null for a link with no end. */
  @Column({ type: 'integer', nullable: true })
  ttlSeconds!: number | null;

  /** `now() + ttlSeconds` on the database clock, or null. */
  @Column({ type: 'timestamptz', nullable: true })
  expiresAt!: Date | null;

  /** The limit of people, or null. */
  @Column({ type: 'integer', nullable: true })
  maxUses!: number | null;

  /** How many people used it. Written by backend plan 0288. */
  @Column({ type: 'integer', default: 0 })
  useCount!: number;

  @Column({ type: 'boolean', default: false })
  requiresApproval!: boolean;

  @Column({ type: 'timestamptz', nullable: true })
  revokedAt!: Date | null;

  @Column({ type: 'uuid', nullable: true })
  revokedByUserId!: string | null;
}
