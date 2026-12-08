#!/usr/bin/env bash
#
# What this task expects of the data (backend plan 0284, section 4): the
# change file that review read, and at most MAX_<PHASE>_<ENVIRONMENT> changes
# of class `apply` in each phase (brand, edit, split, merge). It only reads:
# `node audit-import.js --count` inside the harvester pod reads every product
# of the file from catalog and prints one count per phase and class.
#
# It exits 0 when the data is what the task was written for, and prints the
# reason and exits 1 when it is not. It passes where there is nothing to
# change: no harvester deployment, or no `apply` in any phase. The second is
# also how the task finds its own earlier run, because a change it wrote holds
# its `to` and counts as `already`.
#
# It refuses a changes.jsonl whose sha256 is not CHANGES_SHA256 of task.env,
# wherever it runs, so a file edited after review never runs.
#
# It passes where the pod does not have `audit-import.js` yet. This file runs
# before `helm upgrade`, and the release that carries the task is the one
# that adds the command. A check that asked for it would refuse the deploy
# that brings it. post.sh runs after the rollout, counts again, and refuses
# above the ceilings.
#
# Anything it cannot read is a refusal: a ceiling that is not a number, a
# deployment that cannot be looked up, a command that fails or prints no
# count. It prints counts only: the Actions logs are public, and the file
# names products.
#
# Environment overrides:
#   NAMESPACE     kubernetes namespace (default: luna-shopper)
#   AUDIT_IMPORT  command that runs audit-import.js of the harvester
#
# The override is for a rehearsal against a local stack. The command gets the
# arguments appended and the change file on stdin, and its environment must
# hold NATS_URL and HARVESTER_ACTOR_ID, with a catalog on that NATS that knows
# the actor as a service:
#   ENVIRONMENT=staging \
#     AUDIT_IMPORT='node dist/apps/luna-shopper-backend-harvester/audit-import.js' \
#     bash check.sh

set -euo pipefail
shopt -s inherit_errexit

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TASK_NAME="${TASK_NAME:-$(basename "$HERE")}"
NAMESPACE="${NAMESPACE:-luna-shopper}"
NUMBER="${TASK_NAME%%-*}"
SVC=luna-shopper-backend-harvester
FILE="$HERE/changes.jsonl"

# What a command wrote to stderr is kept aside and never read as its answer. It
# is printed only when the command fails.
ERR="$(mktemp)"
trap 'rm -f "$ERR"' EXIT

# Cleared first, so that a variable of the caller's shell cannot stand in for a
# value that task.env does not state.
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
    echo "$NUMBER cannot tell which environment this is: ENVIRONMENT is '${ENVIRONMENT:-}'"
    exit 1
    ;;
esac

# The file is the one review read, or nothing runs.
if [ ! -f "$FILE" ]; then
  echo "$NUMBER has no changes.jsonl beside its task.env"
  exit 1
fi
expected="${CHANGES_SHA256%$'\r'}"
actual="$(sha256sum "$FILE" | cut -d' ' -f1)"
if [ -z "$expected" ] || [ "$actual" != "$expected" ]; then
  echo "$NUMBER refuses changes.jsonl: its sha256 is $actual, and task.env states '$expected'"
  exit 1
fi

# Prints the ceiling task.env states for one phase in this environment.
ceiling_of() {
  local field="MAX_${1}_${suffix}" value
  value="${!field}"
  # A checkout with CRLF line endings leaves a carriage return on the value.
  value="${value%$'\r'}"
  case "$value" in '' | *[!0-9]*)
    echo "$NUMBER states no ceiling: $field is '$value', which is not a number" >&2
    return 1
    ;;
  esac
  printf '%s' "$value"
}
if ! max_brand="$(ceiling_of BRAND)"; then exit 1; fi
if ! max_edit="$(ceiling_of EDIT)"; then exit 1; fi
if ! max_split="$(ceiling_of SPLIT)"; then exit 1; fi
if ! max_merge="$(ceiling_of MERGE)"; then exit 1; fi

# Prints the command that runs audit-import.js in the harvester, `absent` when
# there is no harvester deployment, or `old` when its pod has no such file.
command_for() {
  local deploy answer
  if [ -n "${AUDIT_IMPORT:-}" ]; then
    printf '%s' "$AUDIT_IMPORT"
    return 0
  fi
  # A missing kubectl answers "command not found", which would read as no
  # deployment below.
  if ! command -v kubectl > /dev/null 2>&1; then
    echo "$NUMBER cannot read the cluster: kubectl is not on the PATH" >&2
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
    echo "$NUMBER cannot look up $deploy: $answer" >&2
    return 1
  fi
  local run="kubectl -n $NAMESPACE exec $deploy -c $SVC --"
  # shellcheck disable=SC2086
  if ! $run test -f audit-import.js 2> "$ERR"; then
    answer="$(cat "$ERR")"
    # `test` answered no, which kubectl reports as exit code 1. Anything else
    # is a pod that could not be reached.
    case "$answer" in '' | *'exit code 1'*)
      printf 'old'
      return 0
      ;;
    esac
    echo "$NUMBER cannot read the harvester pod: $answer" >&2
    return 1
  fi
  # -i, so that the change file reaches the command on stdin.
  printf 'kubectl -n %s exec -i %s -c %s -- node audit-import.js' "$NAMESPACE" "$deploy" "$SVC"
}

# Prints the number on the line `<phase> <class> <n>` of the command's output.
count_of() {
  printf '%s\n' "$3" | tr -d '\r' | sed -n "s/^$1 $2 \\([0-9][0-9]*\\)\$/\\1/p" | tail -n 1
}

if ! cmd="$(command_for)"; then exit 1; fi
case "$cmd" in
  absent)
    echo "$NUMBER has nothing to change: there is no harvester deployment"
    exit 0
    ;;
  old)
    echo "$NUMBER would import the catalog audit (at most $max_brand brands, $max_edit edits, $max_split splits, $max_merge merges). The harvester pod runs no audit-import.js before this release, and post.sh counts after the rollout"
    exit 0
    ;;
esac

# shellcheck disable=SC2086
if ! out="$($cmd --count < "$FILE" 2> "$ERR")"; then
  echo "$NUMBER cannot count the audit's changes: $(cat "$ERR") $out"
  exit 1
fi
brand="$(count_of brand apply "$out")"
edit="$(count_of edit apply "$out")"
split="$(count_of split apply "$out")"
merge="$(count_of merge apply "$out")"
if [ -z "$brand" ] || [ -z "$edit" ] || [ -z "$split" ] || [ -z "$merge" ]; then
  echo "$NUMBER cannot count the audit's changes: the command printed no count for every phase"
  exit 1
fi

refused=''
if [ "$brand" -gt "$max_brand" ]; then
  refused="$refused; at most $max_brand brands to apply, and found $brand"
fi
if [ "$edit" -gt "$max_edit" ]; then
  refused="$refused; at most $max_edit edits to apply, and found $edit"
fi
if [ "$split" -gt "$max_split" ]; then
  refused="$refused; at most $max_split splits to apply, and found $split"
fi
if [ "$merge" -gt "$max_merge" ]; then
  refused="$refused; at most $max_merge merges to apply, and found $merge"
fi
if [ -n "$refused" ]; then
  echo "$NUMBER expects${refused#;}"
  exit 1
fi

echo "$NUMBER would import the catalog audit: brand=$brand edit=$edit split=$split merge=$merge to apply (ceilings $max_brand, $max_edit, $max_split, $max_merge)"
