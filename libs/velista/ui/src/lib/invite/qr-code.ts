import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  signal,
} from '@angular/core';
import type qrcodeGenerator from 'qrcode-generator';

/** The encoder `qrcode-generator` exports: a factory of one code per text. */
export type QrFactory = typeof qrcodeGenerator;

/** One code as the template draws it: a square of modules and one path of the dark ones. */
export interface QrDrawing {
  /** The side of the square in modules, the quiet zone included. */
  readonly size: number;
  /** One `M x y h1 v1 h-1 z` square per dark module. */
  readonly path: string;
}

/**
 * The empty modules around a code, on each side. Four is the standard's quiet zone; a
 * camera finds the finder squares much faster with it, and the tile's white padding
 * alone was not enough on a dark Night page.
 */
const QUIET_ZONE = 4;

/**
 * Draw a text as a QR code, error correction M (15% of the code may be lost).
 *
 * A pure function of the encoder and the text, so a spec can draw the same address
 * with the same encoder and compare: that is the proof that the picture holds exactly
 * the address "Send the link" shares (velista `0215`, spec 5).
 */
export function drawQr(factory: QrFactory, text: string): QrDrawing {
  const code = factory(0, 'M');
  code.addData(text, 'Byte');
  code.make();

  const count = code.getModuleCount();
  const squares: string[] = [];
  for (let row = 0; row < count; row += 1) {
    for (let col = 0; col < count; col += 1) {
      if (code.isDark(row, col)) {
        squares.push(`M${col + QUIET_ZONE} ${row + QUIET_ZONE}h1v1h-1z`);
      }
    }
  }

  return { size: count + QUIET_ZONE * 2, path: squares.join('') };
}

/**
 * The encoder, loaded the first time a code is drawn.
 *
 * A dynamic import, so `qrcode-generator` is a chunk of its own that the invite sheet
 * fetches and the app never does (velista `0215`, Scope). One promise for the life of
 * the document: the second sheet opened draws at once.
 */
let encoder: Promise<QrFactory> | null = null;

export function loadQrEncoder(): Promise<QrFactory> {
  encoder ??= import('qrcode-generator').then(
    (module) =>
      (module as unknown as { default?: QrFactory }).default ??
      (module as unknown as QrFactory)
  );
  return encoder;
}

/**
 * A QR code of one text, drawn as SVG on a white tile (velista `0215`, frames 6 and 7).
 *
 * Generated markup rather than an icon, so it is bound into an `svg` element of this
 * template and never inlined as a string. The tile is white in Day and in Night
 * (`--app-qr-tile-bg`), because a camera reads dark on light. Nothing here saves or
 * shares the picture.
 */
@Component({
  selector: 'lib-qr-code',
  template: `
    <div class="tile">
      @if (drawing(); as code) {
        <svg
          [attr.aria-label]="label()"
          [attr.viewBox]="'0 0 ' + code.size + ' ' + code.size"
          class="code"
          role="img"
          shape-rendering="crispEdges"
        >
          <path [attr.d]="code.path" class="modules" />
        </svg>
      }
    </div>
  `,
  styleUrl: './qr-code.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class QrCode {
  /** What the code holds: the whole address, exactly as it is shared. */
  readonly text = input.required<string>();
  /** The picture's accessible name. */
  readonly label = input.required<string>();

  private readonly _encoder = signal<QrFactory | null>(null);

  readonly drawing = computed<QrDrawing | null>(() => {
    const factory = this._encoder();
    const text = this.text();
    return factory === null || text === '' ? null : drawQr(factory, text);
  });

  constructor() {
    void loadQrEncoder().then(
      (factory) => this._encoder.set(factory),
      () => undefined
    );
  }
}
