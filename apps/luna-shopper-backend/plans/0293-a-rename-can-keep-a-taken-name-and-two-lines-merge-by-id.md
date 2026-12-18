> **PR:** [#1224](https://github.com/IchirokuXVI/nx-portfolio/pull/1224)

# 0293: a rename can keep a taken name, and two lines merge by id

> Written on 2026-12-16 for velista `0221`, the line sheet with no Save button. The owner: when
> a name is taken, "by default (in case the user already left the page or something), the line
> isn't merged. Whenever you open a sheet, you will see the merge button if there are other
> lines with the same name."
>
> Every code fact below was read on `dev` at `5f67e8d0e`.
>
> Prerequisite reading: plan `0112` in full (the rename that merges), plan `0207` section 1.3
> (the flag `named`), plan `0228` (an add that meets several lines), plan `0246` M5 and M6.

## Brief for the agent

### Objective

A client can rename a line onto a name that another line has and keep both lines. A client can
merge two lines of one list by their ids.

### Context

- `LineService.applyRename` (`core/src/app/lists/line.service.ts`) refuses a rename onto a
  taken name with `line_merge_required`, unless `confirmMerge` is true. There is no way to keep
  both, so a sheet that closed before the answer loses the name.
- **Two lines that already share a name cannot be merged today.** `applyRename` looks for a
  target only when the new name differs from the old one, so a rename to the same name changes
  nothing.
- Lines that share a name exist already. An add can make one (`newLine`, plan `0228`), and so
  can a second product with the same name. No index forbids it.
- `LineMergeService.merge` takes any two locked lines of one list. It decides nothing about
  permission.

### Target state

**The rename**

1. `UpdateLineRequest` and the body of `PATCH /v1/lines/:id` take an optional `allowSameName`.
   Only a JSON `true` counts. With it, a rename onto a taken name is written as a rename onto a
   free one: the same approval rule, the same change row, the same event, the same absorbed
   extra. It answers no `absorbedLineId`.
2. `allowSameName` beside `confirmMerge: true` is a validation error.
3. Without the flag nothing changes. Installed apps, the line page, the assistant and the back
   office still get `line_merge_required`. The rename from a basket row (plan `0113`) does not
   take the flag.
4. The name is still decided under the list lock.

**The merge**

5. `POST /v1/lines/:id/merge` with `{ "otherLineId": "<uuid>" }` answers 201 with the body of a
   confirmed rename: the line that remains, and `absorbedLineId`.
6. Under the list lock, with both rows locked, the checks run in this order, and a refusal
   writes nothing:
   - both lines exist, are on one list and are not `REJECTED`, or it is the line not found
     refusal. The same id two times is a validation error;
   - the caller may edit the content of both lines (`authorizeEdit` with a `content` edit);
   - both lines count in one unit, or `line_unit_differs`;
   - `mergeNeedsApproval`, asked with the line that is not approved as the renamed one, or
     `line_merge_needs_approval`;
   - `assertMergeFits`, or `line_merge_too_many_products`.
7. The earlier line survives (`isEarlierLine`) with the summed amount, as after a rename. It
   keeps its own name, except when it is not named and the other line is. Then it takes the
   name of the other, because that is the only one a person typed.
8. The route does not compare the names. A person chose the two lines, and the same person can
   already merge any two by a rename.
9. The events are the ones of a confirmed rename, in the same order: `line.deleted` for the
   absorbed line, `line.updated` for the survivor, and one `linesChanged` with both ids. Move
   that tail of `applyRename` into one method that both callers use.

### Scope

In: `core` (`line.service.ts`, its controller, specs), `libs/luna-shopper/contracts`, `gateway`
(the DTO, the route, its docs and specs), `openapi.json` and `wire-types.ts` through their two
targets.

Out: velista, a migration (there is none), `LineMergeService` itself, the basket rename, and
any merge of lines that exist today.

### Action boundaries

Build this plan only. Stop and ask before adding an index, a column or an error code. Open the
PR against `dev`, and do not merge it.

## 1. Verification

Against a real Postgres (`line-rename-merge.integration.spec.ts` is the model):

1. A rename with the flag onto a taken name: two lines, one `RENAMED` change, the version up by
   one, and `line.updated` alone.
2. The same rename with no flag: `line_merge_required`, and nothing written.
3. By a plain writer on an approved line: the line goes back to pending.
4. Both flags: refused, and nothing written.
5. Merge two lines of one name: the sum, both sets of products, comments, settlements and trip
   rows on the survivor, one `MERGED` change.
6. Merge with the survivor not named and the other named: the survivor has the typed name.
7. Each refusal of target 6, with both lines as they were.
8. Two merges of the same pair at the same time: one answers, the other is not found.
9. **What two lines of one name meet elsewhere.** A typed add of that name meets a line and
   makes no third one. An add with `askIfAmbiguous` still asks between two product lines. An
   open basket draws two lines with no product as one row with two entries (`rowKeyOf`), and a
   buy on that row settles both.

Run the tests of the touched projects, both generation targets, and commit their output.

## 2. Decisions

- **D1. A flag, and not a new default.** An installed app shows its question on
  `line_merge_required`. If the server stopped refusing, that app would make a second line and
  never say so.
- **D2. A route of its own for the merge.** The alternative is to make a rename to the same
  name mean "merge". A request that changes nothing today would then delete a line.
- **D3. No flag or count of equal names on the line.** It would go stale with each write to
  another line. The client holds the whole list and works it out.
- **D4. The merge carries no expected amounts.** The question shows a total, and a change in
  the seconds before the press is summed as it stands, as a confirmed rename does today.
