import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { RokuTranslatorTestingModule } from '@portfolio/localization/rokutranslator-angular';
import type { PieceFieldVm } from '@portfolio/velista/models';
import en from '../../../assets/i18n/en.json';
import es from '../../../assets/i18n/es.json';
import { PieceField } from './piece-field';
import { PieceQuestionLine } from './piece-question';
import { QuantityStepper } from './quantity-stepper';

/** The question of a row and the field that answers it (velista `0227`). */
const FIELD: PieceFieldVm = {
  unit: 'GRAM',
  of: 'piece',
  value: 0,
  price: null,
  noPrice: true,
};

async function field(vm: Partial<PieceFieldVm> = {}, variant = 'sheet') {
  TestBed.resetTestingModule();
  await TestBed.configureTestingModule({
    imports: [PieceField, RokuTranslatorTestingModule.forTesting()],
  }).compileComponents();
  const fixture = TestBed.createComponent(PieceField);
  fixture.componentRef.setInput('field', { ...FIELD, ...vm });
  fixture.componentRef.setInput('name', 'Ham');
  fixture.componentRef.setInput('variant', variant);
  fixture.detectChanges();
  await fixture.whenStable();
  return fixture;
}

describe('PieceField', () => {
  it('labels the stepper, says "No price", and reads grams from 0 with no trash', async () => {
    const fixture = await field();
    const host = fixture.nativeElement as HTMLElement;
    const stepper = fixture.debugElement.query(By.directive(QuantityStepper))
      .componentInstance as QuantityStepper;

    expect(host.querySelector('.label')?.textContent).toBe(
      'line.estimate.label.piece.GRAM'
    );
    expect(host.querySelector('.price')?.textContent).toBe('list.row.noPrice');
    expect(stepper.unit()).toBe('GRAM');
    expect(stepper.value()).toBe(0);
    expect(stepper.trashAtZero()).toBe(false);
    expect(stepper.variant()).toBe('sheet');
  });

  it('draws the price in place of "No price", and hands each step up', async () => {
    const fixture = await field({
      value: 125,
      noPrice: false,
      price: '≈ 3,73 €',
    });
    const steps: unknown[] = [];
    fixture.componentInstance.stepped.subscribe((step) => steps.push(step));

    expect(
      (fixture.nativeElement as HTMLElement).querySelector('.price')
        ?.textContent
    ).toBe('≈ 3,73 €');
    const step = { from: 125, to: 150, repeat: false };
    fixture.debugElement
      .query(By.directive(QuantityStepper))
      .triggerEventHandler('stepped', step);
    expect(steps).toEqual([step]);
  });

  it('puts the caret in the field', async () => {
    const fixture = await field();
    document.body.appendChild(fixture.nativeElement);
    fixture.componentInstance.focusField();

    expect(document.activeElement?.getAttribute('role')).toBe('spinbutton');
    fixture.nativeElement.remove();
  });
});

describe('PieceQuestionLine', () => {
  it('is one button named by its words and the row, and stops at itself', async () => {
    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      imports: [PieceQuestionLine, RokuTranslatorTestingModule.forTesting()],
    }).compileComponents();
    const fixture = TestBed.createComponent(PieceQuestionLine);
    fixture.componentRef.setInput('question', { unit: 'GRAM', of: 'pack' });
    fixture.componentRef.setInput('name', 'Eggs');
    fixture.detectChanges();
    const pressed = jest.fn();
    const around = jest.fn();
    fixture.componentInstance.pressed.subscribe(pressed);
    (fixture.nativeElement as HTMLElement).addEventListener('click', around);
    const button = fixture.nativeElement.querySelector(
      'button'
    ) as HTMLButtonElement;

    expect(button.getAttribute('aria-label')).toBe(
      'line.estimate.question.pack.GRAM Eggs'
    );
    button.click();
    expect(pressed).toHaveBeenCalledTimes(1);
    expect(around).not.toHaveBeenCalled();
  });
});

it('has the words of every question and label in both languages', () => {
  for (const table of [en, es]) {
    for (const form of ['question', 'label'] as const) {
      for (const of of ['piece', 'pack'] as const) {
        for (const unit of ['GRAM', 'MILLILITER'] as const) {
          expect(table.line.estimate[form][of][unit]).toEqual(
            expect.any(String)
          );
        }
      }
    }
  }
});
