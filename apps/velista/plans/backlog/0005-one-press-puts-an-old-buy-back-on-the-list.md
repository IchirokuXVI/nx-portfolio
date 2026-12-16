# 0005 (backlog) one press puts an old buy back on the list

> **Status: backlog. Not scheduled for development.**
> Proposed on 2026-12-16 beside velista `0220` and `0221`. The owner has not decided it. When he
> says yes, it moves into `plans/` and takes the next free number there.

> Mock: `mocks/old-buys-and-line-sheet/`, board B. Needs velista `0220`.

## The problem

The owner's goal is that people use an old trip to write the next list. Today that takes a tap
on the row, a press on the plus for each unit, Save, and a tap to close. Velista `0221` removes
Save. To put back 3 cartons of milk still takes five presses: the row, the plus three times,
and the close. For the twelve things of a weekly shop that is most of the work.

## The design

1. A trip row ends with a round plus of 44 by 44. It adds the line to the list at **the amount
   bought on that trip**, or the amount asked for when nothing was bought, in the line's unit.
   With neither it adds one step. Its accessible name is "Añadir 3 de Leche a la lista".
2. **A line that is already on the list has no plus.** The row says "2 en la lista" after the
   outcome. So a second press, or the same product in two old trips, adds nothing.
3. The write is `LineStore.addQuantity` with `reportDropped: true`, from 0, as a suggested line
   is added (`addDueLine`). It is optimistic. The row says "3 en la lista" at once and stays
   where it is, and the polite region says what was added. A failure takes it back and says so
   under the add field.
4. The plus is drawn only for a reader who may decide, on a past trip, and not for a rejected
   line. During a live trip a raise changes what somebody is buying at that moment, so there it
   stays in the sheet.
5. The row is one button today, and a button cannot hold another. It becomes a container with
   the body as a button and the plus beside it, as `lib-due-line-row` is built. The numbers
   stay in the body.
6. To take it back, the person lowers the line in To buy. The row has no minus.

## Considered and not proposed

- **"Add everything from this trip"** in the head of a trip. It is faster still, but a trip
  holds what ran out that week. Most people want some of it, and to remove the rest is as much
  work as to add it. It can follow when people ask for it.
- **A stepper on each old row.** It puts two amounts on one row, the one bought then and the one
  wanted now, and it is as wide as the name.

## Verification, when it is built

A unit test for each of the points 1 to 4, and an e2e test: press the plus on two rows of an old
trip, reload, and both lines are in To buy at the amounts bought that day.
