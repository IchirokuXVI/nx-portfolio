#!/usr/bin/env bash
#
# luna-slot.sh — configure this checkout (a git worktree, usually) to run the
# Luna Shopper backend on an isolated "slot" so several worktrees can bring up
# the compose stack and `nx serve` the backend services at the same time without
# fighting over ports, container names, or databases.
#
#   bash k8s/e2e/luna-shopper-backend/luna-slot.sh <slot>   configure for that slot
#   bash k8s/e2e/luna-shopper-backend/luna-slot.sh --auto    configure for the lowest free one
#   bash k8s/e2e/luna-shopper-backend/luna-slot.sh --up      configure if needed, then start it all
#   bash k8s/e2e/luna-shopper-backend/luna-slot.sh --restart bounce the services, keep the databases
#   bash k8s/e2e/luna-shopper-backend/luna-slot.sh --down    stop it all, and give the slot back
#   bash k8s/e2e/luna-shopper-backend/luna-slot.sh --list    every worktree's slot, and what is live
#   bash k8s/e2e/luna-shopper-backend/luna-slot.sh --unlock  drop a --keep-data lock
#   bash k8s/e2e/luna-shopper-backend/luna-slot.sh --ephemeral --up <n>
#                                                           run a slot and
#                                                           configure nothing
#   bash k8s/e2e/luna-shopper-backend/luna-slot.sh --up --voice
#                                                           also run the
#                                                           transcriber
#
# --- a slot is borrowed, and an .env is yours --------------------------------
#
# --down gives the slot back: it stops everything, strips this slot's derived keys
# out of the .env files it owns, and deletes the claim. So --up afterwards can
# return a DIFFERENT number, because another worktree may have taken yours in
# between. --restart bounces without releasing, and --down --keep-slot stops
# everything and holds the number.
#
# Nothing else in those files is touched, on any run. An ANTHROPIC_API_KEY pasted in
# by hand, a HARVEST_ENABLED flipped on for a crawl, a MERCADONA_BASE_URL pointed
# at a local recording: only the keys this script DERIVES from the slot are
# rewritten, and everything else is kept exactly as it is on disk, blank values
# included. See DERIVED_KEYS.
#
# --down --keep-data keeps this slot's volumes and LOCKS the slot, so --auto will
# not hand those databases to the next worktree that asks. Naming the number takes
# them on purpose; --unlock frees the number and leaves them.
#
# You almost never need --restart, and even less often --down. `nx serve` is
# `@nx/js:node` with `watch` defaulting to true, so a change to a service or to a
# library it consumes rebuilds and restarts that one process on its own. What a
# running service will not pick up is a rewritten .env, because Nx loads it into
# the task when it starts it. --restart replaces the processes and leaves compose
# and its volumes untouched, so it never costs the data in the databases.
#
# What a slot is: an integer N. The compose project (and therefore its containers,
# network, and named volumes) is "luna-slot<N>".
#
# Slot 0 is the original single stack, on exactly the historic ports (gateway 3000,
# auth-db 5432, nats 4222, and the rest) with the project still named
# "luna-shopper-backend", so the plain `docker compose ... up` workflow still
# matches and a lone worktree needs no slot at all. Nothing here changes it.
#
# Every other slot gets a 100 port block up in the 43000s: slot 1 is 43000..43054,
# slot 2 is 43100..43154, and so on. That is a change from `default + N*100`, which
# scattered a slot across 5532, 4322, 6479, 1125 and 16786, most of them in the
# range everything else on the machine also wants, so slots collided with other
# software instead of with each other. See the port table below for the band and
# for how it was chosen.
#
# --- the front end slots are a SEPARATE numbering ----------------------------
#
# `tools/dev/ng-slot.sh` does the same for the Angular apps, but the two numbers
# are independent and must not be assumed equal. A front end on slot 5 may point
# at this backend on slot 1, or 2, or 8, and several front end slots may point at
# ONE backend at the same time. The common case is exactly that: nobody is
# changing the backend, one instance is up, and every front end worktree uses it.
#
# Two consequences, and they pull in opposite directions:
#
#   CORS_ORIGINS is a LIST, so it names every front end slot's three origins, not
#   this slot's. A backend has no way to know which front ends will call it and no
#   reason to care, and an origin it has not been told about fails with a CORS
#   error that says nothing about slots. Listing them all costs a long line in a
#   git ignored file and removes the whole class of problem.
#
#   APP_BASE_URL and the two MAIL_*_BASE_URL are SINGULAR: they are where the
#   Google callback, the support handoff and the mail links send a browser, and a
#   link can only have one target. So they name one front end slot, and all three
#   name velista on its own origin, the shape the clusters use
#   (`https://velista.app/{locale}`): `http://localhost:<velista port>/{locale}`.
#   Which slot is resolve_app_slot's rule, in this order: `--app-slot <n>`, then
#   an --app-slot this worktree recorded, then front end slot 0 for backend slot
#   0 (the developer's, which nothing moves), then the front end slot of this
#   same worktree when its velista points at this backend and listens, then the
#   lowest front end slot in any worktree whose velista points at this backend
#   and listens, then the front end slot with this backend's number. Only those
#   round trips are affected by getting it wrong; ordinary API calls from any
#   slot work regardless.
#
# --- one checkout, two slots: --ephemeral ------------------------------------
#
# Everything above is per WORKTREE: eight .env files and one claim, so a checkout
# runs one slot and moving it means rewriting them. `--ephemeral --up <n>` is the
# way to run a second slot from a checkout that is already using one. It writes
# none of those files and claims nothing; the values the slot decides are handed
# to the processes it starts through their environment, which every reader in
# this repository already ranks above a .env file. The files on disk are read (so
# a hand edited key still applies) and never written.
#
# The slot number is required with every ephemeral verb, because nothing in the
# checkout records it. Slot 0 is refused: it is the developer's own. While it
# runs, the slot is held by a RECORD in the main .git directory, which --list
# prints and --auto skips, and a slot that a worktree claims, a lock keeps or
# another record holds is refused (see "ephemeral records" below).
#
# This script (re)writes, all git ignored, so it is safe per worktree:
#   - k8s/e2e/luna-shopper-backend/.env.slot   (compose: project name + host ports)
#   - apps/luna-shopper-backend/.env.luna-shopper-backend       (shared service vars)
#   - apps/luna-shopper-backend/{gateway,realtime,auth,core,catalog,harvester,assistant}/.env
#   - apps/luna-shopper-backend/secrets/jwt.{key,pub}   (generated once if absent)
#   - apps/luna-shopper-backend/secrets/admin-jwt.{key,pub} (likewise; plan 0071)
#   - k8s/e2e/luna-shopper-backend/.run/       (logs and pids of what --up started)
#
# It is idempotent: run it again with the same slot to refresh, or a different
# slot to move this worktree.
set -euo pipefail

# Resolve the workspace root from this script's location (…/k8s/e2e/luna-shopper-backend).
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd "$here/../../.." && pwd)"
cd "$root"

SLOT_ENV="$here/.env.slot"
RUN_DIR="$here/.run"
PROBE="$root/tools/dev/probe-ports.mjs"

# --- ephemeral mode ----------------------------------------------------------
#
# `--ephemeral <verb> <slot>` runs a slot without configuring this checkout for
# it: nothing under the worktree is written, no claim is made, and the values the
# slot decides reach the services through their ENVIRONMENT instead of through
# their .env files.
#
# It exists so one checkout can hold slot 0 and drive another slot beside it. The
# ordinary mode cannot do that: it owns eight .env files and one claim per
# worktree, so taking a second slot means overwriting the first one's values and
# handing the claim over, which is exactly what the curation toolchain used to do
# to a developer's own stack while it rehearsed.
#
# It works because a variable already set beats a .env file everywhere this
# repository reads one. Nx loads `{projectRoot}/.env` with dotenv's `override`
# off, @nestjs/config assigns only the keys absent from `process.env`, and the
# db tooling's own loader is dotenv again. So the .env files on disk stay exactly
# as they are, keep supplying every key this mode does not set, and lose to it on
# the keys it does.
#
# Three consequences, and none of them is a detail:
#
#   The slot number and the verb are both REQUIRED. Nothing in the checkout
#   records the number, so there is nothing to read back: an --ephemeral run
#   cannot infer which slot it means. The record that holds the slot says which
#   process has it, not which slot a checkout means, and one checkout can hold
#   several.
#
#   The rendered files, the compose descriptor, the logs and the pid files live
#   in a directory OUTSIDE the repository, one per slot, so a --down after an --up
#   in another terminal still finds them. --down removes it.
#
#   Slot 0 is refused. It is the developer's own, and an --ephemeral --down 0
#   would take their databases with it.
EPHEMERAL=''
# --voice (plan 0235): run the transcriber beside the slot and point the
# assistant at it. Off unless named, because the transcriber takes two CPUs and
# about 2.5 GB; see start_transcriber.
VOICE=''
EPHEMERAL_ROOT="${TMPDIR:-/tmp}/luna-slot-ephemeral"
EPHEMERAL_DIR=''

# The five Nest services, in the order --up starts them. Their ports are not passed
# on the command line: each service reads PORT out of its own .env, which this
# script wrote for this slot, so there is one place a port can be wrong.
SERVICES=(gateway realtime auth core catalog harvester assistant)

# How high --auto and --list will look. See the same constant in ng-slot.sh.
MAX_SLOT=9

# --auto never takes slot 0. `parallel-worktree-testing.md` has said so since it
# was written: slot 0 is the developer's own stack, on the ports their tools and
# their browser already point at, so a worker that took it would collide with the
# one checkout that cannot move. `luna-slot.sh 0` is still accepted, because
# asking for it explicitly means it.
MIN_AUTO_SLOT=1

# --- what a re-run is allowed to rewrite -------------------------------------
#
# Every .env below is rendered from a heredoc in write_config, and every one of
# them is a file somebody may have edited by hand. Writing it with `cat >` throws
# that edit away, which is how a pasted ANTHROPIC_API_KEY, a HARVEST_ENABLED flipped
# on for a crawl, or a MERCADONA_BASE_URL pointed at a local recording all
# disappear the moment anybody moves the slot or re-runs --up. The values worth
# keeping are exactly the ones nobody can regenerate.
#
# So the rendered text goes through merge_env on its way to disk, and only the
# keys the SLOT decides are rewritten.
#
# DERIVED_KEYS is that set, per file. A new slot dependent key must be added
# here. The list is INCLUSIVE, never an exception list: an exception list defaults
# to rewriting, so a key nobody classified stays correct, while this defaults to
# preserving, so a key nobody classified keeps a stale value. warn_foreign_ports
# is the net under that, and it is the reason the trade is acceptable.
#
# Everything absent from it is preserved on purpose. SMTP_HOST=localhost is a host
# and not a port. The AUTH_JWT_*_FILE and ADMIN_JWT_*_FILE paths are the same on
# every slot. OTEL_ENABLED stays, because turning telemetry off is a choice
# somebody made.
#
# The descriptor, .env.slot, is the exception to all of it: it is this script's
# own bookkeeping, every value in it is derived, and the one choice it carries
# across a re-run (LUNA_APP_SLOT, kept only while LUNA_APP_SLOT_CHOSEN=1 says a
# person named it with --app-slot) is read back by resolve_app_slot. It is
# generated whole, with no merge.
declare -A DERIVED_KEYS=(
  [shared]='NATS_URL REDIS_URL CORS_ORIGINS'
  [gateway]='PORT APP_BASE_URL GOOGLE_CALLBACK_URL'
  [realtime]='PORT'
  [auth]='PORT AUTH_DB_URL SMTP_PORT MAIL_VERIFY_BASE_URL MAIL_RESET_BASE_URL GOOGLE_CALLBACK_URL'
  [core]='PORT CORE_DB_URL'
  [catalog]='PORT CATALOG_DB_URL'
  [harvester]='PORT HARVESTER_DB_URL SMTP_PORT ENVIRONMENT_NAME'
  [assistant]='PORT GATEWAY_INTERNAL_URL TRANSCRIBER_URL'
  [auth-test]='AUTH_DB_URL'
  [core-test]='CORE_DB_URL'
  [catalog-test]='CATALOG_DB_URL'
  [harvester-test]='HARVESTER_DB_URL'
)

# The telemetry block is appended to every service file, and the collector it
# names is this slot's. The rest of that block is a choice: OTEL_ENABLED and the
# sampler argument are things somebody turns down, so they are preserved.
TELEMETRY_DERIVED='OTEL_EXPORTER_OTLP_ENDPOINT'

# How this run treats the keys it does not derive.
#
#   ''      keep whatever is on disk. The default.
#   reset   put them back to the template default, except those named in
#           KEEP_ENV. --reset-env, for when a preserved value is the thing that
#           broke the stack.
#   strip   leave the derived keys out of the file altogether and keep the rest.
#           What a releasing --down writes: the file survives with its hand edits
#           in it, and nothing left in it points at a slot this worktree has
#           given back.
MERGE_MODE=''
KEEP_ENV=''

# Every port this slot may legitimately name, the front end it redirects to
# included. write_config fills it; warn_foreign_ports reads it.
ALLOWED_PORTS=''

# Merge the rendered template on stdin into $1, which need not exist yet. $2 is
# the space separated list of keys this slot decides.
#
#   the key is                     the result
#   -----------------------------  ------------------------------
#   in $2                          the freshly computed value
#   present in the file on disk    the value on disk, verbatim
#   absent from the file on disk   the template default, inserted
#
# A key on disk that the template does not name is kept, appended under a marked
# comment.
#
# A BLANK VALUE IS A VALUE. `ANTHROPIC_API_KEY=` present and empty is a decision: it
# means "use no key, answer 501, and do not ask me again". Ten keys ship blank for
# that reason, MERCADONA_BASE_URL, OVERPASS_URL, MIN_CLIENT_VERSION and
# VOICE_COMMENT_CONTENT_TYPES among them, where blank means "use the value built
# into the code". So only a key that is genuinely ABSENT takes the template
# default. Treating blank as absent overwrites a deliberate choice on every run.
#
# One risk comes with that, worth stating rather than hiding: if a key ever moves
# from optional-and-blank to required-and-not-blank, a file that already holds the
# blank keeps it and the service dies at boot. Every required key added so far
# arrived as a NEW key, which the insert path covers. --reset-env is the repair,
# and the boot failure names the variable.
#
# Parsing rules, stated because each one is a way to be silently wrong:
#
#   - only an uncommented `^[A-Za-z_][A-Za-z0-9_]*=` line counts as a key, so
#     `# ANTHROPIC_API_KEY=x` is a comment and that key is absent
#   - the value is the rest of the line, verbatim, so quotes and a `#` inside a
#     value survive
#   - a key that appears twice keeps its FIRST value, which is what dotenv does
#     when it reads the same file
#   - multi line values are not supported. No file this script writes has one.
merge_env() {
  local target="$1" derived="${2:-}"

  local disk="$target"
  [[ -f "$disk" ]] || disk='/dev/null'

  # An --ephemeral run reads the same file and writes somewhere else, which is the
  # whole of what "changes nothing" means here. Every hand edit on disk is still
  # preserved into the result, because the result is what the services are given;
  # the file it came from is never touched.
  local out="$target"
  if [[ -n "$EPHEMERAL" ]]; then
    out="$(ephemeral_target "$target")"
    mkdir -p "$(dirname "$out")"
  fi

  # Beside the target rather than in /tmp, so the rename is on one filesystem and
  # a half written file can never be what a service reads.
  local tmp="$out.luna-slot.tmp"

  awk -v derived="$derived" -v keep="$KEEP_ENV" -v mode="$MERGE_MODE" '
    BEGIN {
      n = split(derived, a, /[ ,]+/)
      for (i = 1; i <= n; i++) if (a[i] != "") is_derived[a[i]] = 1
      n = split(keep, b, /[ ,]+/)
      for (i = 1; i <= n; i++) if (b[i] != "") is_kept[b[i]] = 1
    }

    # Pass one: the file already on disk.
    #
    # Selected on FILENAME rather than the usual `FNR == NR`, because the file
    # very often does not exist and /dev/null takes its place. With an empty first
    # input FNR == NR stays true right through the second one, so the whole
    # template is read as though it were already on disk and nothing is printed at
    # all. The template is the only input given as `-`.
    FILENAME != "-" {
      if ($0 ~ /^[A-Za-z_][A-Za-z0-9_]*=/) {
        eq = index($0, "=")
        key = substr($0, 1, eq - 1)
        if (!(key in on_disk)) {
          on_disk[key] = substr($0, eq + 1)
          order[++count] = key
        }
      }
      next
    }

    # Pass two: the freshly rendered template. Its comments and blank lines are
    # what the file looks like, so they are printed unconditionally.
    {
      if ($0 !~ /^[A-Za-z_][A-Za-z0-9_]*=/) { print; next }
      eq = index($0, "=")
      key = substr($0, 1, eq - 1)
      in_template[key] = 1

      if (key in is_derived) {
        if (mode == "strip") next
        print
        next
      }
      if (mode == "reset" && !(key in is_kept)) { print; next }
      if (key in on_disk) { print key "=" on_disk[key]; next }
      print
    }

    END {
      # A key on disk the template does not name is somebody addition, or a key
      # this script used to write. Keeping it is the point; saying where it came
      # from stops the next reader taking it for generated output.
      for (i = 1; i <= count; i++) {
        key = order[i]
        if (key in in_template) continue
        if (!said) {
          print ""
          print "# --- kept from the file that was here: keys this script does not write ---"
          said = 1
        }
        print key "=" on_disk[key]
      }
    }
  ' "$disk" - > "$tmp"

  mv -f "$tmp" "$out"
  warn_foreign_ports "$out" "$derived"
}

# Where an --ephemeral run puts the file the ordinary mode would have written.
#
# The path under the repository is kept as the path under the ephemeral
# directory, so gateway/.env and auth/.env stay two files and every message can
# say which one it means.
ephemeral_target() {
  echo "$EPHEMERAL_DIR/env/${1#"$root/"}"
}

# Every KEY=VALUE of a rendered file, exported into the current shell.
#
# This is the half that replaces the .env on disk: what the ordinary mode leaves
# in a file for Nx to load, an --ephemeral run puts in the environment of the
# process it starts, where it outranks that file.
#
# Called inside a subshell, always, so the exports die with the command they were
# made for and one service's PORT cannot reach the next.
#
# The parsing matches merge_env's, plus dotenv's one pair of surrounding quotes:
# an uncommented `^[A-Za-z_][A-Za-z0-9_]*=` line is a key, the value is the rest
# of the line verbatim, and a value wrapped in matching quotes loses them, the
# way dotenv would have unwrapped them on the way in.
export_env_file() {
  local file="$1" line key value
  [[ -f "$file" ]] || return 0
  while IFS= read -r line || [[ -n "$line" ]]; do
    [[ "$line" =~ ^[A-Za-z_][A-Za-z0-9_]*= ]] || continue
    key="${line%%=*}"
    value="${line#*=}"
    value="${value%$'\r'}"
    if [[ ${#value} -ge 2 ]] &&
      { [[ "$value" == '"'*'"' ]] || [[ "$value" == "'"*"'" ]]; }; then
      value="${value:1:${#value}-2}"
    fi
    export "$key=$value"
  done < "$file"
}

# The environment one service is served with: the shared file, then its own.
#
# Its own second, so a key in both is the service's. Nothing in the templates
# collides today, and the order is stated rather than left to luck.
export_service_env() {
  export_env_file "$(ephemeral_target "$root/apps/luna-shopper-backend/.env.luna-shopper-backend")"
  export_env_file "$(ephemeral_target "$root/apps/luna-shopper-backend/$1/.env")"
}

# What stack.sh needs from an ephemeral slot, and nothing else.
#
# Its migrations and the dev admin command both resolve a
# database from the environment through the same dotenv loader, so the four URLs
# are enough and the seven PORTs would only be noise, one of them wrong for
# whatever ran last. LUNA_SLOT_ENV is exported at parse time and points compose
# at this slot's descriptor rather than the worktree's.
export_stack_env() {
  local svc var value
  # What tells stack.sh not to write the .env files this run is deliberately
  # doing without, and not to refuse over their absence either.
  export LUNA_EPHEMERAL=1
  for svc in auth core catalog harvester; do
    var="$(printf '%s' "$svc" | tr '[:lower:]' '[:upper:]')_DB_URL"
    value="$(sed -n "s/^${var}=//p" \
      "$(ephemeral_target "$root/apps/luna-shopper-backend/$svc/.env")" \
      2>/dev/null | head -n 1)"
    [[ -n "$value" ]] && export "$var=$value"
  done
}

# The net under the inclusive DERIVED_KEYS list.
#
# A slot dependent key nobody added to that list keeps a stale port, and a stale
# port is the worst failure this area has: a service pointed at another worktree's
# database, which looks like working software until the data is wrong. This turns
# it into one line of output.
#
# It changes nothing. `MERCADONA_BASE_URL=http://localhost:43000/recording` is a
# legitimate hand edit, and no script can tell that apart from a forgotten key.
warn_foreign_ports() {
  local file="$1" derived="${2:-}"
  [[ -f "$file" ]] || return 0

  local line key value port
  while IFS= read -r line; do
    [[ "$line" =~ ^[A-Za-z_][A-Za-z0-9_]*= ]] || continue
    key="${line%%=*}"
    [[ " $derived " == *" $key "* ]] && continue
    value="${line#*=}"
    while IFS= read -r port; do
      [[ -n "$port" ]] || continue
      [[ " $ALLOWED_PORTS " == *" $port "* ]] && continue
      echo "  WARNING: ${file#"$root/"} keeps ${key}, which names port ${port}." >&2
      echo "           That is not this slot's. Either somebody meant it, or the" >&2
      echo "           key belongs in DERIVED_KEYS. Nothing was changed." >&2
    done < <(printf '%s\n' "$value" | grep -oE '\b4[23][0-9]{3}\b' | sort -u || true)
  done < "$file"
}

# --- locks -------------------------------------------------------------------
#
# A lock and a claim are different things, and they are independent.
#
#   a CLAIM says a worktree is configured for this slot. It lives in .env.slot,
#   inside the worktree, and a releasing --down deletes it.
#   a LOCK says data on this slot is being kept on purpose. It outlives both.
#
# A slot can be locked and claimed at once, which is what `--down --keep-data
# --keep-slot` produces. The only thing a lock changes is --auto, which skips it.
# Everything else ignores it.
#
# It exists because --keep-data keeps this slot's volumes so somebody can look at
# the result next session, and once --down releases the claim those volumes belong
# to a number --auto will hand to the next worktree that asks, with nothing
# telling it they are there.
shared_dir() {
  local dir
  dir="$(git rev-parse --git-common-dir 2>/dev/null)" || return 1
  [[ -n "$dir" ]] || return 1
  # `git rev-parse` answers relatively when it can, and this script has already
  # cd'd to the workspace root, so that is what a relative answer is relative to.
  [[ "$dir" == /* || "$dir" =~ ^[A-Za-z]: ]] || dir="$root/$dir"
  echo "$dir"
}

lock_dir() {
  local dir
  dir="$(shared_dir)" || return 1
  echo "$dir/luna-slot-locks"
}

# Why the locks live in the main .git directory and nowhere nearer.
#
# A lock has to outlive the descriptor, which --down deletes, and the worktree
# itself, which is removed when a task ends. The volumes outlive both.
# `git rev-parse --git-common-dir` resolves to the main .git directory from any
# worktree, so every checkout reads the same one, and nothing there is committed.
lock_file() {
  local dir
  dir="$(lock_dir)" || return 1
  echo "$dir/$1"
}

write_lock() {
  local slot="$1" file dir
  dir="$(lock_dir)" || { echo "  could not locate the lock directory; no lock was written" >&2; return 0; }
  file="$dir/$slot"
  mkdir -p "$dir"
  {
    echo "# Written by luna-slot.sh --down --keep-data. Not committed: this lives in"
    echo "# the main .git directory so it outlives the worktree that wrote it."
    echo "# It keeps --auto off this slot. Nothing else reads it."
    echo "worktree=$root"
    echo "locked=$(date '+%Y-%m-%d %H:%M')"
  } > "$file"
}

clear_lock() {
  local file
  file="$(lock_file "$1")" || return 0
  rm -f "$file"
}

locked() {
  local file
  file="$(lock_file "$1")" || return 1
  [[ -f "$file" ]]
}

# "<path>, since <date>", or nothing when the slot is not locked.
lock_note() {
  local file wt when
  file="$(lock_file "$1")" || return 0
  [[ -f "$file" ]] || return 0
  wt="$(sed -n 's/^worktree=//p' "$file" | head -n 1)"
  when="$(sed -n 's/^locked=//p' "$file" | head -n 1)"
  echo "${wt:-an unnamed worktree}, since ${when:-an unrecorded date}"
}

# The volumes a locked slot is holding, so taking it can name them rather than
# leave somebody to discover the databases are not empty. Compose names a volume
# `<project>_<name>`, so they are addressable without reading the compose file.
slot_volumes() {
  local project
  project="$(slot_project "$1")"
  docker volume ls --format '{{.Name}}' 2>/dev/null | grep -E "^${project}_" || true
}

# --- ephemeral records -------------------------------------------------------
#
# A RECORD is the third kind, beside a claim and a lock (tools/dev/plans/0004).
#
#   a claim belongs to a worktree, and a lock belongs to a slot's databases.
#   a record belongs to the PROCESS that ran `--ephemeral --up <n>`, and it says
#   that process holds the number while it runs.
#
# An ephemeral slot used to be held by nothing but its open ports. So it was
# invisible from the moment a tool chose the number to the moment the first port
# opened, and two tools that chose at the same time both took it.
#
# The record is a directory, `<main .git>/luna-slot-ephemeral/<n>`, beside the
# locks and for the same reason: every checkout reads the same one. `mkdir` makes
# it, because `mkdir` fails when the directory exists, and it does so the same way
# in Git Bash and on Linux. Of two racing callers, the first mkdir wins. Inside it
# is one file, `owner`, with the pid of the caller and the time.
#
# A record is STALE when its pid is gone and every port of the slot is closed.
# The next `--ephemeral --up` of that number takes it over. Both conditions are
# needed: a caller that ran the script from a short lived shell is gone as soon
# as the script returns, and its slot is still up.
record_root() {
  local dir
  dir="$(shared_dir)" || return 1
  echo "$dir/luna-slot-ephemeral"
}

record_path() {
  local dir
  dir="$(record_root)" || return 1
  echo "$dir/$1"
}

# One field of a record's owner file, or nothing.
record_field() {
  local file="$1/owner"
  [[ -f "$file" ]] || return 0
  sed -n "s/^$2=//p" "$file" | head -n 1 | tr -d '\r'
}

# The process that asked for the slot, which is the process the record follows.
#
# On Linux that is the parent of this script. In Git Bash it is not so simple.
# When the caller is not an MSYS program (node, for the curation cli), bash sees
# a parent pid of 1, so the parent is read from Windows instead. Git's own
# `bin/bash.exe` launcher can sit between the two, and it exits with the script,
# so a parent named bash.exe that bash does not know is passed over. The pid in
# the record is a Windows pid there, which is what Task Manager shows.
caller_pid() {
  if [[ ! -r "/proc/$$/winpid" ]]; then
    echo "$PPID"
    return 0
  fi
  if (( PPID != 1 )) && [[ -r "/proc/$PPID/winpid" ]]; then
    cat "/proc/$PPID/winpid"
    return 0
  fi

  local self found=''
  self="$(cat "/proc/$$/winpid")"
  found="$(powershell.exe -NoProfile -NonInteractive -Command "
    \$id = $self; \$n = 0
    do {
      \$p = Get-CimInstance Win32_Process -Filter \"ProcessId=\$id\"
      if (-not \$p) { break }
      \$id = \$p.ParentProcessId
      \$parent = Get-CimInstance Win32_Process -Filter \"ProcessId=\$id\"
      \$n++
    } while (\$parent -and \$parent.Name -in 'bash.exe', 'sh.exe' -and \$n -lt 4)
    \$id" 2>/dev/null | tr -d '\r')" || found=''
  # Without an answer the record follows this script, which is gone when it
  # returns. The open ports still hold the slot after that.
  if [[ "$found" =~ ^[0-9]+$ ]]; then echo "$found"; else echo "$self"; fi
}

pid_alive() {
  local pid="$1"
  [[ "$pid" =~ ^[0-9]+$ ]] || return 1
  if [[ -r "/proc/$$/winpid" ]]; then
    tasklist //FI "PID eq $pid" //NH //FO CSV 2>/dev/null | grep -q "^\"[^\"]*\",\"$pid\","
  else
    kill -0 "$pid" 2>/dev/null || [[ -d "/proc/$pid" ]]
  fi
}

# True when no port of the slot answers, the same test find_free_slot makes.
slot_quiet() {
  local -a ports
  local port state
  mapfile -t ports < <(slot_ports "$1")
  while IFS=$'\t' read -r port state; do
    [[ "$state" == "closed" ]] || return 1
  done < <(probe_ports "${ports[@]}")
  return 0
}

# live, stale, pending, or nothing when the slot has no record.
#
# pending is the moment between the winning mkdir and its owner file. It lasts
# milliseconds, so a record still without an owner a minute later was left by a
# caller that died in that moment, and it is judged by its ports alone.
record_state() {
  local dir pid
  dir="$(record_path "$1")" || return 0
  [[ -d "$dir" ]] || return 0
  if [[ ! -f "$dir/owner" ]]; then
    if [[ -n "$(find "$dir" -maxdepth 0 -mmin -1 2>/dev/null)" ]]; then
      echo pending
    elif slot_quiet "$1"; then
      echo stale
    else
      echo live
    fi
    return 0
  fi
  pid="$(record_field "$dir" pid)"
  if pid_alive "$pid" || ! slot_quiet "$1"; then echo live; else echo stale; fi
}

# "ephemeral (pid N), since <date>, from <worktree>", or nothing.
record_note() {
  local dir pid since wt
  dir="$(record_path "$1")" || return 0
  [[ -d "$dir" ]] || return 0
  pid="$(record_field "$dir" pid)"
  since="$(record_field "$dir" since)"
  wt="$(record_field "$dir" worktree)"
  echo "ephemeral (pid ${pid:-unknown}), since ${since:-an unrecorded date}, from ${wt:-an unnamed worktree}"
}

# Take the record for a slot, or refuse and name who holds it.
#
# A stale record is taken over under a second mkdir, `<n>.takeover`, and the
# state is judged again inside it. Without that, two callers that both judged
# the record stale could both replace it, and the second would delete the record
# the first had just made. The final word is still the mkdir of the record.
take_record() {
  local slot="$1" base dir me state pid
  base="$(record_root)" || {
    echo "could not locate the main .git directory, so slot $slot cannot be recorded." >&2
    echo "Without a record, another tool can choose the same number; nothing was started." >&2
    return 1
  }
  mkdir -p "$base"
  dir="$base/$slot"
  me="$(caller_pid)"

  if ! mkdir "$dir" 2>/dev/null; then
    local guard="$base/$slot.takeover"
    # A guard older than a minute belongs to a caller that died holding it.
    if [[ -n "$(find "$guard" -maxdepth 0 -mmin +1 2>/dev/null)" ]]; then
      rmdir "$guard" 2>/dev/null || true
    fi
    if ! mkdir "$guard" 2>/dev/null; then
      echo "Luna Shopper slot $slot is being taken by another caller at this moment. Nothing was started." >&2
      return 1
    fi

    state="$(record_state "$slot")"
    pid="$(record_field "$dir" pid)"
    if [[ "$state" != 'stale' && ( -z "$pid" || "$pid" != "$me" ) ]]; then
      rmdir "$guard" 2>/dev/null || true
      echo "Luna Shopper slot $slot is held by $(record_note "$slot")." >&2
      echo "Nothing was started. Pick a slot --list does not print, or stop that one with" >&2
      echo "  bash k8s/e2e/luna-shopper-backend/luna-slot.sh --ephemeral --down $slot" >&2
      return 1
    fi
    if [[ "$state" == 'stale' ]]; then
      echo "==> Luna Shopper slot $slot had a stale record: $(record_note "$slot")"
      echo "    Its caller is gone and every port is closed, so this run takes it over."
    fi
    rm -rf "$dir"
    if ! mkdir "$dir" 2>/dev/null; then
      rmdir "$guard" 2>/dev/null || true
      echo "Luna Shopper slot $slot was taken by another caller first. Nothing was started." >&2
      return 1
    fi
    rmdir "$guard" 2>/dev/null || true
  fi

  # Written beside and then renamed, so a reader sees a whole file or none.
  {
    echo "# Written by luna-slot.sh --ephemeral --up. Not committed: it lives in the"
    echo "# main .git directory so every checkout reads it. --ephemeral --down removes it."
    echo "pid=$me"
    echo "since=$(date '+%Y-%m-%d %H:%M')"
    echo "worktree=$root"
  } > "$dir/owner.tmp"
  mv -f "$dir/owner.tmp" "$dir/owner"
}

clear_record() {
  local dir
  dir="$(record_path "$1")" || return 0
  rm -rf "$dir"
}

usage() {
  cat >&2 <<'EOF'
usage:
  luna-slot.sh <slot>              configure this worktree for that slot
  luna-slot.sh --auto              configure it for the lowest free slot
  luna-slot.sh --up [<slot>]       configure if needed, then start everything
  luna-slot.sh --restart           bounce the services, keeping the databases
  luna-slot.sh --down [--keep-slot]  stop it all, and give the slot back
  luna-slot.sh --list              every worktree's slot, and what is live
  luna-slot.sh --unlock [<slot>]   drop a --keep-data lock, and nothing else
  luna-slot.sh --ephemeral --up <slot>   run a slot without configuring this
                                         checkout for it: no .env is written and
                                         no claim is made, and a record holds the
                                         number until --ephemeral --down <slot>

Source changes need none of this: `nx serve` watches each service and the
libraries it consumes and restarts that one process itself. --restart is for a
changed .env, which a running service cannot pick up, and it leaves the compose
stack and its volumes alone so a restart never costs you the data.

options:
  -p, --profile <name>   compose profile for --up / --down (e.g. observability)
  --services a,b         limit --up and --restart to these (default: all of
                         them). The compose stack is always the whole of it.
  --app-slot <n>         which Angular slot the Google callback, the support
                         handoff and the mail links open velista on, with --up,
                         --restart or a configure. Kept across re-runs once
                         named; `--app-slot auto` clears it. Without one: slot 0
                         always opens front end slot 0; any other slot opens
                         this worktree's front end slot when its velista points
                         here and listens, else the lowest such front end slot
                         in any worktree, else the slot with this number. A
                         .env.slot from before this rule (LUNA_APP_SLOT with no
                         LUNA_APP_SLOT_CHOSEN) is worked out again. A --restart
                         that moves the links restarts gateway and auth too.
                         Only those links; CORS allows every Angular slot
                         regardless.
  --keep-data            --down stops the containers instead of removing them
                         and their volumes, so the databases survive. It also
                         LOCKS the slot, so --auto will not hand those databases
                         to the next worktree that asks. Take it back by naming
                         the number, or clear it with --unlock.
  --keep-slot            with --down: stop everything but keep the claim and
                         every value, so --up gets this same number back.
                         Without it, --down gives the slot back and --up may
                         hand you a different one. Slot 0 always behaves this
                         way; nothing takes it.
  --reset-env            put every key this script does not derive back to its
                         shipped default. Preservation is what makes a hand
                         edited ANTHROPIC_API_KEY survive a re-run, and this is the
                         repair for the first time a preserved value is the
                         thing that broke the stack. Refused with --restart:
                         reset with `luna-slot.sh <slot> --reset-env`, then
                         restart.
  --keep-env A,B         with --reset-env, leave these keys alone. An error on
                         its own: with nothing being reset there is nothing to
                         keep.
  --timeout <secs>       how long --up waits for each service (default 180)
  --voice                with --up or --restart: also run the transcriber (the
                         `voice` profile of compose.apps.yml, plan 0235) on this
                         slot's port, and write its address into the
                         assistant's TRANSCRIBER_URL. It takes two CPUs and
                         about 2.5 GB, so start it only to work on voice. The
                         models live on the shared volume luna-transcriber-models
                         (created when absent; the first start downloads about
                         2 GB into it). An --up without --voice writes
                         TRANSCRIBER_URL empty and stops the transcriber, and
                         a --restart keeps whatever the slot had.
  --ephemeral            run a slot without configuring this checkout for it.
                         Nothing under the worktree is written and no claim is
                         made: the values the slot decides are given to the
                         services through their environment, where they outrank
                         the .env files, which are read and left alone. So one
                         checkout can hold slot 0 and drive another slot beside
                         it. It takes --up, --down and --restart, the slot number
                         is required with each (the checkout does not record
                         it), and slot 0 is refused. The rendered files, the
                         logs and the pid files live outside the repository,
                         under $TMPDIR/luna-slot-ephemeral/slot<n>, which --down
                         removes. --up refuses a slot that a worktree claims, a
                         lock keeps or another ephemeral run holds. It holds the
                         slot with a record in the main .git directory, which
                         --list prints as "ephemeral (pid N)", --auto skips,
                         and --down removes. A record whose pid is gone and
                         whose ports are all closed is stale, and the next
                         --ephemeral --up of that number takes it over.

The Angular slots are a separate numbering: any of them can call this backend,
and several can at the same time. Backend slot 3 does not imply front end slot 3.

--up is the whole thing: it writes the .env files if they are missing, brings the
compose stack up and waits on its healthchecks, runs the migrations, then serves
all seven services. --down is its inverse, and by default it removes this slot's
volumes, which is what `stack.sh down` has always meant here.

A re-run never overwrites what you edited. Only the keys the SLOT decides are
rewritten (DERIVED_KEYS names them); a pasted API key, a flipped switch or a base
URL pointed at a local recording is kept exactly as it is on disk, and a key that
is blank on purpose stays blank.
EOF
}

# --- slot arithmetic ---------------------------------------------------------
#
# One table and one function, so every caller (write, list, probe, wait) derives
# ports the same way and none of them can hold a stale copy.
#
# Slot 0 is exactly the historic ports, and nothing here may change them: they are
# the developer's own, the ones their tools, their Postman environment and their
# running containers already point at.
#
# Every other slot gets a 100 port block up in the 43000s. It used to be
# `default + N*100`, which scattered a slot across 5532, 4322, 6479, 1125, 8125,
# 3100 and 16786, most of them in the range everything else on a developer machine
# also wants, so slots collided with other software instead of with each other.
#
# 43000 is chosen against what this machine actually reserves rather than by feel.
# `netsh int ipv4 show dynamicport tcp` puts the Windows ephemeral range at 49152
# and up, and `netsh int ipv4 show excludedportrange protocol=tcp` puts every
# Hyper-V and WSL reservation at 50000 and up. So 40000..48000 is clear of both,
# and 43000 sits above the front end's 42000 band (tools/dev/ng-slot.sh) with room
# for nine slots on each side.
#
# The offsets group by kind so a block stays readable: services at +0, databases
# at +10, the `test` profile's databases at +14, messaging at +20, cache at +30,
# mail at +40, observability at +50.
declare -A DEFAULT_PORT=(
  [gateway]=3000  [realtime]=3001  [auth]=3002  [core]=3003  [catalog]=3004
  [harvester]=3005 [assistant]=3006 [transcriber]=3007
  [auth_db]=5432  [core_db]=5433   [catalog_db]=5434 [harvester_db]=5435
  [auth_db_test]=5442 [core_db_test]=5443 [catalog_db_test]=5444
  [harvester_db_test]=5445
  [nats]=4222     [nats_mon]=8222
  [redis]=6379
  [smtp]=1025     [mailpit]=8025
  [otlp_grpc]=4317 [otlp_http]=4318 [jaeger]=16686 [prometheus]=9090 [grafana]=3010
)
LUNA_SLOT_BAND=43000
declare -A SLOT_OFFSET=(
  [gateway]=0   [realtime]=1   [auth]=2   [core]=3   [catalog]=4
  [harvester]=5 [assistant]=6 [transcriber]=7
  [auth_db]=10  [core_db]=11   [catalog_db]=12 [harvester_db]=13
  [auth_db_test]=14 [core_db_test]=15 [catalog_db_test]=16
  [harvester_db_test]=17
  [nats]=20     [nats_mon]=21
  [redis]=30
  [smtp]=40     [mailpit]=41
  [otlp_grpc]=50 [otlp_http]=51 [jaeger]=52 [prometheus]=53 [grafana]=54
)

slot_project() {
  # Slot 0 keeps the historic name so the no-slot workflow still matches.
  if [[ "$1" == "0" ]]; then echo 'luna-shopper-backend'; else echo "luna-slot$1"; fi
}

# The port one thing gets on one slot.
luna_port() {
  local name="$1" slot="$2"
  if (( slot == 0 )); then
    echo "${DEFAULT_PORT[$name]}"
  else
    echo $(( LUNA_SLOT_BAND + (slot - 1) * 100 + SLOT_OFFSET[$name] ))
  fi
}

# The infrastructure compose brings up. `--wait` covers all of it, so a slot with
# some of these open and some closed is genuinely half started.
infra_ports() {
  local name
  for name in auth_db core_db catalog_db harvester_db nats nats_mon redis smtp mailpit; do
    luna_port "$name" "$1"
  done
}

service_ports() {
  local name
  for name in "${SERVICES[@]}"; do
    luna_port "$name" "$1"
  done
}

# Reserved per slot whether or not the `observability` profile is up, so two
# worktrees can each run a collector. Deliberately NOT counted when deciding
# whether a slot is up: the profile is opt in, and counting it would report every
# healthy slot as partial.
observability_ports() {
  local name
  for name in otlp_grpc otlp_http jaeger prometheus grafana; do
    luna_port "$name" "$1"
  done
}

# The four databases the `test` compose profile adds, one per migrated service.
# Reserved per slot and treated exactly like the observability block above: opt in,
# so they are not counted when deciding whether a slot is up, but they are counted
# when deciding whether a slot is free.
#
# They have to be here at all because compose declares them as
# `${LUNA_AUTH_DB_TEST_PORT:-5442}` and the rest. With the variable unset every
# slot fell back to that same 5442..5445, so two worktrees running the profile
# collided on the host ports while believing they were isolated, and a slot's test
# database collided with slot 0's.
test_db_ports() {
  local name
  for name in auth_db_test core_db_test catalog_db_test harvester_db_test; do
    luna_port "$name" "$1"
  done
}

# The transcriber (plan 0235). A container rather than a Nest service, and opt in
# with --voice, so it is reserved per slot like the observability block: counted
# when deciding whether a slot is free, never when deciding whether it is up.
voice_ports() {
  luna_port transcriber "$1"
}

slot_ports() {
  infra_ports "$1"
  service_ports "$1"
  observability_ports "$1"
  test_db_ports "$1"
  voice_ports "$1"
}

probe_ports() {
  (( $# )) || return 0
  node "$PROBE" "$@"
}

# The port an Angular app gets on a front end slot.
#
# It restates tools/dev/ng-slot.sh's arithmetic, which is a duplication worth being
# explicit about: this script has to know the front end's ports (to allow their
# origins, and to aim the redirects), the two scripts are independent entry points
# with no shared library between them, and a shell function cannot be imported from
# a different tool without turning one into a dependency of the other. Both files
# name the same two constants and both say so; if either band moves, this moves
# with it. `ng-slot.sh --list` and this script's `--list` printing different
# numbers for the same slot is the symptom of getting it wrong.
FRONTEND_SLOT_BAND=42000
declare -A FRONTEND_DEFAULT_PORT=([shell]=4200 [velista]=4205 [luna-shopper-admin]=4206)
declare -A FRONTEND_SLOT_OFFSET=([shell]=0 [velista]=5 [luna-shopper-admin]=6)

frontend_port() {
  local app="$1" slot="$2"
  if (( slot == 0 )); then
    echo "${FRONTEND_DEFAULT_PORT[$app]}"
  else
    echo $(( FRONTEND_SLOT_BAND + (slot - 1) * 100 + FRONTEND_SLOT_OFFSET[$app] ))
  fi
}

# Every origin any front end slot can serve on, as one comma separated list.
#
# Not this slot's, and not a guess at which front end will call: the numbering is
# independent, and several front end slots may point at one backend at the same
# time (the common case, when nobody is changing the backend). `enableCors` is
# handed this as an array of exact origins, with no wildcard, so an origin that is
# missing is a request that fails. Twenty entries in a git ignored dev file is a
# cheap way to never think about it again.
#
# Production is unaffected: it gets CORS_ORIGINS from the chart, not from here.
frontend_origins() {
  local slot origins=()
  for (( slot = 0; slot <= MAX_SLOT; slot++ )); do
    origins+=("http://localhost:$(frontend_port shell "$slot")")
    origins+=("http://localhost:$(frontend_port velista "$slot")")
    # The back office is the third front end that calls this backend. It reaches
    # `/v1/admin/**` from an origin of its own, and the very first thing it asks
    # for is the environment name it colours itself by, so an origin missing here
    # shows an operator "Unknown" rather than a CORS error.
    origins+=("http://localhost:$(frontend_port luna-shopper-admin "$slot")")
  done
  local IFS=','
  echo "${origins[*]}"
}

# --- reading the other worktrees ---------------------------------------------

worktree_paths() {
  git worktree list --porcelain 2>/dev/null | awk '/^worktree /{ $1=""; sub(/^ /,""); print }'
}

# The slot a checkout is configured for, or nothing.
#
# LUNA_SLOT is written by this script. The COMPOSE_PROJECT_NAME fallback is for a
# .env.slot generated before that line existed: the project name has always encoded
# the slot, so an older file is still readable rather than silently invisible to
# --list, which would be the worst way to lose a collision.
slot_of_worktree() {
  local wt="$1" file="$wt/k8s/e2e/luna-shopper-backend/.env.slot" value
  [[ -f "$file" ]] || return 0

  value="$(sed -n 's/^LUNA_SLOT=\([0-9]\+\)[[:space:]]*$/\1/p' "$file" | head -n 1)"
  if [[ -n "$value" ]]; then echo "$value"; return 0; fi

  value="$(sed -n 's/^COMPOSE_PROJECT_NAME=\(.*\)$/\1/p' "$file" | head -n 1 | tr -d '\r')"
  case "$value" in
    luna-shopper-backend) echo 0 ;;
    luna-slot*) echo "${value#luna-slot}" ;;
  esac
}

# --- configure ---------------------------------------------------------------

require_openssl() {
  command -v openssl >/dev/null 2>&1 && return 0
  cat >&2 <<'EOF'
openssl is not on PATH, so the throwaway dev JWT keypair cannot be generated.
Git for Windows ships it; on Linux install the `openssl` package.
EOF
  return 1
}

write_config() {
  local slot="$1" app_slot="$2"

  # Host ports (compose). Every one of them comes from luna_port, so this function
  # cannot drift from what --list probes and --down frees.
  local AUTH_DB_PORT CORE_DB_PORT CATALOG_DB_PORT HARVESTER_DB_PORT
  local NATS_PORT NATS_MON_PORT
  local REDIS_PORT SMTP_PORT MAILPIT_UI_PORT
  AUTH_DB_PORT="$(luna_port auth_db "$slot")"
  CORE_DB_PORT="$(luna_port core_db "$slot")"
  CATALOG_DB_PORT="$(luna_port catalog_db "$slot")"
  HARVESTER_DB_PORT="$(luna_port harvester_db "$slot")"
  NATS_PORT="$(luna_port nats "$slot")"
  NATS_MON_PORT="$(luna_port nats_mon "$slot")"
  REDIS_PORT="$(luna_port redis "$slot")"
  SMTP_PORT="$(luna_port smtp "$slot")"
  MAILPIT_UI_PORT="$(luna_port mailpit "$slot")"

  # The `test` profile's four databases (plan 0013, section 3.1). Reserved per slot
  # like the observability block below, and for the same reason: the profile is opt
  # in, but its host ports are not, so they have to be this slot's or two worktrees
  # running the profile fight over compose's hardcoded fallbacks.
  local AUTH_DB_TEST_PORT CORE_DB_TEST_PORT CATALOG_DB_TEST_PORT HARVESTER_DB_TEST_PORT
  AUTH_DB_TEST_PORT="$(luna_port auth_db_test "$slot")"
  CORE_DB_TEST_PORT="$(luna_port core_db_test "$slot")"
  CATALOG_DB_TEST_PORT="$(luna_port catalog_db_test "$slot")"
  HARVESTER_DB_TEST_PORT="$(luna_port harvester_db_test "$slot")"

  # Observability stack (plan 0016, section 9). Opt in via the `observability`
  # compose profile; these ports are reserved per slot either way so two worktrees
  # can each run their own collector without colliding.
  local OTLP_GRPC_PORT OTLP_HTTP_PORT JAEGER_UI_PORT PROMETHEUS_PORT GRAFANA_PORT
  OTLP_GRPC_PORT="$(luna_port otlp_grpc "$slot")"
  OTLP_HTTP_PORT="$(luna_port otlp_http "$slot")"
  JAEGER_UI_PORT="$(luna_port jaeger "$slot")"
  PROMETHEUS_PORT="$(luna_port prometheus "$slot")"
  GRAFANA_PORT="$(luna_port grafana "$slot")"

  # Service listen ports.
  local GATEWAY_PORT REALTIME_PORT AUTH_PORT CORE_PORT CATALOG_PORT HARVESTER_PORT ASSISTANT_PORT
  GATEWAY_PORT="$(luna_port gateway "$slot")"
  REALTIME_PORT="$(luna_port realtime "$slot")"
  AUTH_PORT="$(luna_port auth "$slot")"
  CORE_PORT="$(luna_port core "$slot")"
  CATALOG_PORT="$(luna_port catalog "$slot")"
  HARVESTER_PORT="$(luna_port harvester "$slot")"
  ASSISTANT_PORT="$(luna_port assistant "$slot")"

  # The transcriber's published port, and what the assistant is told about it:
  # its address with --voice, empty without, which is voice off (plan 0235).
  local TRANSCRIBER_PORT TRANSCRIBER_URL=''
  TRANSCRIBER_PORT="$(luna_port transcriber "$slot")"
  [[ -n "$VOICE" ]] && TRANSCRIBER_URL="http://localhost:${TRANSCRIBER_PORT}"

  # The one front end the singular URLs point at. See the note at the top and
  # resolve_app_slot: a redirect target cannot be a list, so one slot is picked.
  local SHELL_PORT VELISTA_PORT
  SHELL_PORT="$(frontend_port shell "$app_slot")"
  VELISTA_PORT="$(frontend_port velista "$app_slot")"

  # What warn_foreign_ports will accept in a preserved value: every port of this
  # slot, plus the three the front end this slot redirects to listens on. Those
  # three are a different numbering (see the header), so they have to be added
  # rather than derived from this slot's number.
  ALLOWED_PORTS="$(slot_ports "$slot" | tr '\n' ' ')${SHELL_PORT} ${VELISTA_PORT} $(frontend_port luna-shopper-admin "$app_slot")"

  local project
  project="$(slot_project "$slot")"

  local secrets="$root/apps/luna-shopper-backend/secrets"
  mkdir -p "$secrets" "$RUN_DIR"
  # A releasing --down renders these same templates only to strip this slot's
  # derived keys out of them. It is giving a slot back, so it generates nothing.
  if [[ "$MERGE_MODE" != 'strip' && ! -f "$secrets/jwt.key" ]]; then
    require_openssl || return 1
    echo "generating a throwaway dev JWT keypair in apps/luna-shopper-backend/secrets ..."
    openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out "$secrets/jwt.key" 2>/dev/null
    openssl pkey -in "$secrets/jwt.key" -pubout -out "$secrets/jwt.pub" 2>/dev/null
  fi
  # The operator keypair (plan 0071, section 3), generated separately because it
  # IS separate: a token signed with the pair above is a velista user's and must
  # not verify on an admin route, which is a property two keys have and one key
  # with two audiences does not. Its own file, so a checkout that already has
  # jwt.key still gets one.
  if [[ "$MERGE_MODE" != 'strip' && ! -f "$secrets/admin-jwt.key" ]]; then
    require_openssl || return 1
    echo "generating a throwaway dev admin JWT keypair in apps/luna-shopper-backend/secrets ..."
    openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out "$secrets/admin-jwt.key" 2>/dev/null
    openssl pkey -in "$secrets/admin-jwt.key" -pubout -out "$secrets/admin-jwt.pub" 2>/dev/null
  fi

  # openssl writes a private key 0600, and this directory is bind mounted into
  # containers that run as the unprivileged `node` user, whose uid is not the uid
  # that generated the key. On Linux that is an EACCES the moment auth opens
  # jwt.key, and it hits auth alone: every other service reads jwt.pub, which
  # openssl leaves 0644, so most of the stack comes up healthy and one container
  # dies, which reads like an auth bug rather than a file mode. Docker Desktop
  # hides it because its bind mounts ignore the mode. Widen it here, on the
  # existing pair as well as a fresh one, since a key generated before this line
  # existed is still 0600. This is a throwaway pair, regenerated whenever it is
  # absent and never deployed: the real keys are Kubernetes Secrets that
  # provision-release.sh writes.
  if [[ -f "$secrets/jwt.key" ]]; then chmod 0644 "$secrets/jwt.key"; fi
  if [[ -f "$secrets/jwt.pub" ]]; then chmod 0644 "$secrets/jwt.pub"; fi
  if [[ -f "$secrets/admin-jwt.key" ]]; then chmod 0644 "$secrets/admin-jwt.key"; fi
  if [[ -f "$secrets/admin-jwt.pub" ]]; then chmod 0644 "$secrets/admin-jwt.pub"; fi

  # --- compose env-file ------------------------------------------------------
  #
  # Generated whole, with no merge: it is this script's own bookkeeping and every
  # value in it is derived. A releasing --down is about to delete it, so strip
  # mode does not write it at all.
  if [[ "$MERGE_MODE" != 'strip' ]]; then
  cat > "$SLOT_ENV" <<EOF
# Generated by luna-slot.sh for slot ${slot}. Git ignored. Pass to compose with
#   docker compose --env-file k8s/e2e/luna-shopper-backend/.env.slot -f <compose> up -d
# LUNA_SLOT is not read by compose. It is here so --list, --up and --down, and the
# same three in every other worktree, can read this worktree's slot back out of the
# one file that already describes it.
LUNA_SLOT=${slot}
# Which front end slot the singular redirect and mail URLs point at. Independent
# of LUNA_SLOT on purpose (see the header). LUNA_APP_SLOT_CHOSEN=1 says somebody
# named it with --app-slot, so a re-run keeps it; empty says resolve_app_slot
# worked it out, so a re-run works it out again and follows a new pairing.
LUNA_APP_SLOT=${app_slot}
LUNA_APP_SLOT_CHOSEN=${APP_SLOT_CHOSEN:-}
COMPOSE_PROJECT_NAME=${project}
LUNA_AUTH_DB_PORT=${AUTH_DB_PORT}
LUNA_CORE_DB_PORT=${CORE_DB_PORT}
LUNA_CATALOG_DB_PORT=${CATALOG_DB_PORT}
LUNA_HARVESTER_DB_PORT=${HARVESTER_DB_PORT}
# The \`test\` profile's databases. compose declares them with a hardcoded fallback
# (5442..5445), so leaving these unset is not "no test databases": it is every
# slot binding slot 0's ports and colliding with each other.
LUNA_AUTH_DB_TEST_PORT=${AUTH_DB_TEST_PORT}
LUNA_CORE_DB_TEST_PORT=${CORE_DB_TEST_PORT}
LUNA_CATALOG_DB_TEST_PORT=${CATALOG_DB_TEST_PORT}
LUNA_HARVESTER_DB_TEST_PORT=${HARVESTER_DB_TEST_PORT}
LUNA_NATS_PORT=${NATS_PORT}
LUNA_NATS_MONITOR_PORT=${NATS_MON_PORT}
LUNA_REDIS_PORT=${REDIS_PORT}
LUNA_SMTP_PORT=${SMTP_PORT}
LUNA_MAILPIT_UI_PORT=${MAILPIT_UI_PORT}
LUNA_OTLP_GRPC_PORT=${OTLP_GRPC_PORT}
LUNA_OTLP_HTTP_PORT=${OTLP_HTTP_PORT}
LUNA_JAEGER_UI_PORT=${JAEGER_UI_PORT}
LUNA_PROMETHEUS_PORT=${PROMETHEUS_PORT}
LUNA_GRAFANA_PORT=${GRAFANA_PORT}
# The collector scrapes the services on the host, so it needs their ports too.
LUNA_GATEWAY_PORT=${GATEWAY_PORT}
LUNA_REALTIME_PORT=${REALTIME_PORT}
LUNA_AUTH_PORT=${AUTH_PORT}
LUNA_CORE_PORT=${CORE_PORT}
LUNA_CATALOG_PORT=${CATALOG_PORT}
LUNA_HARVESTER_PORT=${HARVESTER_PORT}
LUNA_ASSISTANT_PORT=${ASSISTANT_PORT}
# The transcriber (plan 0235), under the \`voice\` profile of compose.apps.yml.
# LUNA_VOICE=1 says --voice started it, so a --restart keeps it.
LUNA_TRANSCRIBER_PORT=${TRANSCRIBER_PORT}
LUNA_VOICE=${VOICE}
EOF
  fi

  # --- shared service env ----------------------------------------------------
  merge_env "$root/apps/luna-shopper-backend/.env.luna-shopper-backend" "${DERIVED_KEYS[shared]}" <<EOF
# Generated by luna-slot.sh (slot ${slot}). Git ignored.
NATS_URL=nats://localhost:${NATS_PORT}
REDIS_URL=redis://localhost:${REDIS_PORT}
LOG_LEVEL=debug
# Every front end slot's two origins, not this slot's: the front end numbering is
# independent of this one, and several front end slots may call one backend at the
# same time. Each slot contributes the portfolio shell and velista's own origin.
# The shell origin stays because in the clusters the app under the portfolio's
# /velista path calls the API from the portfolio origin (velista plan 0165).
CORS_ORIGINS=$(frontend_origins)
# Telemetry deliberately does NOT live here; see the note in each service's .env.
EOF

  # Telemetry (plan 0016), written into every service's own .env rather than the
  # shared file above. That placement is load bearing, not tidiness: the SDK starts
  # from `process.env` before Nest exists (section 4.1), and only @nestjs/config
  # ever reads `.env.luna-shopper-backend`, whose custom name nothing else knows.
  # Nx *does* load `{projectRoot}/.env` into the environment of that project's
  # tasks, so a variable put here reaches the SDK under `nx serve`; the same
  # variable in the shared file would be read too late and silently ignored.
  telemetry_env() {
    cat <<EOF

# --- Telemetry (plan 0016) ---------------------------------------------------
# Read by the OpenTelemetry SDK before Nest boots, so it has to be in this file
# rather than the shared one (Nx loads a project's own .env; nothing loads the
# shared file into the environment). Pointed at this slot's collector, which
# exists only while the \`observability\` compose profile is up. With the profile
# down the batch processor drops spans and warns, requests are unaffected, so
# leaving this on costs nothing; set OTEL_ENABLED=false to silence it.
OTEL_SERVICE_NAME=luna-shopper-backend-$1
OTEL_ENABLED=true
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:${OTLP_HTTP_PORT}
OTEL_TRACES_SAMPLER_ARG=1.0
DEPLOYMENT_ENVIRONMENT=development
METRICS_ENABLED=true
EOF
  }

  # --- per service env -------------------------------------------------------
  {
  cat <<EOF
# Generated by luna-slot.sh (slot ${slot}). Git ignored.
AUTH_JWT_PUBLIC_KEY_FILE=./apps/luna-shopper-backend/secrets/jwt.pub
# The operator trust root (plan 0071). Required, so a slot whose .env predates
# this line kills the gateway at boot rather than degrading: rerun --up.
ADMIN_JWT_PUBLIC_KEY_FILE=./apps/luna-shopper-backend/secrets/admin-jwt.pub
# What GET /v1/admin/auth/me reports, and therefore the accent colour the back
# office renders. A local stack says development, which is the point of it.
ENVIRONMENT_NAME=development
# Sign the operator in with no password (plan 0071, section 8). ON here and
# nowhere else: auth refuses to boot with it on against a non local database, and
# provision-release.sh --check refuses a deploy whose render mentions it.
#
# The admin it names is created by \`stack.sh up\`, which every --up runs, so
# there is nothing to do by hand. The switch alone would not be enough: it tells
# the gateway to mint a token for this username, and auth refuses when no enabled
# admin carries it. Turn it off here and in auth's file together, or the login
# asks auth for a token it will not mint.
ADMIN_DEV_AUTOLOGIN=true
ADMIN_DEV_AUTOLOGIN_USERNAME=dev-admin
PORT=${GATEWAY_PORT}
# Google sign in runs at the gateway (plan 0023), so the OAuth variables live
# here as well as in auth's env. The credentials are placeholders: with a client
# id set the routes are live, which is what lets the state mint and the refusal
# of a bad state be driven locally without a real consent screen.
GOOGLE_CLIENT_ID=your-dev-client-id.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=your-dev-client-secret
GOOGLE_CALLBACK_URL=http://localhost:${GATEWAY_PORT}/v1/auth/google/callback
# Where the Google callback and the support handoff send the browser: velista on
# its own origin, where its mount is empty, so the locale is the first segment.
# The clusters use the same shape (https://velista.app/{locale}). {locale} is
# substituted with a supported locale, and the gateway appends auth/callback or
# auth/impersonate.
APP_BASE_URL=http://localhost:${VELISTA_PORT}/{locale}
# The byte cap the spoken turn route's multipart interceptor enforces (plan
# 0041). The gateway is where an upload is actually refused, so the number lives
# here as well as in the assistant's env.
ASSISTANT_AUDIO_MAX_BYTES=2097152
# Voice comments (plan 0045), a different route with its own cap. It is set on
# the multipart interceptor here, which is the only place a byte cap is actually
# a cap, and core checks the same number again on the far side of the broker.
# Both files carry it, so a slot cannot end up with a gateway that accepts what
# core refuses.
VOICE_COMMENT_MAX_BYTES=2097152
# Empty falls back to the contract's list, which is what browsers really produce:
# WebM/Opus in Chrome, Ogg/Opus in Firefox, MP4/AAC in Safari.
VOICE_COMMENT_CONTENT_TYPES=
# Above the assistant's own 110 s for a comment (plan 0235, section 6.2).
VOICE_COMMENT_TRANSCRIBE_TIMEOUT_MS=120000
# The byte cap on an uploaded HarvestDocument (plan 0086, section 10). The
# gateway is created with no built in body parser so this one route can have a
# limit of its own; every other JSON body stays at Express's 100 KB. Ten
# megabytes because the file is not only a leaflet: the two committed El Jamon
# extractions are 337 KB and 349 KB, and a finished walk of a chain's 4,232
# products exports one that a cluster which may not crawl then imports.
HARVESTER_FILE_IMPORT_MAX_BYTES=10485760
# The oldest client build this deployment serves (velista plan 0034, D5). Empty
# switches the whole mechanism off, which is how both clusters run and what a
# local stack wants: no header advertised and no request refused. Set it to a
# semantic version to exercise the retirement path, and note the value is
# validated at boot, so a typo fails the process rather than retiring nobody.
MIN_CLIENT_VERSION=
# Scales every rate limit at once (plan 0004, section 8). The numbers in the code
# are sized for one honest client on the internet, and this machine is not that:
# a browser, the e2e suites, the seeding scripts and the curation CLI reach one
# gateway from one address and therefore share one bucket, so five logins a
# minute is spent by a CLI that signs in on every run and the next real login is
# refused. Twenty is loose enough that nothing local meets a limit and still a
# limit, so a runaway loop is stopped. Absent means 1, which is how both clusters
# run; no values file carries this key.
THROTTLE_MULTIPLIER=20
EOF
  telemetry_env gateway
  } | merge_env "$root/apps/luna-shopper-backend/gateway/.env" "${DERIVED_KEYS[gateway]} $TELEMETRY_DERIVED"

  {
  cat <<EOF
# Generated by luna-slot.sh (slot ${slot}). Git ignored.
AUTH_JWT_PUBLIC_KEY_FILE=./apps/luna-shopper-backend/secrets/jwt.pub
PORT=${REALTIME_PORT}
EOF
  telemetry_env realtime
  } | merge_env "$root/apps/luna-shopper-backend/realtime/.env" "${DERIVED_KEYS[realtime]} $TELEMETRY_DERIVED"

  {
  cat <<EOF
# Generated by luna-slot.sh (slot ${slot}). Git ignored.
AUTH_DB_URL=postgres://luna_auth:luna_auth@localhost:${AUTH_DB_PORT}/luna_auth
AUTH_JWT_PRIVATE_KEY_FILE=./apps/luna-shopper-backend/secrets/jwt.key
AUTH_JWT_PUBLIC_KEY_FILE=./apps/luna-shopper-backend/secrets/jwt.pub
AUTH_JWT_KID=dev-1
ACCESS_TOKEN_TTL=15m
REFRESH_TOKEN_TTL=30d
# The operator identity (plan 0071). Auth holds the private half and nothing else
# does, exactly as with the pair above.
ADMIN_JWT_PRIVATE_KEY_FILE=./apps/luna-shopper-backend/secrets/admin-jwt.key
ADMIN_JWT_PUBLIC_KEY_FILE=./apps/luna-shopper-backend/secrets/admin-jwt.pub
ADMIN_JWT_KID=dev-admin-1
ADMIN_ACCESS_TOKEN_TTL=15m
ADMIN_LOGIN_LOCKOUT_THRESHOLD=5
ADMIN_LOGIN_LOCKOUT_WINDOW=15m
# On locally and nowhere else, and the two values have to agree with the
# gateway's: turning it on there and leaving it off here is a login that asks
# auth for a token it will refuse to mint. Auth is the half that refuses to boot
# with it on against a non local database, which is what makes the local default
# safe to state here rather than something each developer has to opt into.
ADMIN_DEV_AUTOLOGIN=true
ADMIN_DEV_AUTOLOGIN_USERNAME=dev-admin
# Support sessions (plan 0194): an operator opens the app as a user. On in a
# slot, so a developer can use it. Auth alone reads it, and it is the same on
# every slot, so it is not a derived key: a false set by hand is kept.
IMPERSONATION_ENABLED=true
SMTP_HOST=localhost
SMTP_PORT=${SMTP_PORT}
SMTP_USER=
SMTP_PASS=
MAIL_FROM=Luna Shopper <no-reply@luna.localhost>
# Where a confirmation mail sends the reader. velista's **own** origin, not the
# shell's, so a local link has the same shape production sends: on velista.app the
# app is standalone and the mount is empty, and 4205 is that same app on this
# machine (plan 0013). \`auth/verify\` is the route the app really has; the
# \`/verify-email\` this used to name matched nothing and every link 404'd.
#
# No locale segment, on purpose. \`localeGuard\` inserts one in front of a path that
# has none and carries the query string with it, so the link opens at
# \`/{locale}/auth/verify?token=...\` in the reader's own language.
MAIL_VERIFY_BASE_URL=http://localhost:${VELISTA_PORT}/auth/verify
# The reset page of velista plan 0148, beside \`auth/verify\` and with no locale
# segment for the same reason. The sign in link of the mail is this URL with
# \`&mode=sign-in\` after the token (backend plan 0210).
MAIL_RESET_BASE_URL=http://localhost:${VELISTA_PORT}/auth/reset-password
GOOGLE_CLIENT_ID=your-dev-client-id.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=your-dev-client-secret
GOOGLE_CALLBACK_URL=http://localhost:${GATEWAY_PORT}/auth/google/callback
# How long a guest participant's token is good for. Short on purpose, and worth
# knowing the number when testing a shared link: the guest is signed out again
# after it, and the handshake is what issues a fresh one.
PARTICIPANT_TOKEN_TTL=15m
# The orphan user reaper. It runs on a schedule inside auth, so it runs against
# whatever database this slot points at, which is why the switch is stated here
# rather than left to its default: a background job that deletes rows should be
# visible in the file that configures the service.
ORPHAN_REAPER_ENABLED=true
ORPHAN_USER_GRACE=30d
ORPHAN_REAPER_INTERVAL=1h
ORPHAN_REAPER_BATCH=200
PORT=${AUTH_PORT}
EOF
  telemetry_env auth
  } | merge_env "$root/apps/luna-shopper-backend/auth/.env" "${DERIVED_KEYS[auth]} $TELEMETRY_DERIVED"

  {
  cat <<EOF
# Generated by luna-slot.sh (slot ${slot}). Git ignored.
CORE_DB_URL=postgres://luna_core:luna_core@localhost:${CORE_DB_PORT}/luna_core
AUTH_JWT_PUBLIC_KEY_FILE=./apps/luna-shopper-backend/secrets/jwt.pub
# The operator public key (plan 0074). Core verifies an admin token itself before
# answering any back office subject, so it needs the public half like catalog and
# the harvester do. Required at boot: without it core refuses to start rather
# than serving admin reads it cannot gate.
ADMIN_JWT_PUBLIC_KEY_FILE=./apps/luna-shopper-backend/secrets/admin-jwt.pub
PORT=${CORE_PORT}
# The same two numbers the gateway is running with (plan 0045, section 6). Core
# owns the bytea a recording is written into, so it refuses a payload that
# reached the broker without passing the interceptor.
VOICE_COMMENT_MAX_BYTES=2097152
VOICE_COMMENT_CONTENT_TYPES=
# One number, two readers (plans 0052 and 0059): a live basket older than this
# claims none of its lines, and the sweep finishes it at the same age.
BASKET_CLAIM_WINDOW=60h
BASKET_SWEEP_ENABLED=true
BASKET_SWEEP_INTERVAL=1h
BASKET_SWEEP_BATCH=100
# The zone reaper, the other scheduled job core runs. Stated for the same reason
# as auth's orphan reaper: it deletes rows from this slot's database on a timer,
# so the switch belongs in the file that configures the service and not only in a
# default nobody reads.
ZONE_REAPER_ENABLED=true
ZONE_DELETION_GRACE=7d
ZONE_REAPER_INTERVAL=1h
ZONE_REAPER_BATCH=200
# How far a postal code reaches for its neighbours (plan 0062). The per country
# list wins for a country it names, and anything else takes the single number:
# PROFILE_NEARBY_RADIUS_BY_COUNTRY=es=2000,bo=5000
PROFILE_NEARBY_RADIUS_METRES=2000
PROFILE_NEARBY_RADIUS_BY_COUNTRY=
# How far a device may be from a centroid and still be placed in that code
# (velista plan 0058). Beyond it the screen offers typing the code instead, which
# is a path worth being able to force by lowering this.
PROFILE_LOCATION_MAX_DISTANCE_METRES=10000
# Stamp the tour as seen on every account created on this slot, so that a new
# account never opens it. On here and off everywhere else: set it to false to
# work on the tour itself (velista plan 0099).
NEW_ACCOUNTS_SKIP_TOUR=true
EOF
  telemetry_env core
  } | merge_env "$root/apps/luna-shopper-backend/core/.env" "${DERIVED_KEYS[core]} $TELEMETRY_DERIVED"

  # The uuid the harvester writes to catalog as (plan 0038, section 4.1). It has
  # to appear in BOTH files: catalog gates every write on its allowlist, and the
  # harvester sends this id on every call it makes. A fixed dev constant rather
  # than a generated one, so the two files cannot drift apart and a developer can
  # recognise it in a log.
  local HARVESTER_ACTOR_ID='ac700000-0000-4000-a000-000000000001'

  {
  cat <<EOF
# Generated by luna-slot.sh (slot ${slot}). Git ignored.
CATALOG_DB_URL=postgres://luna_catalog:luna_catalog@localhost:${CATALOG_DB_PORT}/luna_catalog
AUTH_JWT_PUBLIC_KEY_FILE=./apps/luna-shopper-backend/secrets/jwt.pub
# Writing the catalog by hand is now a matter of holding an admin token, not of
# listing a uuid (plan 0072): create an admin and log in, and catalog verifies
# the signature itself against this key.
ADMIN_JWT_PUBLIC_KEY_FILE=./apps/luna-shopper-backend/secrets/admin-jwt.pub
# The harvester is a service and not an admin, so its actor id goes on this list
# instead. It is the only member, and it stays put when admins come and go.
SERVICE_ACTOR_IDS=${HARVESTER_ACTOR_ID}
# How far a shop may be from a postal code's centroid and still be derived into
# that code. Comfortably larger than core's nearby radius, and separate from it on
# purpose: a shop at the edge of a code is still that code's shop.
POSTAL_CODE_DERIVE_MAX_METRES=5000
PORT=${CATALOG_PORT}
EOF
  telemetry_env catalog
  } | merge_env "$root/apps/luna-shopper-backend/catalog/.env" "${DERIVED_KEYS[catalog]} $TELEMETRY_DERIVED"

  # The harvester (plan 0038). HARVEST_ENABLED is FALSE here, exactly as it is in
  # every cluster: bringing the service up is not the same decision as letting it
  # fetch from a third party. Flip it by hand when you actually want a run, and
  # read section 8.1 first. The chain you want is a second decision and it is not
  # in this file: turn its `supermarket_sources` row on from the back office
  # (plan 0083).
  {
  cat <<EOF
# Generated by luna-slot.sh (slot ${slot}). Git ignored.
HARVESTER_DB_URL=postgres://luna_harvester:luna_harvester@localhost:${HARVESTER_DB_PORT}/luna_harvester
AUTH_JWT_PUBLIC_KEY_FILE=./apps/luna-shopper-backend/secrets/jwt.pub
# Every harvester subject is gated on a valid admin token (plan 0072), so this
# key is what makes the service reachable at all rather than only its writes.
ADMIN_JWT_PUBLIC_KEY_FILE=./apps/luna-shopper-backend/secrets/admin-jwt.pub
HARVESTER_ACTOR_ID=${HARVESTER_ACTOR_ID}
HARVEST_ENABLED=false
# Whether a due schedule starts its preset by itself (plan 0206). False on every
# slot, as in staging: production is the one place schedules fire.
HARVEST_SCHEDULER_ENABLED=false
# Whether a shopper can make this slot fetch one product's price (plan 0216).
# False on every slot. Not slot derived, so not in DERIVED_KEYS: turn it on by
# hand for a refresh you mean to make, and a second run keeps your edit.
HARVEST_REFRESH_ENABLED=false
# What a run actually does once the switch above is on. Every one of these is
# stated in the chart's ConfigMap too, and they are the knobs a local run wants
# within reach: the pace it fetches at, how much work one run plans, and when a
# stalled or badly failing run is given up on.
#
# HARVEST_DEFAULT_MAX_RPS is the one to think about before starting a run.
# It is a third party's storefront, and the user agent below is how they can tell
# who is asking, so keep it honest and keep the rate polite.
HARVEST_USER_AGENT=LunaShopper/0.1 (+https://velista.app; personal price comparison; contact@velista.app)
HARVEST_BATCH_SIZE=200
HARVEST_DEFAULT_WORKERS=4
HARVEST_DEFAULT_MAX_RPS=4
HARVEST_STALE_AFTER=900
HARVEST_FAILURE_RATIO=0.25
# The postal code discovery queue (plan 0063). HARVEST_DISCOVERY_RADIUS is NOT
# core's PROFILE_NEARBY_RADIUS_METRES and must not be given one key with it: that
# one decides which codes a person shops in, this one how far around a code's
# centre to look for shops.
HARVEST_DISCOVERY_RADIUS=5000
HARVEST_DISCOVERY_COOLDOWN_DAYS=30
HARVEST_DISCOVERY_MAX_ATTEMPTS=3
HARVEST_DISCOVERY_POLL_SECONDS=60
# The same key catalog reads, and deliberately the same value (plan 0097,
# section 3): a store discovery run asks catalog for the nearest centroid of a
# place OpenStreetMap did not tag, so the shop and the place it was imported from
# would otherwise be able to land in different codes.
POSTAL_CODE_DERIVE_MAX_METRES=5000
# Empty means each client's own built in endpoint, which is what a real run wants.
# Point one at a local recording to exercise the fetch path without leaving the
# machine; the fixture backed tests never reach any of them.
MERCADONA_BASE_URL=
OVERPASS_URL=
NOMINATIM_URL=
# The key LIDL ships in its own public store search bundle. Empty means the one
# the library carries, which is the same string; set it when a 401 says it rotated.
LIDL_STORES_API_KEY=
# The owner's alerts (plan 0218). They go to this slot's Mailpit, and only once
# HARVEST_ALERT_EMAIL names somebody: empty here, as in staging, so a slot sends
# nothing by default. It is not a derived key, so an address set to test one
# survives a second run. SMTP_PORT and ENVIRONMENT_NAME are this slot's own.
HARVEST_ALERT_EMAIL=
SMTP_HOST=localhost
SMTP_PORT=${SMTP_PORT}
SMTP_USER=
SMTP_PASS=
MAIL_FROM=Luna Shopper <no-reply@luna.localhost>
ENVIRONMENT_NAME=slot${slot}
ADMIN_APP_BASE_URL=
PORT=${HARVESTER_PORT}
EOF
  telemetry_env harvester
  } | merge_env "$root/apps/luna-shopper-backend/harvester/.env" "${DERIVED_KEYS[harvester]} $TELEMETRY_DERIVED"

  # The assistant (plan 0039). No database url, because it has no database: rule
  # A1 says it reaches application data only through the API with the caller's
  # own token, and the absence of a connection string here is the cheapest place
  # for that to be visible.
  #
  # ANTHROPIC_API_KEY is EMPTY, and leaving it that way is a supported setup:
  # the service boots and /v1/assistant answers 501 not_configured (plan 0026).
  # The suite never needs a key either, because rule A4 forbids any test here
  # from reaching a model provider. Paste your own key in by hand when you want
  # to talk to it. Claude is the only text provider (plan 0236), and the key
  # serves whenever a Claude model is in a chain (plan 0226), which the default
  # chains are. A slot written before plan 0236 keeps its old provider keys,
  # which nothing reads.
  #
  # TRANSCRIBER_URL is derived: this slot's transcriber with --voice, empty
  # without, which is voice off (plan 0235).
  {
  cat <<EOF
# Generated by luna-slot.sh (slot ${slot}). Git ignored.
GATEWAY_INTERNAL_URL=http://localhost:${GATEWAY_PORT}
# Claude answers every turn (plan 0236). It does not hear: the transcriber does
# (TRANSCRIBER_URL below, plan 0235). A key pasted here survives a re-run: none
# of these is derived from the slot.
ANTHROPIC_API_KEY=
# Empty is the provider's own endpoint. Point it at a local stand in to drive the
# turn loop without a key and without leaving the machine.
ANTHROPIC_BASE_URL=
# Empty means the defaults: low and adaptive.
ASSISTANT_CLAUDE_EFFORT=
ASSISTANT_CLAUDE_THINKING=
# The turn job's chain (plan 0226): ids in order of preference, comma separated,
# each [provider:]model. Empty means claude-haiku-5-5 alone, so a pasted
# ANTHROPIC_API_KEY is all a slot needs to answer. A slot written before plan
# 0236 may keep another vendor's model here; the boot log says it was skipped
# and the turn answers 501: blank it.
ASSISTANT_MODEL=
# The safety check of every reply (plan 0236). Empty means on, with Haiku, and
# 112 as the emergency number. ASSISTANT_MODERATION_MODEL is the moderation
# job's chain, written like ASSISTANT_MODEL.
ASSISTANT_MODERATION=
ASSISTANT_MODERATION_MODEL=
ASSISTANT_EMERGENCY_NUMBER=
# Voice input (plan 0235). This slot's transcriber when --up ran with --voice,
# and empty otherwise: the voice route then answers 501 and a voice comment
# settles UNAVAILABLE. Rewritten on every run, because its port is the slot's.
TRANSCRIBER_URL=${TRANSCRIBER_URL}
TRANSCRIBER_TURN_TIMEOUT_MS=45000
TRANSCRIBER_COMMENT_TIMEOUT_MS=110000
ASSISTANT_AUDIO_MAX_BYTES=2097152
ASSISTANT_AUDIO_MIME_TYPES=audio/webm,audio/ogg,audio/mp4,audio/wav,audio/mpeg,audio/aac,audio/flac
ASSISTANT_MAX_TURNS=20
ASSISTANT_MAX_CHARS=8000
ASSISTANT_MAX_TOOL_CALLS=6
ASSISTANT_TURNS_PER_MINUTE=8
ASSISTANT_CONCURRENCY=2
ASSISTANT_RETRY_AFTER_FALLBACK=30
# How long a turn waits on the provider before giving up on it.
ASSISTANT_PROVIDER_TIMEOUT_MS=30000
# Each person's allowance (plan 0234, section 7), the chart's defaults, counted
# in this slot's core. None is derived from the slot, so a number lowered here
# to try a refusal survives a re-run. Money is integer micro dollars.
ASSISTANT_TURNS_PER_DAY=60
ASSISTANT_TURNS_PER_MONTH=600
ASSISTANT_AUDIO_SECONDS_PER_DAY=900
ASSISTANT_AUDIO_SECONDS_PER_MONTH=9000
COMMENT_AUDIO_SECONDS_PER_DAY=1800
COMMENT_AUDIO_SECONDS_PER_MONTH=18000
ASSISTANT_COST_PER_DAY_MICRO_USD=100000
ASSISTANT_COST_PER_MONTH_MICRO_USD=1000000
ASSISTANT_TURNS_PER_DAY_GUEST=20
ASSISTANT_TURNS_PER_MONTH_GUEST=100
ASSISTANT_AUDIO_SECONDS_PER_DAY_GUEST=300
ASSISTANT_AUDIO_SECONDS_PER_MONTH_GUEST=1500
COMMENT_AUDIO_SECONDS_PER_DAY_GUEST=600
COMMENT_AUDIO_SECONDS_PER_MONTH_GUEST=3000
ASSISTANT_COST_PER_DAY_MICRO_USD_GUEST=40000
ASSISTANT_COST_PER_MONTH_MICRO_USD_GUEST=200000
ASSISTANT_DEPLOYMENT_COST_PER_DAY_MICRO_USD=3000000
ASSISTANT_DEPLOYMENT_COST_PER_MONTH_MICRO_USD=30000000
ASSISTANT_TURN_RESERVE_MICRO_USD=20000
ASSISTANT_ALLOWANCE_TIMEZONE=UTC
PORT=${ASSISTANT_PORT}
EOF
  telemetry_env assistant
  } | merge_env "$root/apps/luna-shopper-backend/assistant/.env" "${DERIVED_KEYS[assistant]} $TELEMETRY_DERIVED"

  # --- the test profile's databases ------------------------------------------
  #
  # One file per migrated service, holding nothing but that service's connection
  # string (plan 0013, section 3.1). `apps/luna-shopper-backend/tools/db/env.js`
  # loads it FIRST when LUNA_ENV=test is set, and dotenv keeps the first value it
  # sees, so switching a db target between this slot's real data and its test
  # database is a pure connection string swap with no branching anywhere.
  #
  # Generated here rather than copied from the committed `.env.test.example`
  # siblings, because those name slot 0's ports: on any other slot they point at
  # the wrong database, or at a port nothing is listening on.
  merge_env "$root/apps/luna-shopper-backend/auth/.env.test" "${DERIVED_KEYS[auth-test]}" <<EOF
# Generated by luna-slot.sh (slot ${slot}). Git ignored. Run any db target with
# LUNA_ENV=test to use it, after bringing the profile up:
#   bash k8s/e2e/luna-shopper-backend/stack.sh -p test up
AUTH_DB_URL=postgres://luna_auth:luna_auth@localhost:${AUTH_DB_TEST_PORT}/luna_auth_test
EOF

  merge_env "$root/apps/luna-shopper-backend/core/.env.test" "${DERIVED_KEYS[core-test]}" <<EOF
# Generated by luna-slot.sh (slot ${slot}). Git ignored. See auth/.env.test.
CORE_DB_URL=postgres://luna_core:luna_core@localhost:${CORE_DB_TEST_PORT}/luna_core_test
EOF

  merge_env "$root/apps/luna-shopper-backend/catalog/.env.test" "${DERIVED_KEYS[catalog-test]}" <<EOF
# Generated by luna-slot.sh (slot ${slot}). Git ignored. See auth/.env.test.
CATALOG_DB_URL=postgres://luna_catalog:luna_catalog@localhost:${CATALOG_DB_TEST_PORT}/luna_catalog_test
EOF

  merge_env "$root/apps/luna-shopper-backend/harvester/.env.test" "${DERIVED_KEYS[harvester-test]}" <<EOF
# Generated by luna-slot.sh (slot ${slot}). Git ignored. See auth/.env.test.
HARVESTER_DB_URL=postgres://luna_harvester:luna_harvester@localhost:${HARVESTER_DB_TEST_PORT}/luna_harvester_test
EOF

  # A releasing --down renders these same templates to strip the derived keys out
  # of them, and has nothing to announce: the slot is being given back, not taken.
  [[ "$MERGE_MODE" == 'strip' ]] && return 0

  local headline="Configured this worktree for Luna Shopper slot ${slot}."
  if [[ -n "$EPHEMERAL" ]]; then
    headline="Rendered Luna Shopper slot ${slot} into ${EPHEMERAL_DIR}. This checkout is unchanged."
  fi

  cat <<EOF

${headline}
  compose project : ${project}
  auth-db         : localhost:${AUTH_DB_PORT}      core-db  : localhost:${CORE_DB_PORT}
  catalog-db      : localhost:${CATALOG_DB_PORT}
  harvester-db    : localhost:${HARVESTER_DB_PORT}
  test databases  : auth ${AUTH_DB_TEST_PORT}  core ${CORE_DB_TEST_PORT}  catalog ${CATALOG_DB_TEST_PORT}  harvester ${HARVESTER_DB_TEST_PORT}
                    (the \`test\` compose profile, and each service's .env.test)
  nats            : localhost:${NATS_PORT} (mon ${NATS_MON_PORT})
  redis           : localhost:${REDIS_PORT}
  smtp / mailpit  : localhost:${SMTP_PORT} / http://localhost:${MAILPIT_UI_PORT}
  gateway ${GATEWAY_PORT}   realtime ${REALTIME_PORT}   auth ${AUTH_PORT}   core ${CORE_PORT}   catalog ${CATALOG_PORT}   harvester ${HARVESTER_PORT}   assistant ${ASSISTANT_PORT}
  transcriber     : localhost:${TRANSCRIBER_PORT} ($([[ -n "$VOICE" ]] && echo 'on, --voice' || echo 'off; --up --voice runs it'))
  otlp http/grpc  : localhost:${OTLP_HTTP_PORT} / ${OTLP_GRPC_PORT}
  jaeger / graf   : http://localhost:${JAEGER_UI_PORT} / http://localhost:${GRAFANA_PORT}
  prometheus      : http://localhost:${PROMETHEUS_PORT}
  cors            : every front end slot (0..${MAX_SLOT}), shell and velista origins both.
                    Any Angular slot can call this backend, and several can at once.
  app links       : Angular slot ${app_slot}, velista at http://localhost:${VELISTA_PORT}/{locale}
                    (${APP_SLOT_WHY:-as recorded})
                    For the Google callback, the support handoff and the mail
                    links only, which can name just one.
                    Change it with --app-slot <n>; clear a named one with --app-slot auto.

Start the whole thing (compose, migrations, all seven services):
  bash k8s/e2e/luna-shopper-backend/luna-slot.sh --up

Or just the infrastructure, the way it has always worked:
  docker compose --env-file ${SLOT_ENV} \\
    -f k8s/e2e/luna-shopper-backend/compose.yml up -d
EOF
}

# The lowest slot no other worktree claims and nothing is listening on. Both
# conditions matter: a claim with nothing running is a worktree that is configured
# but idle and would collide the moment it starts, and an open port with no claim
# is something outside this repository that would collide right now. A slot that
# is locked, or held by a live ephemeral record, is passed over too.
find_free_slot() {
  local -A claimed=()
  local wt s self
  self="$(cd "$root" && pwd)"
  while IFS= read -r wt; do
    [[ -n "$wt" ]] || continue
    [[ "$(cd "$wt" 2>/dev/null && pwd)" == "$self" ]] && continue
    s="$(slot_of_worktree "$wt")"
    [[ -n "$s" ]] && claimed[$s]="$wt"
  done < <(worktree_paths)

  # Why each slot was passed over, kept so that running out can say so. The four
  # causes have different fixes, and one message for all of them is not enough.
  local -A why=()
  local slot busy state port
  local -a ports
  for (( slot = MIN_AUTO_SLOT; slot <= MAX_SLOT; slot++ )); do
    if [[ -n "${claimed[$slot]:-}" ]]; then
      why[$slot]="claimed by ${claimed[$slot]}"
      continue
    fi
    # A locked slot is holding databases somebody kept on purpose. Inheriting them
    # is a decision, so --auto never makes it: naming the number is what does.
    if locked "$slot"; then
      why[$slot]="locked (databases kept) by $(lock_note "$slot")"
      continue
    fi
    # A stale record is no reason to pass a slot over: its caller is gone and
    # its ports are closed, which is what the probe below checks again.
    case "$(record_state "$slot")" in
      live | pending)
        why[$slot]="held by $(record_note "$slot")"
        continue
        ;;
    esac
    mapfile -t ports < <(slot_ports "$slot")
    busy=0
    while IFS=$'\t' read -r port state; do
      if [[ "$state" != "closed" ]]; then
        (( busy )) || why[$slot]="port ${port} is ${state}, and no checkout of this repository claims it"
        busy=1
      fi
    done < <(probe_ports "${ports[@]}")
    if (( ! busy )); then echo "$slot"; return 0; fi
  done

  echo "no free Luna slot in ${MIN_AUTO_SLOT}..${MAX_SLOT}. Every one, and why:" >&2
  for (( slot = MIN_AUTO_SLOT; slot <= MAX_SLOT; slot++ )); do
    printf '  %-2s %s\n' "$slot" "${why[$slot]:-unavailable}" >&2
  done
  echo "(slot 0 is the developer's own, and --auto never takes it)" >&2
  echo >&2
  echo "The four causes have different fixes:" >&2
  echo "  claimed    that worktree still holds the number. --down in it gives the slot" >&2
  echo "             back now; --down --keep-slot is what holds one on purpose." >&2
  echo "  locked     its databases were kept deliberately. --up <n> takes the slot AND" >&2
  echo "             those databases; --unlock <n> frees the number and leaves them." >&2
  echo "  held       an --ephemeral run has it. --ephemeral --down <n> gives it back." >&2
  echo "  listening  something outside this repository has the port, so no --down" >&2
  echo "             anywhere will free it." >&2
  echo >&2
  echo "STOP HERE AND ASK THE USER which slot to take. Do not improvise a port: a port" >&2
  echo "outside the band is a collision with the software this scheme was moved away" >&2
  echo "from, and it will not be found by --list." >&2
  return 1
}

require_config() {
  [[ -f "$SLOT_ENV" ]] || return 1
  # shellcheck disable=SC1090
  . "$SLOT_ENV"
  [[ -n "${LUNA_SLOT:-}" ]]
}

# The front end this worktree's descriptor records its links pointing at, or
# nothing. resolve_app_slot decides whether a re-run keeps it.
current_app_slot() {
  local value=''
  if [[ -f "$SLOT_ENV" ]]; then
    value="$(sed -n 's/^LUNA_APP_SLOT=\([0-9]\+\)[[:space:]]*$/\1/p' "$SLOT_ENV" | head -n 1)"
  fi
  echo "$value"
}

# "<front end slot> <backend slot>" from the ng-slot claim of a worktree, or
# nothing. ng-slot.sh writes both into tools/dev/.env.ng-slot, and --down there
# deletes the file. A claim proves only that somebody took the slot, not that
# anything serves it (`ng-slot --down --keep-slot` keeps the file, and a dev
# server that died leaves it behind), so resolve_app_slot probes the velista port
# of what this returns before it believes it.
ng_pairing_of_worktree() {
  local file="$1/tools/dev/.env.ng-slot" ng backend
  [[ -f "$file" ]] || return 0
  ng="$(sed -n 's/^NG_SLOT=\([0-9]\+\)[[:space:]]*$/\1/p' "$file" | head -n 1)"
  backend="$(sed -n 's/^NG_BACKEND_SLOT=\([0-9]\+\)[[:space:]]*$/\1/p' "$file" | head -n 1)"
  [[ -n "$ng" && -n "$backend" ]] && echo "$ng $backend"
  return 0
}

# True when velista listens on front end slot $1. Only "open" counts: a link to a
# claimed slot whose server does not answer lands on nothing.
velista_listening() {
  [[ "$(probe_ports "$(frontend_port velista "$1")" | cut -f2)" == 'open' ]]
}

# Which front end slot the singular URLs of luna slot $1 name. $2 is an
# --app-slot from the command line: a number, `auto`, or empty.
#
# It sets three globals rather than echoing, because the caller needs all three:
# APP_SLOT, APP_SLOT_CHOSEN (1 when a person named it) and APP_SLOT_WHY.
#
# The rule, first match wins:
#
#   1. --app-slot <n>.
#   2. An --app-slot this descriptor recorded (LUNA_APP_SLOT_CHOSEN=1). A choice
#      somebody made survives a re-run and a slot move. `--app-slot auto` skips
#      this step, which is how a recorded choice is cleared. A descriptor written
#      before LUNA_APP_SLOT_CHOSEN existed has no marker, so its LUNA_APP_SLOT is
#      treated as worked out and resolved again.
#   3. Slot 0 names front end slot 0. Slot 0 is the developer's and nothing moves
#      it: a worker records NG_BACKEND_SLOT=0 whenever no gateway listens, and the
#      developer's own .env.ng-slot is optional, so the pairing rules below would
#      otherwise hand slot 0's links to whichever worker came first.
#   4. The front end slot of this same worktree, when its velista points at this
#      backend and listens. The same pairing ng-slot's detect_backend_slot makes
#      from the other side: same worktree, not same number.
#   5. The lowest front end slot of any worktree whose velista points at this
#      backend and listens. Several front ends may share one backend and a link
#      can name one, so the lowest is a pick, and the summary says which others
#      there were.
#   6. The front end slot with this backend's number. Nothing live points here,
#      so this is a guess, but a guess on this slot's band and never slot 0's
#      ports for a slot that is not 0.
#
# Rules 3 to 6 are worked out again on every run, so after a front end pairs
# with a backend that is already up, `--restart` in the backend's worktree
# repoints the links (and restarts gateway and auth, which hold them).
resolve_app_slot() {
  local slot="$1" explicit="$2"
  APP_SLOT=''
  APP_SLOT_CHOSEN=''
  APP_SLOT_WHY=''

  if [[ -n "$explicit" && "$explicit" != 'auto' ]]; then
    APP_SLOT="$explicit"
    APP_SLOT_CHOSEN=1
    APP_SLOT_WHY='named with --app-slot'
    return 0
  fi

  local recorded
  recorded="$(current_app_slot)"
  if [[ "$explicit" != 'auto' && -n "$recorded" ]] \
    && grep -q '^LUNA_APP_SLOT_CHOSEN=1[[:space:]]*$' "$SLOT_ENV" 2>/dev/null; then
    APP_SLOT="$recorded"
    APP_SLOT_CHOSEN=1
    APP_SLOT_WHY='the --app-slot this slot recorded'
    return 0
  fi

  if [[ "$slot" == 0 ]]; then
    APP_SLOT=0
    APP_SLOT_WHY="slot 0 is the developer's, so its links open front end slot 0"
    return 0
  fi

  local pairing ng backend
  local -a stale=()
  pairing="$(ng_pairing_of_worktree "$root")"
  if [[ -n "$pairing" ]]; then
    read -r ng backend <<< "$pairing"
    if [[ "$backend" == "$slot" ]]; then
      if velista_listening "$ng"; then
        APP_SLOT="$ng"
        APP_SLOT_WHY="this worktree's front end slot ${ng} points its velista here"
        return 0
      fi
      stale+=("$ng")
    fi
  fi

  local wt
  local -a paired=()
  while IFS= read -r wt; do
    [[ -n "$wt" ]] || continue
    pairing="$(ng_pairing_of_worktree "$wt")"
    [[ -n "$pairing" ]] || continue
    read -r ng backend <<< "$pairing"
    [[ "$backend" == "$slot" ]] || continue
    [[ " ${stale[*]} " == *" $ng "* || " ${paired[*]} " == *" $ng "* ]] && continue
    if velista_listening "$ng"; then
      paired+=("$ng")
    else
      stale+=("$ng")
    fi
  done < <(worktree_paths)

  local skipped=''
  if (( ${#stale[@]} )); then
    skipped="$(printf '%s\n' "${stale[@]}" | sort -n -u | paste -sd ' ' -)"
    skipped="; skipped front end slot(s) ${skipped}: claimed, but velista does not listen"
  fi

  if (( ${#paired[@]} )); then
    mapfile -t paired < <(printf '%s\n' "${paired[@]}" | sort -n -u)
    APP_SLOT="${paired[0]}"
    if (( ${#paired[@]} == 1 )); then
      APP_SLOT_WHY="front end slot ${APP_SLOT} points its velista here${skipped}"
    else
      APP_SLOT_WHY="the lowest of the front end slots pointing here: ${paired[*]}${skipped}"
    fi
    return 0
  fi

  APP_SLOT="$slot"
  APP_SLOT_WHY="no listening front end slot points here; the one with this number${skipped}"
}

# --- up ----------------------------------------------------------------------

# The PORT a service will listen on, read back from the .env this script wrote for
# it. One source of truth: nothing passes a port on the command line, so a service
# and the wait that watches for it cannot disagree.
service_port() {
  local file="$root/apps/luna-shopper-backend/$1/.env"
  # An --ephemeral run wrote no .env, and the one on disk is another slot's.
  [[ -n "$EPHEMERAL" ]] && file="$(ephemeral_target "$file")"
  sed -n "s/^PORT=\([0-9]\+\)[[:space:]]*$/\1/p" "$file" 2>/dev/null | head -n 1
}

# The services a `--services a,b` names, or all of them when it names none.
#
# `--up` and `--restart` both take the list, so the parsing and the "unknown
# service" refusal live here rather than in each of them. The second argument is
# the name of an array in the caller.
resolve_services() {
  local csv="$1"
  local -n _wanted="$2"
  local svc

  if [[ -z "$csv" ]]; then
    _wanted=("${SERVICES[@]}")
    return 0
  fi

  IFS=',' read -r -a _wanted <<< "$csv"
  for svc in "${_wanted[@]}"; do
    [[ " ${SERVICES[*]} " == *" $svc "* ]] || {
      echo "unknown service '$svc'; known: ${SERVICES[*]}" >&2; return 2; }
  done
}

# Start each named service in the background and collect the ports to wait on.
# Both arguments are names of arrays in the caller, so the ports come back without
# a subshell swallowing the jobs.
serve_services() {
  local -n _svcs="$1"
  local -n _ports="$2"
  local svc port state

  mkdir -p "$RUN_DIR"
  for svc in "${_svcs[@]}"; do
    port="$(service_port "$svc")"
    if [[ -z "$port" ]]; then
      echo "no PORT in apps/luna-shopper-backend/$svc/.env; rerun luna-slot.sh ${LUNA_SLOT:-<slot>}" >&2
      return 1
    fi

    state="$(probe_ports "$port" | cut -f2)"
    if [[ "$state" != "closed" ]]; then
      echo "port $port ($svc, slot ${LUNA_SLOT:-?}) is already $state; run --down or --restart" >&2
      describe_port_holder "$port" >&2
      return 1
    fi

    echo "==> serving $svc on :$port  (log: $RUN_DIR/$svc.log)"
    if [[ -n "$EPHEMERAL" ]]; then
      # The subshell is the isolation: this slot's values are exported into it
      # and nowhere else, and `exec` puts the command in the place of the shell
      # so the recorded pid is the one stop_services would have recorded anyway.
      (
        export_service_env "$svc"
        exec npx nx run "luna-shopper-backend-$svc:serve"
      ) > "$RUN_DIR/$svc.log" 2>&1 &
    else
      npx nx run "luna-shopper-backend-$svc:serve" > "$RUN_DIR/$svc.log" 2>&1 &
    fi
    echo $! > "$RUN_DIR/$svc.pid"
    disown $! 2>/dev/null || true
    _ports+=("$port")
  done
}

wait_for_ports() {
  local timeout="$1"; shift
  local -a ports=("$@")
  local deadline=$(( SECONDS + timeout ))
  local pending port state

  while (( SECONDS < deadline )); do
    pending=0
    while IFS=$'\t' read -r port state; do
      [[ "$state" == "open" ]] || pending=$(( pending + 1 ))
    done < <(probe_ports "${ports[@]}")
    (( pending == 0 )) && return 0
    sleep 2
  done
  return 1
}

# --- the transcriber (plan 0235) ------------------------------------------------
#
# A container, built from the checkout, under the `voice` profile of
# compose.apps.yml. Named explicitly on every call, so the profile never starts
# the six service images that file also describes. Its models live on one
# EXTERNAL volume that every slot shares, so a second slot costs no second 2 GB
# download, and a --down never deletes it.
TRANSCRIBER_VOLUME=luna-transcriber-models

transcriber_compose() {
  docker compose --env-file "$SLOT_ENV" -f "$here/compose.yml" \
    -f "$here/compose.apps.yml" --profile voice "$@"
}

# Whether the slot's descriptor says --voice started the transcriber.
recorded_voice() {
  [[ -f "$SLOT_ENV" ]] || return 0
  sed -n 's/^LUNA_VOICE=\(1\)[[:space:]]*$/\1/p' "$SLOT_ENV" | head -n 1
}

start_transcriber() {
  if ! docker volume inspect "$TRANSCRIBER_VOLUME" > /dev/null 2>&1; then
    echo "==> creating the shared model volume $TRANSCRIBER_VOLUME"
    echo "    The first start downloads about 2 GB of models into it. To copy a"
    echo "    models folder in instead, see apps/luna-shopper-backend/transcriber/README.md."
    docker volume create "$TRANSCRIBER_VOLUME" > /dev/null
  fi
  echo "==> starting the transcriber on :$(luna_port transcriber "$LUNA_SLOT") (two CPUs, about 2.5 GB)"
  echo "    It is ready once both models are in memory: seconds from the volume,"
  echo "    minutes on the first start."
  transcriber_compose up -d --wait transcriber
}

# Removes the container and keeps the volume. Quiet, because it runs on every
# --down and on an --up without --voice, where usually there is nothing to stop.
stop_transcriber() {
  transcriber_compose rm --stop --force transcriber > /dev/null 2>&1 || true
}

up() {
  local requested_slot="$1" profile="$2" timeout="$3" app_slot="$4" services_csv="$5"

  # The compose stack is always the whole of it, because the databases are cheap
  # beside the seven Node processes and a service started later would find its
  # own missing. Only the services are narrowed, and a name that is not one of
  # them is refused here, before anything is written or started.
  local -a wanted=()
  resolve_services "$services_csv" wanted || return $?

  # What the slot's assistant was started with, read before this run rewrites
  # the descriptor (plan 0235).
  local had_voice
  had_voice="$(recorded_voice)"

  # An ephemeral slot takes nothing that somebody else holds: not a number a
  # worktree claims, not the databases a lock keeps, and not a slot another
  # ephemeral run holds. The ordinary mode takes a locked slot when it is named,
  # but it takes it for a worktree that will then claim it. An ephemeral run
  # claims nothing, and it would leave the databases with no owner at all.
  if [[ -n "$EPHEMERAL" ]]; then
    local wt claimants=''
    while IFS= read -r wt; do
      [[ -n "$wt" ]] || continue
      [[ "$(slot_of_worktree "$wt")" == "$requested_slot" ]] && claimants+="  $wt"$'\n'
    done < <(worktree_paths)
    if [[ -n "$claimants" ]]; then
      echo "Luna Shopper slot $requested_slot is claimed by:" >&2
      printf '%s' "$claimants" >&2
      echo "Nothing was started. Pick a slot --list does not print." >&2
      return 1
    fi
    if locked "$requested_slot"; then
      echo "Luna Shopper slot $requested_slot is locked, databases kept, by $(lock_note "$requested_slot")." >&2
      echo "Nothing was started. Pick a slot --list does not print." >&2
      return 1
    fi
    take_record "$requested_slot" || return 1
  fi

  # --auto in a worktree that already holds a claim keeps that number rather than
  # taking a fresh one. Taking a fresh one abandons whatever is still running on
  # the old number, which is what stopped `--up --auto` being the one command an
  # agent can always run.
  if [[ "$requested_slot" == 'auto' ]]; then
    if require_config; then
      echo "==> this worktree already holds Luna Shopper slot ${LUNA_SLOT}; --auto keeps it."
      requested_slot=''
    else
      requested_slot="$(find_free_slot)"
    fi
  fi

  # Naming a locked slot takes it, and takes its databases with it. That is the
  # point of the mechanism rather than an accident to be prevented: the lock only
  # keeps --auto away, and typing the number is the confirmation. So this warns,
  # says what it found, proceeds, and clears the lock.
  if [[ -n "$requested_slot" ]] && locked "$requested_slot"; then
    echo "==> Luna Shopper slot ${requested_slot} is locked by $(lock_note "$requested_slot")"
    echo "    Its databases were kept on purpose, and this worktree is about to inherit them:"
    local volume found=0
    while IFS= read -r volume; do
      [[ -n "$volume" ]] || continue
      echo "      $volume"
      found=1
    done < <(slot_volumes "$requested_slot")
    (( found )) || echo "      (docker names no volume for this slot; they may already be gone)"
    echo "    Taking the slot clears the lock."
    clear_lock "$requested_slot"
  fi

  if [[ -n "$requested_slot" ]]; then
    resolve_app_slot "$requested_slot" "$app_slot"
    write_config "$requested_slot" "$APP_SLOT"
  elif ! require_config; then
    # "--up without generating the env file does that first" is the whole point:
    # an agent that has just made a worktree should need one command, not two.
    local slot
    slot="$(find_free_slot)"
    echo "==> this worktree has no slot yet; taking the lowest free one: ${slot}"
    resolve_app_slot "$slot" "$app_slot"
    write_config "$slot" "$APP_SLOT"
  else
    # The slot is kept, but the front end its links name is worked out again, so
    # a front end that paired with this backend since the last run is followed.
    resolve_app_slot "$LUNA_SLOT" "$app_slot"
    # --voice turns the transcriber on and its absence turns it off, so a change
    # rewrites the assistant's TRANSCRIBER_URL as well (plan 0235).
    if [[ "$APP_SLOT" != "${LUNA_APP_SLOT:-}" || "$APP_SLOT_CHOSEN" != "${LUNA_APP_SLOT_CHOSEN:-}" \
          || "$VOICE" != "${LUNA_VOICE:-}" ]]; then
      write_config "$LUNA_SLOT" "$APP_SLOT"
    fi
  fi

  require_config || { echo "could not read $SLOT_ENV after writing it" >&2; return 1; }

  # The compose stack and the migrations are stack.sh's job and it already does
  # them properly (up --wait on the healthchecks, then every migration). Calling it
  # rather than repeating it is what keeps compose the single definition of what
  # the infrastructure is; it reads the same .env.slot this script just wrote.
  local -a stack=(bash "$here/stack.sh")
  [[ -n "$profile" ]] && stack+=(--profile "$profile")
  if [[ -n "$EPHEMERAL" ]]; then
    # In a subshell, so the four database URLs reach the migrations and stop
    # there rather than following the services that are served below.
    ( export_stack_env; "${stack[@]}" up )
  else
    "${stack[@]}" up
  fi

  # The transcriber follows the services, and only once they started: a slot
  # that already runs refuses them, and its assistant keeps the TRANSCRIBER_URL
  # it booted with, so starting or stopping the container then would leave the
  # two disagreeing. The .env already says what --voice asked for, and one
  # restart of the assistant applies it (plan 0235).
  local -a ports=()
  if ! serve_services wanted ports; then
    if [[ "$VOICE" != "$had_voice" ]]; then
      echo "voice did not change: the running assistant keeps its TRANSCRIBER_URL. Apply it with: bash k8s/e2e/luna-shopper-backend/luna-slot.sh --restart --services assistant${VOICE:+ --voice}" >&2
    fi
    return 1
  fi

  if [[ -n "$VOICE" ]]; then
    start_transcriber || return 1
  else
    stop_transcriber
  fi
  if [[ "$VOICE" != "$had_voice" && " ${wanted[*]} " != *" assistant "* ]]; then
    echo "==> --services did not name the assistant, so a running one keeps its old TRANSCRIBER_URL."
    echo "    Apply it with: bash k8s/e2e/luna-shopper-backend/luna-slot.sh --restart --services assistant${VOICE:+ --voice}"
  fi

  echo "==> waiting up to ${timeout}s for the services to listen"
  if wait_for_ports "$timeout" "${ports[@]}"; then
    echo
    echo "Luna Shopper slot $LUNA_SLOT is up."
    echo "  gateway  http://localhost:${LUNA_GATEWAY_PORT}"
    echo "  realtime http://localhost:${LUNA_REALTIME_PORT}"
    echo "  mailpit  http://localhost:${LUNA_MAILPIT_UI_PORT}"
    [[ -n "$VOICE" ]] && echo "  transcriber http://localhost:${LUNA_TRANSCRIBER_PORT}/status"
    echo
    if [[ -n "$EPHEMERAL" ]]; then
      echo "Nothing in this checkout was changed, and no worktree claims the slot. It is"
      echo "held by $(record_note "$LUNA_SLOT"),"
      echo "which --list shows. Take it down, and give the number back, with:"
      echo "  bash k8s/e2e/luna-shopper-backend/luna-slot.sh --ephemeral --down $LUNA_SLOT"
    else
      echo "Serve the matching front end with:  tools/dev/ng-slot.sh --up $LUNA_SLOT"
    fi
    return 0
  fi

  echo >&2
  echo "timed out after ${timeout}s. These are not listening yet:" >&2
  local i=0
  while IFS=$'\t' read -r port state; do
    [[ "$state" == "open" ]] || echo "  ${wanted[$i]} ($port): $state, see k8s/e2e/luna-shopper-backend/.run/${wanted[$i]}.log" >&2
    i=$(( i + 1 ))
  done < <(probe_ports "${ports[@]}")
  echo "The processes are still running; --down stops them." >&2
  return 1
}

# --- down --------------------------------------------------------------------

# Kill whatever holds a port, rather than the pid this script recorded: `nx run`
# is a wrapper, the process that binds is a grandchild, and on Windows the pid bash
# hands back is an MSYS pid taskkill does not recognise. The port is what has to be
# freed, so the port is what to resolve. Same reasoning as tools/dev/ng-slot.sh.
#
# The listener is the bottom of a tree, and the tree is what has to go. Above it
# sit the executor that watches the sources, `nx run`, and the `npx` wrapper, and
# killing the listener alone leaves all of them: the watcher starts the service
# again on the next rebuild in that worktree, on a port no claim and no record
# names any more. So the listener is traced up to the wrapper that started it,
# and the kill starts there.
kill_port() {
  local port="$1" pid root killed=0
  while read -r pid; do
    [[ -n "$pid" && "$pid" != "0" ]] || continue
    root="$(port_lineage "$pid" | tail -n 1 | cut -f1)"
    kill_tree "${root:-$pid}" && killed=1
  done < <(port_listeners "$port")
  return $(( killed ? 0 : 1 ))
}

# The pids listening on a port, in the numbering the operating system uses: a
# Windows pid under Git Bash, which is not the one bash hands back from `$!`.
port_listeners() {
  local port="$1"
  case "$(uname -s)" in
    MINGW* | MSYS* | CYGWIN*)
      netstat -ano | tr -d '\r' | awk -v p=":$port\$" '$1=="TCP" && $2 ~ p && $4=="LISTENING" { print $5 }' | sort -u
      ;;
    *)
      if command -v lsof >/dev/null 2>&1; then
        lsof -ti "tcp:$port" -sTCP:LISTEN 2>/dev/null | sort -u
      elif command -v fuser >/dev/null 2>&1; then
        fuser "$port/tcp" 2>/dev/null | tr -s ' ' '\n' | grep -E '^[0-9]+$' | sort -u
      fi
      ;;
  esac
}

# A listener and the wrapper that started it, as "<pid>\t<command line>" lines:
# the listener first, and then, when one is found, the topmost ancestor whose
# command line names a `luna-shopper-backend-<service>:serve` task.
#
# The climb starts at a pid that holds one of THIS slot's ports and takes only
# ancestors, so it cannot reach another slot's tree: two slots served from one
# checkout have identical command lines, and the port is the only thing that
# tells them apart. It stops at the first ancestor past the wrapper that is not
# part of it, so the shell or the tool that launched the slot is never named.
# On Windows a parent pid can be a number some later process was given, so a
# "parent" younger than its child is not one.
port_lineage() {
  local pid="$1"
  [[ "$pid" =~ ^[0-9]+$ ]] || return 0
  case "$(uname -s)" in
    MINGW* | MSYS* | CYGWIN*)
      powershell.exe -NoProfile -NonInteractive -Command '
        $all = @{}
        Get-CimInstance Win32_Process | ForEach-Object { $all[[int]$_.ProcessId] = $_ }
        $p = $all['"$pid"']
        if (-not $p) { exit }
        "{0}`t{1}" -f $p.ProcessId, $p.CommandLine
        $top = $null
        for ($hops = 0; $hops -lt 12; $hops++) {
          $q = $all[[int]$p.ParentProcessId]
          if (-not $q -or $q.CreationDate -gt $p.CreationDate) { break }
          if ($q.CommandLine -match "luna-shopper-backend-[a-z]+:serve") { $top = $q }
          elseif ($top -or $hops -ge 3) { break }
          $p = $q
        }
        if ($top) { "{0}`t{1}" -f $top.ProcessId, $top.CommandLine }
      ' 2>/dev/null | tr -d '\r' || true
      ;;
    *)
      local top='' parent args hops
      printf '%s\t%s\n' "$pid" "$(ps -o args= -p "$pid" 2>/dev/null || true)"
      for (( hops = 0; hops < 12; hops++ )); do
        parent="$(ps -o ppid= -p "$pid" 2>/dev/null | tr -d ' ' || true)"
        [[ "$parent" =~ ^[0-9]+$ ]] && (( parent > 1 )) || break
        args="$(ps -o args= -p "$parent" 2>/dev/null || true)"
        if [[ "$args" =~ luna-shopper-backend-[a-z]+:serve ]]; then
          top="$parent"$'\t'"$args"
        elif [[ -n "$top" ]] || (( hops >= 3 )); then
          break
        fi
        pid="$parent"
      done
      [[ -z "$top" ]] || printf '%s\n' "$top"
      ;;
  esac
}

# Stop a process and everything below it. The pid is the operating system's own.
kill_tree() {
  local pid="$1" child killed=0
  [[ "$pid" =~ ^[0-9]+$ ]] || return 1
  case "$(uname -s)" in
    MINGW* | MSYS* | CYGWIN*)
      # Not `taskkill //T`: it follows the parent pid alone, and Windows hands a
      # dead parent's number to a new process. An unrelated program whose parent
      # died long ago then reads as a child of whichever wrapper was given that
      # number, and goes down with the tree. Seen with a game launcher sitting
      # under a slot's `cmd.exe`. A real child is never older than its parent,
      # so the walk takes only those. The whole set is collected before anything
      # is stopped, and stopped from the top, so the watcher dies before the
      # service it would start again.
      local stopped
      stopped="$(powershell.exe -NoProfile -NonInteractive -Command '
        $all = @(Get-CimInstance Win32_Process)
        $root = $all | Where-Object { $_.ProcessId -eq '"$pid"' } | Select-Object -First 1
        if (-not $root) { exit }
        $tree = New-Object System.Collections.ArrayList
        $queue = New-Object System.Collections.Queue
        $queue.Enqueue($root)
        while ($queue.Count) {
          $p = $queue.Dequeue()
          [void]$tree.Add($p)
          $all | Where-Object { $_.ParentProcessId -eq $p.ProcessId -and $_.ProcessId -ne $p.ProcessId -and $_.CreationDate -ge $p.CreationDate } |
            ForEach-Object { $queue.Enqueue($_) }
        }
        $n = 0
        foreach ($p in $tree) {
          try { Stop-Process -Id $p.ProcessId -Force -ErrorAction Stop; $n++ } catch {}
        }
        $n
      ' 2>/dev/null | tr -d '\r' || true)"
      if [[ "$stopped" =~ ^[0-9]+$ ]]; then
        (( stopped > 0 )) && killed=1
      else
        # No answer from PowerShell: stop the one process, never a tree. The
        # doubled slash is MSYS path escaping.
        taskkill //F //PID "$pid" >/dev/null 2>&1 && killed=1
      fi
      ;;
    *)
      # Children are read before the parent dies, because an orphan is adopted
      # and can no longer be found from here.
      local -a children=()
      mapfile -t children < <(pgrep -P "$pid" 2>/dev/null || true)
      kill -TERM "$pid" 2>/dev/null && killed=1
      for child in "${children[@]}"; do
        kill_tree "$child" && killed=1
      done
      ;;
  esac
  return $(( killed ? 0 : 1 ))
}

# Say who holds a port, for the `--up` that found it open. A port that is open
# with no claim, no lock and no record is nearly always a watcher an earlier stop
# left behind, and its command line names the worktree it is serving from.
describe_port_holder() {
  local port="$1" pid line first
  while read -r pid; do
    [[ -n "$pid" && "$pid" != "0" ]] || continue
    first=1
    while IFS= read -r line; do
      [[ -n "$line" ]] || continue
      if (( first )); then
        echo "  held by pid ${line%%$'\t'*}: ${line#*$'\t'}"
        first=0
      else
        echo "  started by pid ${line%%$'\t'*}: ${line#*$'\t'}"
      fi
    done < <(port_lineage "$pid")
    (( first )) && echo "  held by pid $pid (its command line could not be read)"
  done < <(port_listeners "$port")
  return 0
}

# Bounce the Nest services and leave the compose stack exactly where it is.
#
# Rarely needed. `nx run <svc>:serve` is `@nx/js:node`, whose `watch` defaults to
# true, so a change to a service or to a library it consumes rebuilds and restarts
# that one process by itself. What it will not pick up is a rewritten .env, because
# Nx loads `{projectRoot}/.env` into the task when it starts it: a new PORT, a new
# database URL, a changed CORS list or APP_BASE_URL all need the process replaced.
#
# It exists chiefly so that is not a reason to run `--down`, which takes the
# databases and their volumes with it. Restarting a service should never cost the
# data somebody has been working with.
restart_services() {
  local services_csv="$1" timeout="$2" app_slot="$3"

  # A restart keeps the transcriber a slot had and --voice adds it; turning it
  # off is an --up without --voice (plan 0235).
  local had_voice
  had_voice="$(recorded_voice)"
  [[ -z "$VOICE" ]] && VOICE="$had_voice"

  # Same as --down: nothing was recorded, so the descriptor is rendered again
  # from the number on the command line.
  if [[ -n "$EPHEMERAL" ]]; then
    resolve_app_slot "$EPHEMERAL_SLOT" "$app_slot"
    write_config "$EPHEMERAL_SLOT" "$APP_SLOT" > /dev/null
  fi

  if ! require_config; then
    echo "this worktree has no slot configured, so there is nothing to restart." >&2
    return 1
  fi

  local -a wanted=()
  local svc port state
  resolve_services "$services_csv" wanted || return $?

  # The front end the links name is worked out again (resolve_app_slot), so a
  # restart after a front end paired with this backend repoints them. Only the
  # derived keys move; the rest of every .env is merged back as it was
  # (--reset-env is refused with --restart for that reason).
  #
  # The links live in the gateway's and auth's .env, and a running service never
  # rereads its .env, so a moved link restarts those two even when --services did
  # not name them. Otherwise `--restart --services core` would rewrite the files
  # and leave both serving the old links, with nothing to say so.
  if [[ -z "$EPHEMERAL" ]]; then
    resolve_app_slot "$LUNA_SLOT" "$app_slot"
    if [[ "$APP_SLOT" != "${LUNA_APP_SLOT:-}" || "$APP_SLOT_CHOSEN" != "${LUNA_APP_SLOT_CHOSEN:-}" ]]; then
      write_config "$LUNA_SLOT" "$APP_SLOT" > /dev/null
      require_config
      echo "==> app links now open front end slot ${APP_SLOT} (${APP_SLOT_WHY})"
      local holder
      local -a added=()
      for holder in gateway auth; do
        if [[ " ${wanted[*]} " != *" $holder "* ]]; then
          wanted+=("$holder")
          added+=("$holder")
        fi
      done
      (( ${#added[@]} )) && echo "    restarting ${added[*]} as well, because gateway and auth hold those links"
    fi
  fi

  # --voice on a slot that ran without it (plan 0235). The assistant read
  # TRANSCRIBER_URL at boot, so the new one restarts it too.
  if [[ "$VOICE" != "$had_voice" ]]; then
    if [[ -z "$EPHEMERAL" ]]; then
      write_config "$LUNA_SLOT" "$APP_SLOT" > /dev/null
      require_config
    fi
    echo "==> the assistant now hears through this slot's transcriber"
    if [[ " ${wanted[*]} " != *" assistant "* ]]; then
      wanted+=(assistant)
      echo "    restarting assistant as well, because it holds TRANSCRIBER_URL"
    fi
  fi

  echo "==> restarting on Luna slot $LUNA_SLOT: ${wanted[*]}"
  echo "    (the compose stack and its volumes are left alone)"
  if [[ -n "$VOICE" ]]; then
    start_transcriber || return 1
  elif [[ " ${wanted[*]} " == *" assistant "* ]]; then
    # The assistant restarts without voice, so a transcriber left from before
    # (an --up without --voice that a running slot refused) has nobody to
    # answer. Quiet, and nothing to do on a slot that never had one.
    stop_transcriber
  fi
  local -a stopping=()
  for svc in "${wanted[@]}"; do
    port="$(service_port "$svc")"
    [[ -n "$port" ]] && stopping+=("$port")
  done
  stop_services wanted stopping || true

  local -a ports=()
  serve_services wanted ports || return 1

  echo "==> waiting up to ${timeout}s for them to listen"
  if wait_for_ports "$timeout" "${ports[@]}"; then
    echo "restarted: ${wanted[*]}"
    return 0
  fi
  echo "timed out; see $RUN_DIR/*.log" >&2
  return 1
}

# Stop the recorded wrapper processes, then free the ports, then free them again.
#
# Killing by port alone is not enough, and the gap is not theoretical: a service
# that has been spawned but has not bound yet is invisible to a port sweep, so it
# survives the stop and binds a moment later. That is how a `--down` followed by an
# `--up` ends in "port 3100 is already open" with nothing visibly running.
#
# So: kill the recorded pid first, which stops the `npx` wrapper before it can
# hand the port to a child, then sweep the ports for anything already listening,
# then pause and sweep once more for whatever bound during the first pass.
# Kill a recorded pid ONLY if it still looks like the process that was recorded.
#
# A .pid file outlives the process it names, and the operating system reuses pids.
# Killing one unverified means killing whatever inherited the number, which on a
# developer machine could be another worktree's services, the editor, or the thing
# the developer is actually working in.
#
# The port sweep below is what actually guarantees the port is free. This is only
# here to stop a wrapper spawning a replacement first, so declining to kill an
# unrecognised pid costs nothing and removes the chance of killing a stranger.
kill_recorded_pid() {
  local pid="$1" cmdline=''
  [[ "$pid" =~ ^[0-9]+$ ]] || return 1

  # Where /proc exists the command line settles it outright.
  if [[ -r "/proc/$pid/cmdline" ]]; then
    cmdline="$(tr '\0' ' ' < "/proc/$pid/cmdline" 2>/dev/null || true)"
    case "$cmdline" in
      *node*|*npx*|*npm*|*nx*) ;;
      *) return 1 ;;
    esac
  fi

  # The recorded pid is the root of everything `npx nx run` started, and the
  # whole tree goes with it. Killing the root alone orphans npx, nx and the
  # executor that watches the sources, and that watcher starts the service again
  # on the next rebuild. Under Git Bash the recorded pid is an MSYS pid, and
  # winpid is the same process in the numbering Windows uses. The test is on
  # this shell and not on the recorded pid, because a recorded process that is
  # already gone has no winpid, and its MSYS number must never be read as a
  # Windows pid: that number belongs to somebody else there.
  local stopped=0
  if [[ -r "/proc/$$/winpid" ]]; then
    kill_tree "$(cat "/proc/$pid/winpid" 2>/dev/null || true)" && stopped=1
  else
    kill_tree "$pid" && stopped=1
  fi

  kill -TERM "$pid" 2>/dev/null || true
  kill -KILL "$pid" 2>/dev/null || true
  return $(( stopped ? 0 : 1 ))
}

# Both arguments name arrays in the caller: the services to stop, and their ports.
# It is scoped to those names rather than sweeping the whole .run directory,
# because `--restart --services gateway` must leave the other four alone.
stop_services() {
  local -n _svcs="$1"
  local -n _ports="$2"
  local svc pidfile pid port freed=0

  for svc in "${_svcs[@]}"; do
    pidfile="$RUN_DIR/$svc.pid"
    [[ -e "$pidfile" ]] || continue
    pid="$(cat "$pidfile" 2>/dev/null || true)"
    # A tree stopped here leaves the sweep below nothing to free, and it still
    # counts: "none of them were running" would be false.
    if [[ -n "$pid" ]] && kill_recorded_pid "$pid"; then
      echo "  stopped $svc"
      freed=$(( freed + 1 ))
    fi
    rm -f "$pidfile"
  done

  local pass
  for pass in 1 2; do
    for port in "${_ports[@]}"; do
      if kill_port "$port"; then
        echo "  freed $port"
        freed=$(( freed + 1 ))
      fi
    done
    (( pass == 1 )) && sleep 3
  done

  return $(( freed ? 0 : 1 ))
}

# Give the slot back: strip this slot's derived keys out of the files this script
# owns, keeping everything else, then delete the claim.
#
# It rewrites rather than deleting single lines, so the comment blocks never end
# up describing keys that are no longer in the file. It is merge_env again, in the
# mode that omits the derived keys instead of computing them.
#
# The files themselves are NOT deleted. Deleting them throws away exactly the
# ANTHROPIC_API_KEY the merge exists to protect. What is removed is only what points
# at a slot this worktree no longer holds, and the next --up puts it back through
# the insert path: a key absent from the file takes the template default, and for
# a derived key the template default is the freshly computed value.
release_slot() {
  echo "==> giving Luna Shopper slot $LUNA_SLOT back"

  MERGE_MODE='strip'
  write_config "$LUNA_SLOT" "${LUNA_APP_SLOT:-$LUNA_SLOT}"
  MERGE_MODE=''

  rm -f "$SLOT_ENV"

  echo "  the .env files kept every value that was not this slot's; the claim is gone."
  echo "  --up now takes the lowest free slot, which may not be $LUNA_SLOT again."
  echo "  --restart bounces without releasing, and --down --keep-slot holds the number."
  echo "  The four .env.test files hold nothing but a derived connection string, so a"
  echo "  LUNA_ENV=test db target fails until the next --up. That is the correct"
  echo "  failure: the alternative is a test run against another worktree's database."
}

down() {
  local profile="$1" keep_data="$2" keep_slot="$3"

  # An ephemeral slot records nothing, so its descriptor is rendered again rather
  # than read back. Everything in it is derived from the number, which was given
  # on the command line, so this produces the same file the --up produced even
  # when the directory it lived in is gone.
  if [[ -n "$EPHEMERAL" ]]; then
    resolve_app_slot "$EPHEMERAL_SLOT" ''
    write_config "$EPHEMERAL_SLOT" "$APP_SLOT" > /dev/null
  fi

  if ! require_config; then
    echo "this worktree has no slot configured, so there is nothing of its own to stop." >&2
    echo "Run --list to see which worktrees do." >&2
    return 0
  fi

  echo "==> stopping the services of Luna Shopper slot $LUNA_SLOT"
  local -a ports=()
  mapfile -t ports < <(service_ports "$LUNA_SLOT")
  stop_services SERVICES ports || echo "  none of them were running"
  # The transcriber's container goes either way, and its shared model volume
  # stays: it holds no data of this slot's (plan 0235).
  stop_transcriber

  # Containers only ever hold the infra ports, so they are taken down by compose
  # rather than by killing a pid.
  if [[ -n "$keep_data" ]]; then
    echo "==> stopping the compose stack, keeping its volumes"
    local -a compose=(docker compose --env-file "$SLOT_ENV" -f "$here/compose.yml")
    [[ -n "$profile" ]] && compose+=(--profile "$profile")
    # Tolerated rather than fatal, because the lock below is the whole point of
    # --keep-data and it must be written even when compose cannot be reached. A
    # daemon that is down leaves the volumes exactly where they are, so a slot
    # that failed to stop is if anything more in need of the lock, not less.
    "${compose[@]}" stop || echo "  (compose could not stop the stack; the lock below is written anyway)" >&2

    # The volumes are being kept on purpose, so the number they sit on stops being
    # something --auto may hand to the next worktree that asks. The lock outlives
    # the claim below and the worktree itself, which is why it is not written in
    # either of them.
    if (( LUNA_SLOT != 0 )); then
      write_lock "$LUNA_SLOT"
      echo "  slot $LUNA_SLOT is locked: --auto will not take it while its databases are kept."
      echo "  Take it back by naming the number (--up $LUNA_SLOT), or clear it with --unlock $LUNA_SLOT."
    fi
  else
    local -a stack=(bash "$here/stack.sh")
    [[ -n "$profile" ]] && stack+=(--profile "$profile")
    # Tolerated rather than fatal, for the same reason as the --keep-data branch
    # above: giving the slot back is about the number, not about the containers.
    # A docker daemon that is already down would otherwise abort --down before the
    # release and leave the claim standing for good, which is the defect this
    # whole verb exists to fix.
    "${stack[@]}" down || echo "  (compose could not take the stack down; the slot is given back anyway)" >&2
  fi

  # An ephemeral slot was never claimed, so there is no claim to give back and no
  # .env of this worktree's that has anything of this slot's in it to strip. What
  # there is to remove is the directory outside the repository, and with it the
  # rendered files, the logs and the pid files. The record goes too, after
  # everything is stopped, so the number is held until the ports are closed. With
  # --keep-data the lock written above holds the slot from here on.
  if [[ -n "$EPHEMERAL" ]]; then
    clear_record "$LUNA_SLOT"
    echo "  the ephemeral record for slot $LUNA_SLOT is removed."
    if [[ -n "$keep_data" ]]; then
      echo "  the rendered environment is kept in $EPHEMERAL_DIR beside the databases."
    else
      rm -rf "$EPHEMERAL_DIR"
      echo "  nothing in this checkout was changed, and the slot's rendered environment is gone."
    fi
    return 0
  fi

  # Slot 0 is the developer's own. Nothing takes it, so there is nothing to give
  # back, and it behaves as though --keep-slot were given whether or not it was.
  if (( LUNA_SLOT == 0 )); then
    echo "  slot 0 is the developer's own: the claim and every .env are left alone."
    return 0
  fi
  if [[ -n "$keep_slot" ]]; then
    echo "  --keep-slot: this worktree still holds Luna Shopper slot $LUNA_SLOT, values and all."
    return 0
  fi

  release_slot
}

# Drop a lock and touch nothing else. With no number it means this worktree's slot.
#
# Without it a lock ends only when somebody brings that slot up and inherits its
# databases, so a lock nobody wants any more removes a slot from --auto for good.
unlock() {
  local slot="$1"

  if [[ -z "$slot" ]]; then
    if require_config; then
      slot="$LUNA_SLOT"
    else
      echo "--unlock needs a slot number: this worktree claims none of its own." >&2
      echo "Run --list to see which slots are locked." >&2
      return 2
    fi
  fi

  if ! locked "$slot"; then
    echo "Luna Shopper slot $slot is not locked; nothing to do."
    return 0
  fi

  clear_lock "$slot"
  echo "unlocked Luna Shopper slot $slot. --auto can take it again."
  echo "Its volumes are still there: whoever takes the slot next inherits them."
}

# --- list --------------------------------------------------------------------

list() {
  local -A claimed_by=()
  local wt s self label
  self="$(cd "$root" && pwd)"

  while IFS= read -r wt; do
    [[ -n "$wt" ]] || continue
    s="$(slot_of_worktree "$wt")"
    [[ -n "$s" ]] || continue
    label="$wt"
    [[ "$(cd "$wt" 2>/dev/null && pwd)" == "$self" ]] && label="$wt  (this one)"
    if [[ -n "${claimed_by[$s]:-}" ]]; then
      claimed_by[$s]="${claimed_by[$s]}"$'\n'"$label"
    else
      claimed_by[$s]="$label"
    fi
  done < <(worktree_paths)

  # Every port of every slot in one node process, so --list is one round trip.
  local -a all_ports=()
  local slot p
  for (( slot = 0; slot <= MAX_SLOT; slot++ )); do
    while IFS= read -r p; do all_ports+=("$p"); done < <(slot_ports "$slot")
  done
  local -A state_of=()
  local port state
  while IFS=$'\t' read -r port state; do state_of[$port]="$state"; done \
    < <(probe_ports "${all_ports[@]}")

  # open/total for one group of ports, e.g. "3/8".
  count_open() {
    local open=0 total=0 pt
    while IFS= read -r pt; do
      total=$(( total + 1 ))
      [[ "${state_of[$pt]:-closed}" == "open" ]] && open=$(( open + 1 ))
    done < <("$@")
    echo "$open/$total"
  }

  echo
  echo "Luna Shopper dev slots (slot 0 is the historic ports; 1 and up are a block at 43000 + (slot-1)*100)"
  echo
  printf '  %-4s %-20s %-9s %-9s %-7s %-6s %s\n' \
    'SLOT' 'COMPOSE PROJECT' 'INFRA' 'SERVICES' 'OBSERV' 'TEST' 'CLAIMED BY'

  local infra services observ testdb claim first line note record
  for (( slot = 0; slot <= MAX_SLOT; slot++ )); do
    infra="$(count_open infra_ports "$slot")"
    services="$(count_open service_ports "$slot")"
    observ="$(count_open observability_ports "$slot")"
    testdb="$(count_open test_db_ports "$slot")"
    claim="${claimed_by[$slot]:-}"
    note="$(lock_note "$slot")"

    # An ephemeral record goes in the claimed by column, because it holds the
    # number the way a claim does. A stale one still gets its row, so that the
    # next --ephemeral --up of the number is not a surprise.
    record="$(record_state "$slot")"
    if [[ -n "$record" ]]; then
      line="$(record_note "$slot")"
      [[ "$record" == 'stale' ]] && line="$line, STALE: caller gone, every port closed"
      [[ -n "$claim" ]] && claim="$claim"$'\n'"$line" || claim="$line"
    fi

    # Nothing running, nobody configured for it, and no databases being kept: not
    # worth a line. A lock is exactly the case where the slot looks free and is
    # not, so it has to keep the row.
    if [[ -z "$claim" && -z "$note" && "$infra" == 0/* && "$services" == 0/* \
          && "$observ" == 0/* && "$testdb" == 0/* ]]; then
      continue
    fi

    if [[ -z "$claim" ]]; then
      printf '  %-4s %-20s %-9s %-9s %-7s %-6s %s\n' \
        "$slot" "$(slot_project "$slot")" "$infra" "$services" "$observ" "$testdb" \
        '(no worktree claims it)'
    else
      first=1
      while IFS= read -r line; do
        if (( first )); then
          printf '  %-4s %-20s %-9s %-9s %-7s %-6s %s\n' \
            "$slot" "$(slot_project "$slot")" "$infra" "$services" "$observ" "$testdb" "$line"
          first=0
        else
          printf '  %-4s %-20s %-9s %-9s %-7s %-6s %s\n' '' '' '' '' '' '' "$line"
        fi
      done <<< "$claim"
    fi

    # A lock is independent of a claim, so it gets its own line under whichever
    # rows the slot printed rather than a column it would share with one.
    if [[ -n "$note" ]]; then
      printf '  %-4s %-20s %-9s %-9s %-7s %-6s %s\n' '' '' '' '' '' '' \
        "LOCKED, databases kept: $note"
    fi
  done

  echo
  echo "  INFRA     the four databases, NATS and its monitor, Redis, SMTP, Mailpit"
  echo "  SERVICES  gateway, realtime, auth, core, catalog, harvester, assistant"
  echo "  OBSERV    collector, Jaeger, Prometheus, Grafana: opt in, so 0/5 is normal"
  echo "  TEST      the four test-profile databases: opt in too, so 0/4 is normal"
  echo
  echo "A slot claimed with 0/9 infra is configured but not started: --up will take it."
  echo "LOCKED means somebody kept that slot's databases with --down --keep-data. --auto"
  echo "skips it; --up <n> takes it and the databases with it; --unlock <n> frees the"
  echo "number and leaves them."
  echo "ephemeral (pid N) is a slot an --ephemeral --up holds while pid N runs or any"
  echo "port is open. --auto skips it; --ephemeral --down <n> gives it back. A STALE one"
  echo "is taken over by the next --ephemeral --up of that number."
  echo "Slots 0..${MAX_SLOT} with no claim, no lock, no record and no listener are omitted."
}

# --- argument parsing --------------------------------------------------------

action=''
slot_arg=''
app_slot=''
services_csv=''
profile=''
keep_data=''
keep_slot=''
reset_env=''
timeout=180

while (( $# )); do
  case "$1" in
    --list) action='list'; shift ;;
    --up) action='up'; shift ;;
    --restart) action='restart'; shift ;;
    --down) action='down'; shift ;;
    --unlock) action='unlock'; shift ;;
    --services) services_csv="${2:-}"; shift 2 ;;
    --services=*) services_csv="${1#*=}"; shift ;;
    # --auto names the slot, not the verb, so `--up --auto` stays an --up.
    --auto) slot_arg='auto'; [[ -n "$action" ]] || action='configure'; shift ;;
    -p | --profile) profile="${2:-}"; shift 2 ;;
    -p=* | --profile=*) profile="${1#*=}"; shift ;;
    --app-slot) app_slot="${2:-}"; shift 2 ;;
    --app-slot=*) app_slot="${1#*=}"; shift ;;
    --keep-data) keep_data=1; shift ;;
    --keep-slot) keep_slot=1; shift ;;
    --ephemeral) EPHEMERAL=1; shift ;;
    --voice) VOICE=1; shift ;;
    --reset-env) reset_env=1; shift ;;
    --keep-env) KEEP_ENV="${2:-}"; shift 2 ;;
    --keep-env=*) KEEP_ENV="${1#*=}"; shift ;;
    --timeout) timeout="${2:-}"; shift 2 ;;
    --timeout=*) timeout="${1#*=}"; shift ;;
    -h | --help) usage; exit 0 ;;
    [0-9]*)
      slot_arg="$1"
      [[ -n "$action" ]] || action='configure'
      shift
      ;;
    *) echo "unknown argument: $1" >&2; usage; exit 2 ;;
  esac
done

if [[ ! "$timeout" =~ ^[0-9]+$ ]]; then
  echo "--timeout takes a number of seconds" >&2
  exit 2
fi
if [[ -n "$app_slot" && "$app_slot" != 'auto' && ! "$app_slot" =~ ^[0-9]+$ ]]; then
  echo "--app-slot takes a non-negative integer, or auto to clear a recorded one" >&2
  exit 2
fi

# --restart rewrites the .env files when the front end the links name has moved,
# and a reset there would put every hand edit back to its default as a side
# effect of a restart. A reset is its own decision, so it is its own command.
if [[ "${action:-}" == 'restart' && -n "$reset_env" ]]; then
  echo "--reset-env does not combine with --restart: a restart only moves the keys" >&2
  echo "the slot derives, and keeps every hand edit." >&2
  echo "Reset first, then restart:" >&2
  echo "  luna-slot.sh <this slot> --reset-env [--keep-env A,B]" >&2
  echo "  luna-slot.sh --restart" >&2
  exit 2
fi

# --keep-env on its own reads like a promise this script does not keep: with
# nothing being reset there is nothing for it to protect. An error rather than a
# silent no-op, because the way people find out otherwise is by losing the value.
if [[ -n "$KEEP_ENV" && -z "$reset_env" ]]; then
  echo "--keep-env only means something with --reset-env: it names the keys a reset leaves alone." >&2
  echo "Without a reset, every non-derived key is already kept." >&2
  exit 2
fi
[[ -n "$reset_env" ]] && MERGE_MODE='reset'

# --- ephemeral: everything it needs stated, because nothing is remembered ------
#
# The verb and the slot are both required, and neither has a default that could
# be inferred: an ephemeral run writes no claim, so a later command has nothing to
# read back and a guess would act on the wrong slot. Refusing here is one line of
# output; guessing is somebody else's databases.
EPHEMERAL_SLOT=''
if [[ -n "$EPHEMERAL" ]]; then
  case "${action:-}" in
    up | down | restart) ;;
    '')
      echo "--ephemeral needs a verb and a slot: --ephemeral --up 3, --down 3 or --restart 3." >&2
      exit 2
      ;;
    *)
      echo "--ephemeral applies to --up, --down and --restart only." >&2
      echo "--list reads every slot already, and --configure and --unlock are about" >&2
      echo "state an ephemeral run does not write." >&2
      exit 2
      ;;
  esac

  if [[ ! "$slot_arg" =~ ^[0-9]+$ ]]; then
    echo "--ephemeral needs the slot number written out: nothing records it, so" >&2
    echo "--down and --restart cannot read back which slot an --up took." >&2
    echo "Pick one --list says is free, for example: --ephemeral --up 3" >&2
    exit 2
  fi
  if (( slot_arg < MIN_AUTO_SLOT || slot_arg > MAX_SLOT )); then
    echo "--ephemeral takes a slot from $MIN_AUTO_SLOT to $MAX_SLOT, and $slot_arg is not one." >&2
    (( slot_arg == 0 )) && {
      echo "Slot 0 is the developer's own stack. Running it without a claim would" >&2
      echo "hide it from --list, and an --ephemeral --down 0 would take its" >&2
      echo "databases with it. Use the ordinary luna-slot.sh --up 0 for slot 0." >&2
    }
    exit 2
  fi
  if [[ -n "$keep_slot" ]]; then
    echo "--keep-slot means nothing with --ephemeral: no claim was made, so there is" >&2
    echo "no number to hold. Naming the same slot again takes it again." >&2
    exit 2
  fi

  EPHEMERAL_SLOT="$slot_arg"
  EPHEMERAL_DIR="$EPHEMERAL_ROOT/slot$EPHEMERAL_SLOT"
  # Both of them move out of the worktree, which is what makes the run leave it
  # alone: SLOT_ENV is the compose descriptor and the claim in one file, and
  # RUN_DIR is where --up puts the logs and the pid files.
  SLOT_ENV="$EPHEMERAL_DIR/.env.slot"
  RUN_DIR="$EPHEMERAL_DIR/run"
  mkdir -p "$RUN_DIR"
  # stack.sh reads it instead of the worktree's .env.slot, so compose gets this
  # slot's project name and ports rather than whatever this checkout is set to.
  # Without it an --ephemeral --down would take the containers of the slot this
  # worktree claims, which is the one thing this mode exists to never touch.
  export LUNA_SLOT_ENV="$SLOT_ENV"
fi

# --auto is resolved inside up(), which keeps a claim this worktree already holds
# rather than abandoning it. Every other verb takes the lowest free slot outright.
if [[ "$slot_arg" == 'auto' && "$action" != 'up' ]]; then
  slot_arg="$(find_free_slot)"
fi

case "${action:-}" in
  list) list ;;
  unlock) unlock "$slot_arg" ;;
  down) down "$profile" "$keep_data" "$keep_slot" ;;
  restart) restart_services "$services_csv" "$timeout" "$app_slot" ;;
  up) up "$slot_arg" "$profile" "$timeout" "$app_slot" "$services_csv" ;;
  # A re-run keeps a front end somebody named with --app-slot, and otherwise
  # works the front end out again (resolve_app_slot).
  configure)
    resolve_app_slot "$slot_arg" "$app_slot"
    write_config "$slot_arg" "$APP_SLOT"
    ;;
  *) usage; exit 2 ;;
esac
