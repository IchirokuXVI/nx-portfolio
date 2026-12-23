import { Pipe, type PipeTransform } from '@angular/core';
import { RokuTranslatorPipe } from '@portfolio/localization/rokutranslator-angular';
import { failureText, type FailureCopy } from '@portfolio/velista/models';

/**
 * The words of a failure as a string, for a component that takes its message as one
 * (`lib-form-error`, `lib-linked-text`). Everywhere else `lib-failure-message` draws
 * the copy.
 *
 * Impure for `rokuT`'s reason, which it asks for each key.
 */
@Pipe({ name: 'failureText', pure: false })
export class FailureTextPipe implements PipeTransform {
  private readonly _rokuT = new RokuTranslatorPipe();

  transform(copy: FailureCopy): string {
    return failureText(copy, (key, args) => this._rokuT.transform(key, args));
  }
}
