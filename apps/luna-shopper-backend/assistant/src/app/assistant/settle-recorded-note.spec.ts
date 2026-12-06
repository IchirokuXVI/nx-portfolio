import { SettlementOutcome } from '@portfolio/luna-shopper/contracts';
import { recordedNoteOf } from './tools';

/**
 * The sentence a `settle_lines` result carries when the gateway rounded a
 * weighed buy up to whole packs (plan 0259, section 2.4).
 */
describe('recordedNoteOf (plan 0259)', () => {
  const settled = (
    quantity: number,
    paidFor: number,
    unit: 'UNIT' | 'GRAM' | 'MILLILITER' = 'GRAM'
  ) => ({ quantity, paidFor, unit, outcome: SettlementOutcome.BOUGHT });

  it('names the amount recorded and the packs when it differs from the ask', () => {
    expect(recordedNoteOf(1000, settled(1500, 750))).toEqual({
      recorded: 'recorded 1500 g, 2 packs of 750 g',
    });
    expect(recordedNoteOf(300, settled(750, 750))).toEqual({
      recorded: 'recorded 750 g, 1 pack of 750 g',
    });
    expect(recordedNoteOf(1000, settled(1500, 1500, 'MILLILITER'))).toEqual({
      recorded: 'recorded 1500 ml, 1 pack of 1500 ml',
    });
  });

  it('says nothing when the amount recorded is the one asked for', () => {
    expect(recordedNoteOf(1500, settled(1500, 750))).toEqual({});
    expect(recordedNoteOf(750, settled(750, 1000))).toEqual({});
  });

  it('says nothing for a count, a close, or a settle that asked no amount', () => {
    expect(recordedNoteOf(2, settled(3, 1, 'UNIT'))).toEqual({});
    expect(
      recordedNoteOf(1000, {
        ...settled(0, 1000),
        outcome: SettlementOutcome.NOT_AVAILABLE,
      })
    ).toEqual({});
    expect(recordedNoteOf(undefined, settled(1500, 750))).toEqual({});
  });
});
