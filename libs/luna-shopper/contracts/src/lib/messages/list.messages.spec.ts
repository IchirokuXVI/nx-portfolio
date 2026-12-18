import {
  CommentTranscription,
  LineApprovalStatus,
  LineStatus,
  ListPermission,
  SettlementOutcome,
} from '../enums/list.enums';
import { RealtimeEvent } from '../events/realtime.events';
import {
  baseContentType,
  COMMENT_PATTERNS,
  continuesPurchaseSession,
  LINE_BATCH_MAX_ITEMS,
  LINE_PATTERNS,
  LINE_QUANTITY_MAX,
  LINE_QUANTITY_MIN,
  LIST_PATTERNS,
  PURCHASE_SESSION_GAP_MS,
  VOICE_COMMENT_CONTENT_TYPES,
} from './list.messages';

describe('list contracts', () => {
  it('pins the enum wire values', () => {
    expect(ListPermission.READ).toBe('READ');
    expect(ListPermission.WRITE).toBe('WRITE');
    expect(ListPermission.DECIDE).toBe('DECIDE');
    expect(ListPermission.MANAGE).toBe('MANAGE');
    expect(LineApprovalStatus.APPROVED).toBe('APPROVED');
    expect(LineApprovalStatus.REJECTED).toBe('REJECTED');
    expect(LineStatus.READY).toBe('READY');
    expect(LineStatus.NOT_AVAILABLE).toBe('NOT_AVAILABLE');
    expect(SettlementOutcome.BOUGHT).toBe('BOUGHT');
    expect(SettlementOutcome.NOT_AVAILABLE).toBe('NOT_AVAILABLE');
  });

  it('pins the message subjects', () => {
    expect(LIST_PATTERNS.create).toBe('list.create');
    expect(LIST_PATTERNS.setAccess).toBe('list.setAccess');
    expect(LIST_PATTERNS.getAccess).toBe('list.getAccess');
    expect(LINE_PATTERNS.add).toBe('line.add');
    expect(LINE_PATTERNS.addMany).toBe('line.addMany');
    expect(LINE_PATTERNS.merge).toBe('line.merge');
    expect(LINE_PATTERNS.addQuantity).toBe('line.addQuantity');
    expect(LINE_PATTERNS.settle).toBe('line.settle');
    expect(LINE_PATTERNS.settlements).toBe('line.settlements');
    expect(LINE_PATTERNS.itemSettlements).toBe('line.itemSettlements');
    expect(LINE_PATTERNS.reorder).toBe('line.reorder');
    expect(COMMENT_PATTERNS.add).toBe('comment.add');
    expect(COMMENT_PATTERNS.addVoice).toBe('comment.addVoice');
    expect(COMMENT_PATTERNS.getAudio).toBe('comment.getAudio');
    expect(COMMENT_PATTERNS.setTranscription).toBe('comment.setTranscription');
  });

  it('pins the quantity bounds, which the gateway DTOs and core now share', () => {
    // Plan 0040, section 3.5: the ceiling used to exist at exactly one layer, and
    // a delta is computed inside core, so core is now the only place that can
    // check the result. Two files stating the same number is how they disagree.
    // Zero since plan 0047: a line at zero is stocked rather than deleted, and
    // it is where the reel on the list page puts one.
    expect(LINE_QUANTITY_MIN).toBe(0);
    expect(LINE_QUANTITY_MAX).toBe(99999);
    expect(LINE_BATCH_MAX_ITEMS).toBe(50);
  });

  it('pins the realtime event subjects', () => {
    expect(RealtimeEvent.ListCreated).toBe('list.created');
    expect(RealtimeEvent.ListMyAccessChanged).toBe('list.myAccessChanged');
    expect(RealtimeEvent.LineAdded).toBe('line.added');
    expect(RealtimeEvent.LineSettled).toBe('line.settled');
    expect(RealtimeEvent.CommentAdded).toBe('comment.added');
    expect(RealtimeEvent.CommentUpdated).toBe('comment.updated');
  });

  it('pins the transcription states, which are drawn differently', () => {
    // PENDING and FAILED look the same on screen for about three seconds and
    // completely different after a minute (plan 0045, section 4.2), so a client
    // has to be able to tell them apart from the value alone.
    expect(CommentTranscription.PENDING).toBe('PENDING');
    expect(CommentTranscription.READY).toBe('READY');
    expect(CommentTranscription.FAILED).toBe('FAILED');
    expect(CommentTranscription.UNAVAILABLE).toBe('UNAVAILABLE');
  });

  it('accepts what browsers actually record in', () => {
    // Chrome gives WebM/Opus and will not negotiate Ogg, Firefox gives Ogg/Opus,
    // Safari gives MP4/AAC. Losing any one of the three loses a whole browser.
    expect(VOICE_COMMENT_CONTENT_TYPES).toContain('audio/webm');
    expect(VOICE_COMMENT_CONTENT_TYPES).toContain('audio/ogg');
    expect(VOICE_COMMENT_CONTENT_TYPES).toContain('audio/mp4');
  });

  it('strips parameters before matching a content type', () => {
    // What a browser puts on the part is the negotiated type with its codec, and
    // matching that string against the list would refuse every real recording.
    expect(baseContentType('audio/webm;codecs=opus')).toBe('audio/webm');
    expect(baseContentType('AUDIO/OGG; codecs="opus"')).toBe('audio/ogg');
    expect(baseContentType('audio/mp4')).toBe('audio/mp4');
  });

  describe('the session a purchase belongs to (plan 0134, section 7)', () => {
    const at = (ms: number) => new Date(Date.UTC(2026, 0, 10, 10) + ms);

    it('is six hours of elapsed time', () => {
      expect(PURCHASE_SESSION_GAP_MS).toBe(6 * 60 * 60 * 1000);
    });

    it('continues on a shorter silence and on exactly the gap', () => {
      expect(continuesPurchaseSession(at(0), at(1000))).toBe(true);
      expect(continuesPurchaseSession(at(0), at(PURCHASE_SESSION_GAP_MS))).toBe(
        true
      );
    });

    it('ends on a silence one millisecond longer', () => {
      expect(
        continuesPurchaseSession(at(0), at(PURCHASE_SESSION_GAP_MS + 1))
      ).toBe(false);
    });

    it('is elapsed time, so a shop across midnight stays one session', () => {
      const before = new Date('2026-01-10T22:30:00.000Z');
      const after = new Date('2026-01-11T01:30:00.000Z');

      expect(continuesPurchaseSession(before, after)).toBe(true);
    });
  });
});
