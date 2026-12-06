import type { BasketAddress } from '@portfolio/velista/models';
import { sheetSegments } from '@portfolio/velista/platform';
import { basketPath } from '../basket-paths';

/**
 * The URL of a basket row's comments (velista `0212`, target state 1):
 * `rows/:rowKey/comments`, beside the row's other sheets and addressed by the
 * same row key, so it follows the row as they do. The `sheet` marker is stamped
 * by {@link sheetSegments}. The comments part of the row's bar opens it.
 */
export function rowCommentsPath(
  locale: string,
  basePath: string,
  address: BasketAddress | null,
  rowKey: string
): string {
  return `${basketPath(locale, basePath, address)}/${sheetSegments(
    'rows',
    rowKey,
    'comments'
  ).join('/')}`;
}
