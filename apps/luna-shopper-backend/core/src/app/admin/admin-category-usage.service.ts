import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type {
  AdminCategoryUsageRequest,
  AdminCategoryUsageView,
} from '@portfolio/luna-shopper/contracts';
import { isUuid, ValidationException } from '@portfolio/luna-shopper/platform';
import { DataSource, IsNull } from 'typeorm';
import { ListLine } from '../entities';
import { CorePlatformAdminService } from './platform-admin.service';

/**
 * How many lines draw a catalog category (plan 0297, D8).
 *
 * A line stores the id of a root category with no foreign key, because the
 * category is in another database. When the root goes, or stops being a root,
 * each line this counts reads "Unknown category". The operator is told first
 * and may go on.
 *
 * Any category can be asked about, a root or not. A root that was moved inside
 * another category keeps its id, so the lines that stored it still do.
 */
@Injectable()
export class AdminCategoryUsageService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly admin: CorePlatformAdminService
  ) {}

  /**
   * The lines with no product, at any amount and of any approval, since every
   * one of them is drawn on its list with its category. The hash is null
   * exactly while a line holds no product. A deleted line is kept out by the
   * repository.
   */
  async usage(req: AdminCategoryUsageRequest): Promise<AdminCategoryUsageView> {
    await this.admin.requireAdmin(req);
    if (!isUuid(req.categoryId)) {
      throw new ValidationException('categoryId must be a UUID', {
        messageArgs: { field: 'categoryId' },
      });
    }
    return {
      categoryId: req.categoryId,
      listLineCount: await this.dataSource.getRepository(ListLine).count({
        where: { categoryId: req.categoryId, itemSetHash: IsNull() },
      }),
    };
  }
}
