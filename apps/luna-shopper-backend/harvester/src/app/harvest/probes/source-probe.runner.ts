import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { probeCarrefour } from '@portfolio/luna-shopper/carrefour';
import type {
  AdapterKey,
  SourceProbeResult,
} from '@portfolio/luna-shopper/contracts';
import { probeDeza } from '@portfolio/luna-shopper/deza';
import { probeDia } from '@portfolio/luna-shopper/dia';
import {
  ELJAMON_DEFAULT_POSTAL_CODE,
  probeElJamon,
} from '@portfolio/luna-shopper/eljamon';
import {
  LIDL_BASE_URL,
  LIDL_PROBE_REMEMBERED_LIMIT,
  probeLidl,
  type LidlKnownProduct,
} from '@portfolio/luna-shopper/lidl';
import { probeMercadona } from '@portfolio/luna-shopper/mercadona';
import type { HarvesterConfig } from '../../config/app-config';
import type { SupermarketSource } from '../../entities';
import { TokenBucket } from '../../runner/token-bucket';
import { SourceProbeStore, type RememberedProduct } from './source-probe.store';

/** The six chains a probe exists for (plan 0219, section 3.2). */
export const PROBED_ADAPTER_KEYS = [
  'mercadona-api',
  'dia-api',
  'lidl-api',
  'eljamon-web',
  'deza-web',
  'carrefour-web',
] as const satisfies readonly AdapterKey[];

export type ProbedAdapterKey = (typeof PROBED_ADAPTER_KEYS)[number];

export function isProbedAdapterKey(key: string): key is ProbedAdapterKey {
  return (PROBED_ADAPTER_KEYS as readonly string[]).includes(key);
}

/**
 * The probe of a source row, dispatched on `adapterKey` as
 * `CatalogDiscoveryRunner` dispatches a walk (plan 0219, section 1).
 *
 * It reads the row once and changes nothing on it (section 9): the base URL
 * and the other addresses from `config`, as each runner reads them, the rate
 * from `maxRequestsPerSecond`, and Mercadona's storefront from
 * `mercadonaBaseUrl`. A slot that points a chain at a local recording thus
 * probes the recording. The user agent is the walk's, so the chain sees what
 * the next walk would.
 *
 * For LIDL it also reads a few products an earlier walk stored with an
 * EAN-13, which the probe reads before its listing: one LIDL product with no
 * EAN is common, and no verdict.
 *
 * `osm-places` and `manual` have no probe, for the reason they have no walk.
 */
@Injectable()
export class SourceProbeDispatcher {
  private readonly logger = new Logger(SourceProbeDispatcher.name);

  constructor(
    private readonly config: ConfigService,
    private readonly store: SourceProbeStore
  ) {}

  async probe(
    source: Pick<
      SupermarketSource,
      'supermarketId' | 'adapterKey' | 'config' | 'maxRequestsPerSecond'
    >,
    signal: AbortSignal
  ): Promise<SourceProbeResult> {
    const settings = this.config.getOrThrow<HarvesterConfig>('harvester');
    const config = source.config ?? {};
    const rate = Number(source.maxRequestsPerSecond);
    // The bucket a run would hold at this row's rate (section 3.4).
    const bucket = new TokenBucket({
      ratePerSecond: Number.isFinite(rate) && rate > 0 ? rate : 1,
    });
    const acquire = () => bucket.acquire();
    const userAgent = settings.userAgent;
    const baseUrl = readString(config, 'baseUrl');

    switch (source.adapterKey) {
      case 'mercadona-api':
        return this.run.mercadona({
          userAgent,
          baseUrl: settings.mercadonaBaseUrl,
          storesUrl: readString(config, 'storesUrl'),
          totalsUrl: readString(config, 'storesTotalsUrl'),
          acquire,
          signal,
        });
      case 'dia-api':
        // DIA sends a browser user agent of its own by the owner's decision
        // (plan 0174, D1), so it takes none here.
        return this.run.dia({ baseUrl, acquire, signal });
      case 'lidl-api':
        return this.run.lidl({
          userAgent,
          baseUrl,
          knownProducts: await this.rememberedLidlProducts(
            source.supermarketId,
            baseUrl
          ),
          storesUrl: readString(config, 'storesUrl'),
          storesApiKey: settings.lidlStoresApiKey,
          acquire,
          signal,
        });
      case 'eljamon-web':
        return this.run.elJamon({
          userAgent,
          baseUrl,
          locatorUrl: readString(config, 'locatorUrl'),
          postalCode:
            readString(config, 'postalCode') ?? ELJAMON_DEFAULT_POSTAL_CODE,
          acquire,
          signal,
        });
      case 'deza-web':
        return this.run.deza({ userAgent, baseUrl, acquire, signal });
      case 'carrefour-web':
        return this.run.carrefour({
          userAgent,
          baseUrl,
          seedPath: readString(config, 'seedPath'),
          delayMs: readPositive(config, 'delayMs'),
          acquire,
          signal,
        });
      default:
        return Promise.reject(
          new Error(`The adapter "${source.adapterKey}" has no probe.`)
        );
    }
  }

  /**
   * The products the LIDL probe reads before its listing: a few of the
   * chain's most recently seen products with an EAN-13, drawn at random so
   * that one odd product is not read every day. A read that fails hands over
   * none, and the probe reads the listing as it did before there were any.
   */
  private async rememberedLidlProducts(
    supermarketId: string,
    baseUrl: string | undefined
  ): Promise<LidlKnownProduct[]> {
    let rows: RememberedProduct[];
    try {
      rows = await this.store.rememberedProducts(
        supermarketId,
        REMEMBERED_PRODUCT_POOL
      );
    } catch (error) {
      this.logger.warn(
        `The remembered products of ${supermarketId} could not be read, so ` +
          `the probe reads the listing: ${
            error instanceof Error ? error.message : String(error)
          }`
      );
      return [];
    }
    return pickRememberedProducts(rows, {
      baseUrl: baseUrl ?? LIDL_BASE_URL,
      count: LIDL_PROBE_REMEMBERED_LIMIT,
      random: this.random,
    });
  }

  /** The draw of {@link pickRememberedProducts}. A seam for the specs. */
  protected readonly random: () => number = Math.random;

  /** The library functions. A seam for the specs, never a setting. */
  protected readonly run = {
    mercadona: probeMercadona,
    dia: probeDia,
    lidl: probeLidl,
    elJamon: probeElJamon,
    deza: probeDeza,
    carrefour: probeCarrefour,
  };
}

/** How many of the most recently seen products the draw is made from. */
export const REMEMBERED_PRODUCT_POOL = 50;

/**
 * Up to `count` of `rows` in a random order (a Fisher and Yates shuffle over
 * `random`), each as the path the probe's client reads it from. A row whose
 * address yields no path is left out.
 *
 * The path is the address with the base removed: the probe's own base when
 * the address starts with it, so a base that points at a local recording
 * under a prefix keeps working, and else the address's path, so a product
 * stored from the live site is read from the recording too.
 */
export function pickRememberedProducts(
  rows: readonly RememberedProduct[],
  options: { baseUrl: string; count: number; random: () => number }
): LidlKnownProduct[] {
  const known = rows.flatMap((row) => {
    const path = pathOf(row.url, options.baseUrl);
    return path === null ? [] : [{ externalId: row.externalId, path }];
  });
  for (let index = known.length - 1; index > 0; index -= 1) {
    const other = Math.floor(options.random() * (index + 1));
    [known[index], known[other]] = [known[other], known[index]];
  }
  return known.slice(0, options.count);
}

function pathOf(url: string, baseUrl: string): string | null {
  const base = baseUrl.replace(/\/+$/, '');
  let path: string;
  if (url.startsWith(`${base}/`)) {
    path = url.slice(base.length);
  } else if (url.startsWith('/')) {
    path = url;
  } else {
    try {
      const parsed = new URL(url);
      path = `${parsed.pathname}${parsed.search}`;
    } catch {
      return null;
    }
  }
  // A bare base names no product page.
  return path.length > 1 ? path : null;
}

function readString(
  config: Record<string, unknown>,
  key: string
): string | undefined {
  const value = config[key];
  return typeof value === 'string' && value.trim() !== ''
    ? value.trim()
    : undefined;
}

function readPositive(
  config: Record<string, unknown>,
  key: string
): number | undefined {
  const value = Number(config[key]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : undefined;
}
