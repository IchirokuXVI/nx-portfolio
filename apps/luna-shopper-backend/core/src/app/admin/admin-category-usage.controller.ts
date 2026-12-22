import { Controller } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  ADMIN_CATEGORY_PATTERNS,
  type AdminCategoryUsageRequest,
  type AdminCategoryUsageView,
} from '@portfolio/luna-shopper/contracts';
import { AdminCategoryUsageService } from './admin-category-usage.service';

/**
 * How many lines draw a catalog category, for the back office (plan 0297, D8).
 * Gated on an operator token inside the service, as the usage of a product is.
 */
@Controller()
export class AdminCategoryUsageController {
  constructor(private readonly usage: AdminCategoryUsageService) {}

  @MessagePattern(ADMIN_CATEGORY_PATTERNS.usage)
  categoryUsage(
    @Payload() req: AdminCategoryUsageRequest
  ): Promise<AdminCategoryUsageView> {
    return this.usage.usage(req);
  }
}
