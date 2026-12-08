import { InviteLinkUseOutcome } from '@portfolio/luna-shopper/contracts';
import {
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { ZoneInviteLink } from './zone-invite-link.entity';

/**
 * One person who used one invite link (backend plan 0287, section 2).
 *
 * Backend plan 0288 writes it; this plan creates it and reads it for the
 * history. One row per link and person: a second use of the same link by the
 * same person updates the row.
 */
@Entity({ name: 'zone_invite_link_uses' })
@Index('uq_zone_invite_link_uses_link_user', ['linkId', 'userId'], {
  unique: true,
})
export class ZoneInviteLinkUse {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  linkId!: string;

  @ManyToOne(() => ZoneInviteLink, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'linkId' })
  link!: ZoneInviteLink;

  @Column({ type: 'uuid' })
  zoneId!: string;

  @Column({ type: 'uuid' })
  userId!: string;

  /** The person's name at the moment they used the link. */
  @Column({ type: 'varchar' })
  username!: string;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  usedAt!: Date;

  /** Null until the person is in the group. */
  @Column({ type: 'timestamptz', nullable: true })
  joinedAt!: Date | null;

  @Column({
    type: 'enum',
    enum: InviteLinkUseOutcome,
    enumName: 'zone_invite_link_use_outcome',
  })
  outcome!: InviteLinkUseOutcome;
}
