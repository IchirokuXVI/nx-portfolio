import { Injectable } from '@angular/core';

/**
 * The row the shopper asked for from a sheet over the page (velista `0226`, target
 * 20). Provided by the basket page, so the row sheet in its outlet and the page
 * reach one holder. The page takes it when the sheet has gone, because a sheet gives
 * focus back as it closes and that would scroll the page after the jump.
 */
@Injectable()
export class RowJump {
  private _rowKey: string | null = null;

  ask(rowKey: string): void {
    this._rowKey = rowKey;
  }

  /** The row that was asked for, once. */
  take(): string | null {
    const rowKey = this._rowKey;
    this._rowKey = null;
    return rowKey;
  }
}
