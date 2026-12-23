import {
  type AfterContentChecked,
  Directive,
  ElementRef,
  inject,
} from '@angular/core';

/**
 * The keyboard of a group of radio rows where a press picks, writes and closes.
 *
 * The browser checks a radio as an arrow key reaches it, and checking a row here
 * saves it. So the arrows, Home and End move only the focus, and Enter picks. Space
 * is left to the browser, which clicks the focused radio as a finger would.
 *
 * The group is one tab stop: the radio that has the focus, else the checked one, else
 * the first. It is written as `tabindex` and not left to the browser, so that the
 * focus trap of `SheetShell` sees the same stop.
 */
@Directive({
  selector: '[libChoiceKeys]',
  host: {
    '(keydown)': 'onKeydown($event)',
    '(focusin)': 'syncTabStop()',
    '(focusout)': 'syncTabStop()',
  },
})
export class ChoiceKeys implements AfterContentChecked {
  private readonly _host =
    inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;

  /** The rows and the checked one come from bindings, so each render may move it. */
  ngAfterContentChecked(): void {
    this.syncTabStop();
  }

  onKeydown(event: KeyboardEvent): void {
    // Alt and an arrow is the browser's own back and forward.
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
      return;
    }

    const radios = this._radios().filter((radio) => !radio.disabled);
    const at = radios.findIndex((radio) => radio === event.target);
    if (at < 0) {
      return;
    }

    let to: number;
    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowRight':
        to = (at + 1) % radios.length;
        break;
      case 'ArrowUp':
      case 'ArrowLeft':
        to = (at - 1 + radios.length) % radios.length;
        break;
      case 'Home':
        to = 0;
        break;
      case 'End':
        to = radios.length - 1;
        break;
      case 'Enter':
        event.preventDefault();
        // A held key is one press.
        if (!event.repeat) {
          radios[at].click();
        }
        return;
      default:
        return;
    }

    event.preventDefault();
    radios[to].focus();
  }

  syncTabStop(): void {
    const radios = this._radios();
    const active = this._host.ownerDocument.activeElement;
    const stop =
      radios.find((radio) => radio === active) ??
      radios.find((radio) => radio.checked) ??
      radios[0];
    for (const radio of radios) {
      radio.tabIndex = radio === stop ? 0 : -1;
    }
  }

  private _radios(): HTMLInputElement[] {
    return Array.from(
      this._host.querySelectorAll<HTMLInputElement>('input[type="radio"]')
    );
  }
}
