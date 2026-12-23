> **PR:** [#1240](https://github.com/IchirokuXVI/nx-portfolio/pull/1240)

# 0077 A root category says what the lists lose

> Ordered by the owner on 2026-12-22. Asked what happens to the lines of shopping lists when
> an operator deletes a root category, he said: "the root delete just warning the user".
>
> The backend half is in backend plan `0297`, decision D8. That plan lets a line of a shopping
> list store the id of a root category.
>
> Prerequisite reading: backend `0297` (D6 and D8), admin `0036` (the tree and its refusals),
> `0043` (the Categories tab) and `0053` (the record page).

## Why

A line with no product stores the id of a root category. The line is in core and the category is
in catalog, so no foreign key joins them. When the root goes, or goes inside another category,
the app cannot name the id and the line reads "Unknown category". Backend `0297` D6 covers a
root that a plan takes away. It does not cover an operator who does it by hand in this app.

## Target state

1. **Before any category is deleted, and before a root is put inside another category, the app
   reads how many lines have it**, from `GET /v1/admin/catalog/categories/{id}/usage`. The answer is a count and nothing
   about a line.
2. **A delete says it inside the question that a delete already asks**, on the Categories tab
   and on the category's own page. The question keeps its heading, its body and its buttons.
3. **A move asks first**, because a save asks nothing today. It uses the same dialog as every
   other question, with "Put this category inside another?", "Move it" and "Cancel". Save sends
   nothing before the answer. A no keeps the form as it was.
4. **With no such line, both go as they do today.** A delete asks its usual question and a move
   asks none.
5. **When the count cannot be read, the same place says so**, and the operator may still go on.
6. **No refusal is added.** The routes that delete and move a category are unchanged, and the
   lines of shopping lists never stop either one. Catalog keeps the refusals it had, and the
   operator meets them after the warning. A delete is refused with 409 `category_in_use` in
   three cases: the category holds other categories, it holds products, or a section of a shop
   covers it. A section of a chain, the older kind, does not refuse. A category that is already
   gone answers 404 `category_not_found`.
7. **A category inside another says it on a delete, and nothing on a move** (changed on
   2026-12-22 after a review; the first build counted a root only). A line takes the id of a
   root only, but a root that is moved inside another keeps its id, and so do its lines. They
   read "Unknown category" from the move on, and a move back to the top level repairs them.
   The delete is what makes it final, so it says the number again, with the same words in the
   same question. A move of a category that is inside another counts nothing, because its lines
   have no name to lose. Nor does a change of a root that leaves it a root.

The words, in `catalog.categories.lines`:

- One: "1 line of a shopping list has this category. It will read "Unknown category"."
- More: "12 lines of shopping lists have this category. They will read "Unknown category"."
- Not read: "We could not find out how many lines of shopping lists have this category. Each one
  that does will read "Unknown category"."

## How it is built

- `ResourceDescriptor.warnings` is a new optional factory. It answers `beforeDelete` and
  `beforeSave`, and each gives a sentence or `null`. The record page asks the first one before
  its delete question, and the record view asks the second one before it sends a change.
  `CATEGORIES` is the only descriptor that states it.
- The Categories tab draws its own list, so it asks the same function itself. The generic list
  page does not ask it, and no resource that states a warning uses that page.
- `RecordStore.submit` takes an optional question. The store is already busy while it is asked,
  so the change that was asked about is the change that is sent.
- `CATEGORY_USAGE_SERVICE` is the token, with `CategoryUsageMemory` as its default and
  `CategoryUsageApi` bound in `app-providers.ts`. Its type is the generated wire type.

## Verification

- `categories.spec.ts`: the delete from the tree and from the page, and the move, each with
  lines, with none and with a count that failed. A no sends nothing. A root that was moved
  inside another says its lines on a delete, and a category inside another with no line asks
  what it always asked. A move of a category inside another, and a change that is not a move,
  count nothing. Leaving the page while the question is up sends nothing.
- `category-usage-api.spec.ts`: the address, the answer and the error.
- No browser walk was done.

## Decisions

- **The number is of lines with no product.** A line with a product hides the category it stores
  and never reads "Unknown category". A deleted line is not counted either. A line at zero and a
  rejected line are counted, because both are still on their list.
- **The count is read when the operator presses, and not again on the yes.** A line that takes
  the category in between is not in the number.
- **The decisions file and the curation tools do not warn.** They write no category tree.
