import { Injectable } from '@nestjs/common';
import {
  isOpenBasket,
  ListPermission,
  ParticipantKind,
  type BasketRowResult,
  type ClearBasketRowSupermarketRequest,
  type SetBasketRowSupermarketRequest,
} from '@portfolio/luna-shopper/contracts';
import {
  BasketFinishedException,
  BasketRowSupermarketLockedException,
  ForbiddenException,
  isUuid,
  ValidationException,
} from '@portfolio/luna-shopper/platform';
import { DataSource, In } from 'typeorm';
import { ShoppingList } from '../entities';
import { LineService, type WrittenLine } from '../lists/line.service';
import { ListAccessService } from '../lists/list-access.service';
import { editReopensApproval } from '../lists/list-acts';
import { lockEntries } from './basket-row-resolver';
import { BasketWriteContext } from './basket-write.context';

/** No permission on a list. */
const NO_PERMISSIONS: ReadonlySet<ListPermission> = new Set();

/**
 * The preferred supermarket of every line of a row, set or cleared from the
 * basket in one transaction (plan 0283).
 *
 * ## It never reopens an approval
 *
 * The owner's rule: the approval rules do not change. An edit by a writer can
 * send an approved line back for approval, and from the basket such a person
 * cannot choose the chain at all. The rule is {@link editReopensApproval}, the
 * one the line edit reads, asked inside the transaction with the lines locked.
 * One line it would move refuses the whole write with
 * `basket_row_supermarket_locked`, so an approval given between the read and
 * the write is caught, and nothing is written.
 *
 * ## The access is read before the transaction
 *
 * As the rename and the product change read it, because the access service
 * draws its own connections (plan 0130, section 13). The lists' own setting,
 * `autoApproveLines`, is read inside, through the transaction's manager, so
 * the rule is decided on what the lock holds.
 *
 * ## The chain is the gateway's to check
 *
 * Core never reads catalog. It checks the shape of the id, and the gateway
 * asked catalog whether the chain exists before it sent the write.
 */
@Injectable()
export class BasketRowSupermarketService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly context: BasketWriteContext,
    private readonly lines: LineService,
    private readonly listAccess: ListAccessService
  ) {}

  /** Make one chain the preferred one of every named line. */
  set(req: SetBasketRowSupermarketRequest): Promise<BasketRowResult> {
    return this.write(req, req.supermarketId, true);
  }

  /** Prefer no chain on every named line. */
  clear(req: ClearBasketRowSupermarketRequest): Promise<BasketRowResult> {
    return this.write(req, null, false);
  }

  private async write(
    req: ClearBasketRowSupermarketRequest,
    supermarketId: string | null,
    setting: boolean
  ): Promise<BasketRowResult> {
    const opened = await this.context.open(req);
    if (!isOpenBasket(opened.basket.status)) {
      throw new BasketFinishedException(
        'This basket is finished, so the supermarket of its rows cannot change'
      );
    }
    const userId = opened.participant.userId;
    if (opened.participant.kind === ParticipantKind.GUEST || !userId) {
      // A guest holds no list, so they cannot change what a household's list
      // prefers, as they cannot rename it.
      throw new ForbiddenException(
        'A guest cannot choose the supermarket of a row'
      );
    }
    if (
      setting &&
      (typeof supermarketId !== 'string' || !isUuid(supermarketId))
    ) {
      throw new ValidationException('supermarketId must be a valid reference', {
        messageArgs: { field: 'supermarketId' },
      });
    }

    // `rowKey` among `lineIds`, and every named line a row of the basket, as on
    // every row write.
    const row = await opened.row(req.rowKey, req.lineIds);
    const listIds = [...new Set(row.entries.map((entry) => entry.listId))];
    const permissions = await this.listAccess.permissionsAmong(userId, listIds);
    if (
      !listIds.every(
        (listId) => permissions.get(listId)?.has(ListPermission.WRITE) === true
      )
    ) {
      throw new ForbiddenException(
        'You need write access to every list this row comes from'
      );
    }

    const changed = await this.dataSource.transaction(async (manager) => {
      const locked = await lockEntries(manager, row);
      const lists = await manager.getRepository(ShoppingList).find({
        where: {
          id: In([...new Set([...locked.values()].map((l) => l.listId))]),
        },
        select: { id: true, zoneId: true, autoApproveLines: true },
      });
      const autoApproves = new Map(
        lists.map((list) => [list.id, list.autoApproveLines === true])
      );
      // Every line is asked before any is written, so a refusal writes nothing
      // even before the rollback would undo it.
      for (const line of locked.values()) {
        if (
          editReopensApproval(
            line.approvalStatus,
            autoApproves.get(line.listId) === true,
            permissions.get(line.listId) ?? NO_PERMISSIONS
          )
        ) {
          throw new BasketRowSupermarketLockedException(
            'This line needs approval again if it changes. Change the supermarket from the list.'
          );
        }
      }
      // The lines that changed, by list, each with the list the zone event
      // names. Built through this manager, so the announcement carries the
      // line as the write left it.
      const written = new Map<
        string,
        { list: ShoppingList; lines: WrittenLine[] }
      >();
      // In the order the lock took them, which is the id.
      for (const line of locked.values()) {
        const saved = await this.lines.setPreferredSupermarketWithin(
          manager,
          line,
          supermarketId
        );
        const list = lists.find((candidate) => candidate.id === line.listId);
        if (saved && list) {
          const group = written.get(list.id) ?? { list, lines: [] };
          group.lines.push(saved);
          written.set(list.id, group);
        }
      }
      return [...written.values()];
    });

    // After the commit, and only the lines that changed: a line that already
    // held the value was not saved, and a write where every line held it
    // announces nothing. As a change of product announces a kept line: the
    // zone hears `line.updated` with each line, which carries the chain, and
    // the baskets that cover the list are told once with its changed lines.
    // The room patch carries no chain, so each of them reads the row again.
    for (const { list, lines } of changed) {
      this.lines.announceKeptOnList(list, lines);
    }

    return opened.result(row.entries.map((entry) => entry.lineId));
  }
}
