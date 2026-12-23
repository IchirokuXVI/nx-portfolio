import { inject } from '@angular/core';
import { Router } from '@angular/router';

const KEY = 'pieceAsked';

/**
 * The navigation state of a sheet that a row's "How much does one weigh?" opens
 * (velista `0227`, target state 5). State and not a query parameter: the URL names the
 * same sheet either way, and a reload or a shared link must not take the caret.
 */
export const PIECE_ASKED_STATE: Readonly<Record<string, unknown>> = {
  [KEY]: true,
};

/**
 * Whether the navigation that is creating this component came from that question.
 * Call in an injection context, as the component is made.
 */
export function openedByPieceQuestion(): boolean {
  return inject(Router).currentNavigation?.()?.extras.state?.[KEY] === true;
}
