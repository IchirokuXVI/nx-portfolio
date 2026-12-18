> **PR:** [#1216](https://github.com/IchirokuXVI/nx-portfolio/pull/1216)

# 0294: who asked for an amount is kept

> Asked for by the owner on 2026-12-17: "who requested it will be saved from now on. It will
> also be tracked whenever someone decreases an amount from the list too". It is for the buy
> sheet of velista `0222`, which reads it through backend `0295`.
>
> **Build this plan first.** Core deletes this record each day, and no later plan can bring a
> deleted row back.
>
> Every code fact below was read on `dev` at `5f67e8d0e`.
>
> Prerequisite reading: plan `0138` sections 2, 3 and 10, plan `0203` section 1, plan `0246`
> section 3.4.

## Brief for the agent

### Objective

Core keeps, with no end date, each change that set or moved the amount of a line: who made it,
when, and the amount before and after. An increase and a decrease are kept in the same way.

### Context

- **The record is written today.** `LineChangeRecorder` writes one row of `list_line_changes`
  inside the transaction of each write. `ADDED`, `QUANTITY_CHANGED`, `RENAMED` with an amount,
  `MERGED`, `BOUGHT` and `BUY_REVERTED` fill `quantityAfter`, and the row names the person in
  `actorUserId` or `actorParticipantId`. A decrease is a `QUANTITY_CHANGED` as an increase is.
- **It is deleted after 30 days.** `ListLineChangeSweepService` runs `DELETE_STALE_CHANGES_SQL`
  with `LIST_LINE_CHANGE_RETENTION`.
- No read of a basket trusts the sweep. Each one filters on the same retention by itself
  (`WITHIN_RETENTION` and its copies in `basket-changes.sql.ts`). A kept row is thus not shown
  in any basket.
- A delete of an account already replaces its id in this table, for the zone.

### Target state

1. The sweep deletes a row older than the retention only when its `quantityAfter` is null.
   `DELETED`, `APPROVAL_CHANGED` and a `RENAMED` that moved no amount go as today.
2. The sweep finds its rows through a partial index with the same condition. The index replaces
   `ix_list_line_changes_created`. Without it the batch walks past every kept row on each tick.
3. An index on `("lineId", "createdAt", "id")`, for the read of backend `0295`, and a partial
   one on `("mergedIntoLineId")` where it is not null.
4. When the sweep passes a kept row that also holds a name, it leaves the name. It is the text
   of a line of the same list.
5. Every write that moves the amount of a line writes such a row. Read each write of
   `list_lines."quantity"` in core, and add the record where one is missing. State in the PR
   which writes were read.

### Scope

In: `list-line-change.sql.ts`, the sweep and its specs, the entity, one migration for the
indexes, and the comments of plan `0138` in the code that say every row is swept.

Out: a new table, a new column, any route, velista, and the retention of the basket reads.

### Action boundaries

Build this plan only. The migration deletes no row and changes no row. Open the PR against
`dev`, and do not merge it.

## 1. Verification

Against a real Postgres:

1. Rows of every kind, 31 days old: after a sweep, those with a `quantityAfter` remain and the
   others are gone.
2. A line raised from 2 to 5 by one person and lowered to 3 by another: two rows, each with its
   person and both amounts. The same through a basket, with a participant and with a guest.
3. A basket read, its change log and its count of unseen changes answer the same with kept rows
   of 31 days and without them.
4. `EXPLAIN` of the sweep on a table of 200,000 kept rows uses the partial index.
5. A deleted account: the kept rows hold the replacement id.

## 2. Decisions

- **D1. Keep the rows that exist. No second table.** A table of its own would hold the same
  person, time and amounts, written by the same eleven callers, and the two could disagree.
- **D2. The buys are kept too.** They say when a line was at 0, and that is where the request
  for the next trip starts (backend `0295`), and how many the line asked for before a buy on the
  list page. They are as many as the settlements, which are
  never deleted.
- **D3. No end date.** The old trips of a list have none, and a trip that loses its requester
  after a year reads as a defect.
- **D4. The first trips with a full record are the ones after the deploy**, and those of the 30
  days before it, because their rows are still there.

## 3. For the owner

The privacy policy says how long data is kept. This plan keeps "who changed an amount" for as
long as the list exists, as the buys are. Read that text before the release. This plan does not
change it.
