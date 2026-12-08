#!/usr/bin/env bash
#
# After the rollout, so that the harvester pod carries the command: import the
# catalog audit of 2026-10-27 (backend plan 0284). It pipes changes.jsonl into
# `node audit-import.js` inside the harvester pod. The command sorts every
# change by what this cluster holds now and writes, as the harvester's actor,
# only the changes whose products still hold what the audit read: brands, then
# field edits under an `expect`, then splits, then merges. A change it does
# not write is counted, and that is the normal end of a phase, not a failure.
# No price changes. The dumps that the runner took before `helm upgrade` are
# the way back.
#
# It refuses a changes.jsonl whose sha256 is not CHANGES_SHA256 of task.env.
# It counts first, with `--count`, and refuses above MAX_BRAND, MAX_EDIT,
# MAX_SPLIT or MAX_MERGE of this environment before it changes anything. It
# then passes the same ceilings to the command, which refuses too, before any
# write and again before each phase.
#
# It refuses where the harvester deployment's pod has no `audit-import.js`:
# the rollout did not happen there. The runner then leaves the task at
# `pre-done`, and the next deploy runs this file again.
#
# Safe to run again. A change it wrote holds its `to` and counts as `already`,
# a split finds the variants it made by the marker it gave them, and a merge
# it made answers `mergedInto`. It does nothing where there is no harvester
# deployment. It prints counts only, never a product.
#
# Environment overrides:
#   NAMESPACE     kubernetes namespace (default: luna-shopper)
#   AUDIT_IMPORT  command that runs audit-import.js of the harvester
#
# The override is for a rehearsal against a local stack. Run it only on
# databases that you made for the rehearsal. The command's environment must
# hold NATS_URL and HARVESTER_ACTOR_ID:
#   ENVIRONMENT=staging \
#     AUDIT_IMPORT='node dist/apps/luna-shopper-backend-harvester/audit-import.js' \
#     bash post.sh

set -euo pipefail
shopt -s inherit_errexit

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
NAMESPACE="${NAMESPACE:-luna-shopper}"
SVC=luna-shopper-backend-harvester
FILE="$HERE/changes.jsonl"

# What a command wrote to stderr is kept aside and never read as its answer.
ERR="$(mktemp)"
trap 'rm -f "$ERR"' EXIT

CHANGES_SHA256=''
MAX_BRAND_STAGING=''
MAX_BRAND_PRODUCTION=''
MAX_EDIT_STAGING=''
MAX_EDIT_PRODUCTION=''
MAX_SPLIT_STAGING=''
MAX_SPLIT_PRODUCTION=''
MAX_MERGE_STAGING=''
MAX_MERGE_PRODUCTION=''
# shellcheck disable=SC1091
. "$HERE/task.env"
case "${ENVIRONMENT:-}" in
  staging) suffix=STAGING ;;
  production) suffix=PRODUCTION ;;
  *)
    echo "  cannot tell which environment this is: ENVIRONMENT is '${ENVIRONMENT:-}'" >&2
    exit 1
    ;;
esac

if [ ! -f "$FILE" ]; then
  echo "  there is no changes.jsonl beside task.env, and nothing was changed" >&2
  exit 1
fi
expected="${CHANGES_SHA256%$'\r'}"
actual="$(sha256sum "$FILE" | cut -d' ' -f1)"
if [ -z "$expected" ] || [ "$actual" != "$expected" ]; then
  echo "  changes.jsonl has the sha256 $actual, and task.env states '$expected'." >&2
  echo "  Nothing was changed." >&2
  exit 1
fi

ceiling_of() {
  local field="MAX_${1}_${suffix}" value
  value="${!field}"
  value="${value%$'\r'}"
  case "$value" in '' | *[!0-9]*)
    echo "  task.env states no ceiling for $ENVIRONMENT: $field is '$value', which is not a number" >&2
    return 1
    ;;
  esac
  printf '%s' "$value"
}
if ! max_brand="$(ceiling_of BRAND)"; then exit 1; fi
if ! max_edit="$(ceiling_of EDIT)"; then exit 1; fi
if ! max_split="$(ceiling_of SPLIT)"; then exit 1; fi
if ! max_merge="$(ceiling_of MERGE)"; then exit 1; fi

# Prints the command that runs audit-import.js in the harvester, or `absent`
# when there is no harvester deployment. A pod without the file is a refusal.
command_for() {
  local deploy answer
  if [ -n "${AUDIT_IMPORT:-}" ]; then
    printf '%s' "$AUDIT_IMPORT"
    return 0
  fi
  # A missing kubectl answers "command not found", which would read as no
  # deployment below.
  if ! command -v kubectl > /dev/null 2>&1; then
    echo "  kubectl is not on the PATH, so the cluster cannot be read" >&2
    return 1
  fi
  deploy="deploy/$SVC"
  if ! kubectl -n "$NAMESPACE" get "$deploy" -o name > /dev/null 2> "$ERR"; then
    answer="$(cat "$ERR")"
    case "$answer" in *NotFound* | *'not found'*)
      printf 'absent'
      return 0
      ;;
    esac
    # The runner writes `done` after an exit 0, and `done` is final. A cluster
    # that could not be read must never be recorded as imported.
    echo "  cannot look up $deploy: $answer" >&2
    return 1
  fi
  local run="kubectl -n $NAMESPACE exec $deploy -c $SVC --"
  # shellcheck disable=SC2086
  if ! $run test -f audit-import.js 2> "$ERR"; then
    echo "  the harvester pod runs no audit-import.js, so the rollout of this release" >&2
    echo "  did not happen there. Nothing was changed. Deploy again to finish this task. $(cat "$ERR")" >&2
    return 1
  fi
  # -i, so that the change file reaches the command on stdin.
  printf 'kubectl -n %s exec -i %s -c %s -- node audit-import.js' "$NAMESPACE" "$deploy" "$SVC"
}

# Prints the number on the line `<phase> <class> <n>` of a run's output.
count_of() {
  printf '%s\n' "$3" | tr -d '\r' | sed -n "s/^$1 $2 \\([0-9][0-9]*\\)\$/\\1/p" | tail -n 1
}

if ! cmd="$(command_for)"; then exit 1; fi
if [ "$cmd" = absent ]; then
  echo "  no harvester deployment, so nothing to import"
  exit 0
fi

# shellcheck disable=SC2086
if ! out="$($cmd --count < "$FILE" 2> "$ERR")"; then
  echo "  the count failed, and nothing was changed: $(cat "$ERR") $out" >&2
  exit 1
fi
brand="$(count_of brand apply "$out")"
edit="$(count_of edit apply "$out")"
split="$(count_of split apply "$out")"
merge="$(count_of merge apply "$out")"
if [ -z "$brand" ] || [ -z "$edit" ] || [ -z "$split" ] || [ -z "$merge" ]; then
  echo "  the count printed no number for every phase" >&2
  exit 1
fi
# Every line is `<phase> <class> <n>`: counts, never a product.
printf '%s\n' "$out" | tr -d '\r' | grep -E '^[a-z]+ [a-z]+ [0-9]+$' | sed 's/^/    /'

refused=0
if [ "$brand" -gt "$max_brand" ]; then
  echo "  $brand brands to apply, above the ceiling of $max_brand." >&2
  refused=1
fi
if [ "$edit" -gt "$max_edit" ]; then
  echo "  $edit edits to apply, above the ceiling of $max_edit." >&2
  refused=1
fi
if [ "$split" -gt "$max_split" ]; then
  echo "  $split splits to apply, above the ceiling of $max_split." >&2
  refused=1
fi
if [ "$merge" -gt "$max_merge" ]; then
  echo "  $merge merges to apply, above the ceiling of $max_merge." >&2
  refused=1
fi
if [ "$refused" -ne 0 ]; then
  echo "  Nothing was changed." >&2
  exit 1
fi
if [ "$brand" -eq 0 ] && [ "$edit" -eq 0 ] && [ "$split" -eq 0 ] && [ "$merge" -eq 0 ]; then
  echo "  every change of the audit is written or counted already, so nothing to import"
  exit 0
fi

echo "  importing $brand brands, $edit edits, $split splits and $merge merges"
# shellcheck disable=SC2086
if ! out="$($cmd --max-brand "$max_brand" --max-edit "$max_edit" --max-split "$max_split" --max-merge "$max_merge" < "$FILE" 2> "$ERR")"; then
  printf '%s\n' "$out" | tr -d '\r' | grep -E '^[a-z]+ [a-z]+( [a-z_]+)? [0-9]+$' | sed 's/^/    /'
  echo "  the run failed: $(cat "$ERR")" >&2
  echo "  Each batch is one catalog transaction, so what was written before the failure" >&2
  echo "  stays and the rest does not. The next deploy runs this file again and finishes." >&2
  exit 1
fi
printf '%s\n' "$out" | tr -d '\r' | grep -E '^[a-z]+ [a-z]+( [a-z_]+)? [0-9]+$' | sed 's/^/    /'

# Counted again for the record.
# shellcheck disable=SC2086
if out="$($cmd --count < "$FILE" 2> "$ERR")"; then
  echo "  after the run: brand=$(count_of brand apply "$out") edit=$(count_of edit apply "$out") split=$(count_of split apply "$out") merge=$(count_of merge apply "$out") still to apply"
fi
