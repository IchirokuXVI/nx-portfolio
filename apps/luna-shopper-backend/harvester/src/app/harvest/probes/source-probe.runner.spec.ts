import type { ConfigService } from '@nestjs/config';
import type { SourceProbeResult } from '@portfolio/luna-shopper/contracts';
import type { LidlProbeOptions } from '@portfolio/luna-shopper/lidl';
import type { SupermarketSource } from '../../entities';
import {
  pickRememberedProducts,
  REMEMBERED_PRODUCT_POOL,
  SourceProbeDispatcher,
} from './source-probe.runner';
import type { SourceProbeStore } from './source-probe.store';
import {
  FakeSourceProbeStore,
  type FakeCatalogEntry,
} from './source-probe.store.fake';

/**
 * The dispatcher's hand over of remembered products to the LIDL probe: which
 * stored products it reads, how many, and the path each becomes. The probe
 * itself is the library's, and its own spec reads them.
 */

const CHAIN = 'chain-lidl';
const NOW = new Date('2026-12-01T10:00:00.000Z');
const minutesAgo = (minutes: number) =>
  new Date(NOW.getTime() - minutes * 60_000);

const passed: SourceProbeResult = { steps: [], requests: 0 };

function entry(
  index: number,
  over: Partial<FakeCatalogEntry> = {}
): FakeCatalogEntry {
  return {
    supermarketId: CHAIN,
    externalId: String(1000 + index),
    ean: `84${String(index).padStart(11, '0')}`,
    url: `https://www.lidl.es/p/producto/p${1000 + index}`,
    lastSeenAt: minutesAgo(index),
    delistedAt: null,
    ...over,
  };
}

function lidlSource(config: Record<string, unknown> = {}): SupermarketSource {
  return {
    id: 'source-lidl',
    supermarketId: CHAIN,
    adapterKey: 'lidl-api',
    config,
    maxRequestsPerSecond: 1,
  } as SupermarketSource;
}

function build(
  options: { store?: SourceProbeStore; random?: () => number } = {}
) {
  const fake = new FakeSourceProbeStore();
  const config = {
    getOrThrow: () => ({ userAgent: 'LunaShopperTest/1.0' }),
  } as unknown as ConfigService;
  const dispatcher = new SourceProbeDispatcher(
    config,
    options.store ?? fake.asStore()
  );
  const lidl: LidlProbeOptions[] = [];
  const mercadona: unknown[] = [];
  const seams = dispatcher as unknown as {
    run: Record<string, (options: unknown) => Promise<SourceProbeResult>>;
    random: () => number;
  };
  seams.run = {
    ...seams.run,
    lidl: async (options) => {
      lidl.push(options as LidlProbeOptions);
      return passed;
    },
    mercadona: async (options) => {
      mercadona.push(options);
      return passed;
    },
  };
  // Just under one keeps every row where it is, so the order is the read's.
  seams.random = options.random ?? (() => 0.9999);
  return { dispatcher, fake, lidl, mercadona };
}

const signal = new AbortController().signal;

describe('SourceProbeDispatcher, the remembered LIDL products', () => {
  it('hands over up to seven stored products with an EAN-13 and an address', async () => {
    const { dispatcher, fake, lidl } = build();
    fake.entries = [
      entry(1, { ean: '20575014' }),
      entry(2, { url: null }),
      entry(3, { delistedAt: minutesAgo(1) }),
      entry(4, { supermarketId: 'chain-other' }),
      entry(5, { ean: null }),
      ...Array.from({ length: 10 }, (_, index) => entry(10 + index)),
    ];

    await dispatcher.probe(lidlSource(), signal);

    expect(fake.rememberedReads).toEqual([[CHAIN, REMEMBERED_PRODUCT_POOL]]);
    expect(lidl[0].knownProducts).toEqual(
      Array.from({ length: 7 }, (_, index) => ({
        externalId: String(1010 + index),
        path: `/p/producto/p${1010 + index}`,
      }))
    );
  });

  it('draws from the fifty most recently seen only', async () => {
    const { dispatcher, fake, lidl } = build({ random: () => 0 });
    fake.entries = Array.from({ length: 60 }, (_, index) => entry(index));

    await dispatcher.probe(lidlSource(), signal);

    const ids = (lidl[0].knownProducts ?? []).map((each) =>
      Number(each.externalId)
    );
    expect(ids).toHaveLength(7);
    expect(ids.every((id) => id < 1000 + REMEMBERED_PRODUCT_POOL)).toBe(true);
  });

  it('reads the path under a base that points at a local recording', async () => {
    const { dispatcher, fake, lidl } = build();
    fake.entries = [
      entry(1, { url: 'http://localhost:43090/lidl/p/grabado/p1001' }),
      entry(2, { url: 'https://www.lidl.es/p/vivo/p1002' }),
    ];

    await dispatcher.probe(
      lidlSource({ baseUrl: 'http://localhost:43090/lidl/' }),
      signal
    );

    expect(lidl[0].baseUrl).toBe('http://localhost:43090/lidl/');
    expect(lidl[0].knownProducts).toEqual([
      { externalId: '1001', path: '/p/grabado/p1001' },
      { externalId: '1002', path: '/p/vivo/p1002' },
    ]);
  });

  it('hands over none when the read fails, and still probes', async () => {
    const store = {
      rememberedProducts: async () => {
        throw new Error('connection lost');
      },
    } as unknown as SourceProbeStore;
    const { dispatcher, lidl } = build({ store });

    await expect(dispatcher.probe(lidlSource(), signal)).resolves.toBe(passed);

    expect(lidl[0].knownProducts).toEqual([]);
  });

  it('reads no stored product for another chain', async () => {
    const { dispatcher, fake, mercadona } = build();
    fake.entries = [entry(1)];

    await dispatcher.probe(
      { ...lidlSource(), adapterKey: 'mercadona-api' },
      signal
    );

    expect(mercadona).toHaveLength(1);
    expect(fake.rememberedReads).toEqual([]);
  });
});

describe('pickRememberedProducts', () => {
  const rows = [1, 2, 3, 4].map((id) => ({
    externalId: String(id),
    url: `https://www.lidl.es/p/x/p${id}`,
  }));

  it('shuffles with the draw it is given', () => {
    // Index 3 swaps with 0, then 2 with 0, then 1 with 0.
    const picked = pickRememberedProducts(rows, {
      baseUrl: 'https://www.lidl.es',
      count: 3,
      random: () => 0,
    });

    expect(picked.map((each) => each.externalId)).toEqual(['2', '3', '4']);
  });

  it('leaves out an address that yields no path', () => {
    const picked = pickRememberedProducts(
      [
        { externalId: '1', url: 'not an address' },
        { externalId: '2', url: 'https://www.lidl.es/' },
        { externalId: '3', url: '/p/x/p3' },
      ],
      { baseUrl: 'https://www.lidl.es', count: 7, random: () => 0.9999 }
    );

    expect(picked).toEqual([{ externalId: '3', path: '/p/x/p3' }]);
  });
});
