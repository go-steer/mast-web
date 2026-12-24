# Changelog

All notable, user-visible changes to mast-web. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## What a release is

Two artifacts, published together by `.github/workflows/release.yml` on a
`v*.*.*` tag:

- **`mast-web-<tag>.tar.gz`** — the built `dist/`, with a companion `.sha256`.
  This is the canonical thing downstream agent binaries (`core-agent`, `mast`)
  fetch and embed via `go:embed`.
- **`ghcr.io/go-steer/mast-web:<tag>`** — the multi-arch distroless image of
  `mast-web-server`, which is both the standalone mock and the hosted
  backend-for-frontend.

Those two have different audiences, and a change can break one without
touching the other. **Entries that affect embedders are marked
*[embedders]*; entries that affect a hosted deployment are marked
*[hosting]*.**

Pre-1.0, a breaking change may land at any minor version. When one does it is
recorded below under **Changed** or **Removed**, never only in a commit
message.

## [Unreleased]

Nothing yet.

## [0.8.1] - 2026-12-24

Inline `/` slash-menu completeness, model/cached/replayed usage on per-turn
chat footers, and Go 1.26.12 security patch bump.

### Fixed

- **Inline `/` slash menu now lists every available command.** *[embedders]* *[hosting]*
  Typing `/` in the prompt previously truncated the suggestion list to 8 items,
  hiding the rest of the built-in commands (`/sessions`, `/guardrails`,
  `/pause`, `/model`, `/usage`, `/whoami`, etc.), shell commands, and all
  server-advertised commands (`/btw`, `/compact`, `/done`, `/replan`,
  `/subagent`). The scrollable listbox now renders all matching commands,
  refreshes live when `capabilities` arrives while the menu is open, keeps focus
  when dragging the scrollbar, and updates arrow-key selection in place. (#160)
- **Per-turn chat footers now include model, cached tokens, and replayed usage.** *[embedders]* *[hosting]*
  Live turn footers now display the turn's served model (preferring
  `usage-update.last_turn.model` over `turn-complete.model`) and cached /
  cache-write input token counts alongside elapsed time, tokens in/out, and
  cost. Replayed history turns whose persisted `agent` events carry
  `UsageMetadata` or `CustomMetadata.usage` also render a turn footer with
  their tokens, cost (when present), and model without fabricating a duration.
  (#160)

### Security

- **mast-web builds on Go 1.26.12, the latest 1.26 patch.** *[hosting]*
  `go.mod`'s `go` directive moves from `1.26.6`, so CI, `govulncheck`, and
  source/container builds use a Go toolchain with that release's security
  fixes. Building from source now needs Go 1.26.12 or newer, which
  `GOTOOLCHAIN=auto` (the default) fetches. (#159)

## [0.8.0] - 2026-12-17

Attach protocol v1.21.0–v1.22.0 sync, `core-tui` v0.32 parity, and release
license/SBOM compliance (folding in the untagged license and SBOM work
previously staged under v0.7.1).

### Added

- **Attach protocol v1.21.0–v1.22.0 sync.** *[embedders]* *[hosting]*
  - Subscribe to and render non-terminal `watchdog-alert` SSE frames (v1.21.0,
    `core-agent#713`) with warn/critical severity styling and suppression of
    `cleared: true` alerts, plus conformance fixture `017-watchdog-alert` and
    mock endpoint `POST /_mock/watchdog-alert`. (#157)
  - Preserve `max_inject_bytes` from `POST /sessions` responses (v1.22.0,
    `core-agent#1678`) in `AttachClient.createSession()` and the mock server.
    (#157)
  - Render turn and rolling 24h daily cost ceilings (`max_turn_usd`,
    `daily_cost_usd` / `max_daily_usd`) and `would_retrip` hints in
    `/guardrails` (`core-agent#1275`), and accept `/guardrails reset +<usd>`
    shorthand matching `core-tui`. (#157)
- **Running-subagents bar click-to-inspect & `/sub` alias.** *[embedders]*
  - Clicking (or pressing Enter/Space on) a row in the running-subagents bar
    now opens that subagent's persisted turn log, matching `core-tui` v0.32.0
    (`R-SUB-6`). (#157)
  - Added `/sub` alias for `/subagents` (preserving server-advertised
    `/subagent` for specialist spawning). (#157)
- **Third-party license notices for vendored browser libraries.** *[embedders]*
  Added `web/vendor/THIRD_PARTY_LICENSES.txt` with full upstream license texts
  and copyright notices for `marked` (12.0.2), `marked-highlight` (2.2.4), and
  `highlight.js` (11.12.0), copied into `dist/vendor/THIRD_PARTY_LICENSES.txt`
  and shipped automatically in `mast-web-<tag>.tar.gz` and embedded builds.
  (#154)
- **Container license notices and SPDX SBOM attestations.** *[hosting]*
  `ghcr.io/go-steer/mast-web` images now bundle `LICENSE` and Go dependency
  license notices under `/usr/share/doc/mast-web/` and publish BuildKit SPDX
  SBOM attestations on release builds. (#154)
- **Permissive-license presubmit.** Added `dev/tools/verify-licenses` (wired
  into `dev/tools/ci` and CI) checking Go dependencies via `go-licenses/v2`
  against permissive licenses (`Apache-2.0`, `MIT`, `BSD-2-Clause`,
  `BSD-3-Clause`, `ISC`) and verifying `web/vendor/THIRD_PARTY_LICENSES.txt`
  covers every vendored browser asset. (#154)

### Fixed

- **Clear active turn on `/abandon`.** *[embedders]* Resuming a held session
  with `mode: "abandon"` (either via `/abandon` / the Abandon button or an
  unsolicited `pause` SSE frame) now cleanly ends any in-flight active turn so
  the thinking indicator and elapsed timer never wedge (parity with
  `core-tui#379`). (#157)
- **Tolerate Go year-1 zero timestamps alongside omitted v1.22.0 `omitzero`
  fields.** *[embedders]* Both absent fields and `"0001-01-01T00:00:00Z"` on
  `paused_since` / `next_wake_at` normalize to unset so mixed-vintage daemons
  never show bogus scheduled wakes or timestamps (`core-agent#939`). (#157)

## [0.7.0] - 2026-10-10

**See what's running: the subagents behind a session, in a bar over the
prompt, counted in the status bar and in the hold banner.**

An operator who hands work to an agent hands it to subagents too, and until
now mast-web couldn't show them: which are in flight, for how long, what they
last said, or when a sleeping one wakes. core-tui has shown that for months in
a tasks bar over its prompt, and attach protocol 1.20.0 added the fields it
displays. This release ports the bar and consumes 1.20.0.

It also corrects a mistake that ran through two releases. v0.5 and v0.6 both
said the live roster carried no status, so the hold banner couldn't count
running subagents. It always did. The claim came from reading the mock, whose
`/agents` had the configured roster's shape, instead of the producer. The mock
now has the producer's shape, and a test holds it there. The plan is
[`v0.7-plan.md`](docs/v0.7-plan.md). Hosting moved to v0.8.

### Added

- **A running-subagents bar**, ported from core-tui's tasks bar, in both
  shells between the banners and the prompt. One row per running subagent,
  oldest first: its name, how long it has run, and the first line of its last
  report. A subagent asleep on a scheduled wake (protocol 1.20.0) counts down
  instead (`wakes in 3m58s`, then `waking`) and shows why it's sleeping. One
  the bar watched finish keeps its row for five seconds with how it ended, red
  if it failed; finished history on attach isn't shown. At most three rows,
  the last saying `+ N more · /subagents`. A parked spatial panel keeps one
  row. (#139)
- **Subagent counts in the status bar** (summed across the window) and each
  panel's status line: `N subagents running · M scheduled`, kept apart because
  two subagents asleep for ten minutes aren't "2 running". (#139)
- **The hold banner counts the subagents still going behind it**: *"2
  subagents still running and 1 scheduled to wake: the hold does not stop
  them (/subagents stop does)."* A hold parks the parent's loop, not its
  background subagents, and that's the difference between "safe to walk away"
  and "wait". It's left out while the roster is unknown rather than shown as
  zero. #70 promised this. (#106)
- **Inline `/` autocomplete.** Typing `/` in the prompt opens a list of the
  commands this terminal will dispatch, each with its help, filtered as you
  type (prefix matches first). It reads the same gated table as the palette
  (Ctrl/Cmd+P), which stays, so it can't offer a command the backend would
  refuse. Up/Down select, Tab or Enter accept, and Esc closes the list. An
  accepted command goes into the prompt with a trailing space; it isn't run.
  Nothing is selected until you press an arrow, so Enter still sends what you
  typed. The list opens upward over the transcript, since under the prompt is
  the panel's edge. (#43)

### Changed

- **mast-web speaks attach protocol 1.20.0** (was 1.19.0). *[embedders]*
  Additive: `last_report` fills in while a subagent runs, and `next_wake_at` /
  `wake_detail` appear while it sleeps (core-agent#1283). Against an older
  daemon the bar still works, without the countdown and with reports only
  once a subagent finishes. (#138)
- **The browser reads the live roster**, `GET /sessions/{sid}/agents`, on the
  status chain beside `/guardrails`: every 3 s while a subagent is running,
  every 10 s otherwise, nothing while the tab is hidden, and not at all after
  a 404. That's one more request per tick per panel. core-tui polls at 1 Hz;
  a room holds a panel per session, so this rides the existing cadence
  instead. (#138)
- **The mock speaks attach protocol 1.20.0**, and its live roster has the
  producer's shape: `{agents: [{id, name, status, started_at, last_report?,
  next_wake_at?, wake_detail?}]}`. It used to answer with the configured
  roster's `{name, description}`. A Go test pins the documented key set, since
  no upstream capture covers this route. A fresh session's roster is empty.
  `POST /_mock/subagent` creates or updates a row (start, report, sleep on a
  scheduled wake, finish) and `DELETE /_mock/subagents` resets. Stopping a
  roster row follows it. (#138)

### Fixed

- **A mistyped `?shell=` says so.** `/?shell=spacial` used to land in solo
  without a word, which reads as a broken link. The chooser now stays on `/`
  and shows its two-shell page, headed `There is no shell called "spacial".`
  The links on it keep the rest of the query string. An empty `?shell=` still
  means no value. (#120)
- **The solo shell in light themes** drew its panel on the dark theme's
  near-black surface, so everything around the transcript (the subagents bar,
  the panel's status line) was dark ink on black. The light themes' panel and
  backdrop colours were scoped to the spatial shell, which predates solo; they
  now cover both. Spatial is unchanged. (#149)

### Known gaps

- **Nested subagents are drawn flat.** `parent_session_id` is read past, as
  core-tui's bar does.
- **The bar is a glance, not a control.** There's no opening a subagent from
  it; `/subagents events <name>` is the drill-in, and `/subagents stop` the
  stop.
- **The v0.6 and v0.7 walkthrough sections (§10–§16) haven't had a human run
  yet.** §1–§9 have.
- **Hosting is v0.8**: `--auth-mode=oidc`
  ([#86](https://github.com/go-steer/mast-web/issues/86)), the Kind job
  against a real `core-agent`
  ([#66](https://github.com/go-steer/mast-web/issues/66)), and the hosted SPA
  ([#6](https://github.com/go-steer/mast-web/issues/6)). It's the third time
  hosting has moved.

### Upgrading

- *[embedders]* Nothing to change. The roster route has existed since long
  before 1.20.0; a backend that 404s it gets no bar and no error.
- *[hosting]* One more read per status tick per open panel
  (`GET /sessions/{sid}/agents`), through the same proxy routes as the others.

## [0.6.0] - 2026-10-09

**The protocol catch-up, done before anyone ships it: halts are visible
again, the permission card tells the truth, and a failure survives a
reload.**

v0.5.0 consumed attach protocol 1.12.0. In the nineteen days its tag waited,
core-agent shipped seven more versions, and two of them regressed v0.5.0
against a current daemon. 1.13.0 moved guardrail trips onto an event v0.5.0
dropped, so a cost ceiling or watchdog halt read as a bare `Turn canceled.`.
And because a halted session queues messages without running them, typing
into one left the composer stuck until reload. 1.18.0 meant the permission
card could name a decision the daemon hadn't applied. v0.6 is the catch-up
and only the catch-up; hosting moved to v0.7. Both regressions are fixed
before core-agent embeds mast-web (its `.mast-web-version` pin is still
blank), which is the point of doing this now.

It is also the first release a person verified end to end before it shipped.
The first full run of [`docs/walkthrough.md`](docs/walkthrough.md) found nine
bugs, all fixed below, and every feature PR since added its own walkthrough
section. The mock is now checked against core-agent's own conformance
captures rather than against itself. And the browser was run against a
real, current core-agent before tagging: it negotiated 1.20.0, ran a turn,
and logged no console errors. The plan is [`v0.6-plan.md`](docs/v0.6-plan.md).

### Added

- **Deny with a reason** (protocol 1.15.0). A **DENY…** button on the
  permission card asks for one line, which the agent reads in the refused
  call's result, so it stops guessing why. The button is offered only on
  1.15.0+, because an older daemon accepts the field and silently drops
  it. Whitespace collapses and the 500-byte limit is checked before
  sending. Cancelling sends nothing, and a refused request leaves the card
  answerable. (#113)
- **`/perms mode [<mode>]`** shows or switches a session's permission mode
  (1.16.0, plus `auto` from 1.18.0). It offers exactly the server's
  `settable_modes`, reads a 404 as "not yours" (owner or daemon admin
  only), and says what upstream documents: other tabs keep the old mode
  until they re-read, and a change made mid-turn lands when the turn ends.
  (#113)

### Fixed

- **Guardrail halts are visible again, and a halted session is no longer a
  dead end** (protocol 1.13.0). Since core-agent#891 a trip arrives on its own
  `guardrail-trip` event, which v0.5.0 dropped. Against a current daemon a
  cost ceiling or a watchdog halt showed only as `Turn canceled.`, or nothing
  at all. Worse, a message typed into the halted session was queued by the
  server and never run (core-agent#1040), so SEND stayed disabled and STOP
  stayed up until reload. Now:
  - The trip is shown as its own block, with the producer's reason
    verbatim, which names the reset.
  - The `canceled` a cut causes is absorbed by the trip that explains it:
    once, never across a turn, and never inferred from a missing
    `halted_turn`.
  - **Halted** comes from `GET /guardrails` alone (a per-turn cost trip,
    core-agent#1049, isn't a halt). It draws a red banner over the prompt
    and a `halted` count in the status bar.
  - A message typed while halted is sent, said to be queued, and doesn't
    arm the turn. A turn already sent when the halt becomes known is closed
    the same way.
  - `/guardrail` answers as an alias for `/guardrails`, because the reason
    text uses that spelling.
  - The batch runner records a queued prompt as `queued`.

  Daemons older than 1.13.0 keep the old `cost_ceiling` turn-error path.
  *[embedders]* This is the fix that makes v0.6 safe to embed in a current
  core-agent. (#111)
- **The permission card says what was applied, not what was clicked**
  (protocol 1.14.0, 1.17.0, 1.18.0):
  - The outcome becomes the reply's `decision`, so a downgrade reads
    `applied as allow-once (asked for allow-session-tool)`.
  - On an auto-mode prompt the approver model passed to a person, the card
    quotes the model's reason as a quotation signed with its name, and
    offers only DENY and ALLOW ONCE, since the daemon applies any allow
    there as once.
  - An answer that arrives after the prompt is gone says **not taken**, and
    which of the two ways it ended (expired, or its turn was cut), because
    the fixes differ.
  - `/perms` credits calls the approver model allowed with no person
    involved to the model, never as a person and never as
    `unattributed`. (#112)
- **A failure survives a reload** (protocol 1.19.0). Since core-agent#1258
  every guardrail trip and turn error is also written to the event log, and
  it replays as a content-less `agent` frame, which mast-web dropped. A
  session reloaded after a failure showed turns that simply stopped. Those
  rows are now read, matched on author and invocation together:
  - **In history**, a trip and its cut are paired by `cut_by` in either
    order, since the log stores the cancel first, so the cancel is still
    absorbed.
  - **Live**, a failure arrives as both the row and its typed frame. They
    pair on `event_id` and draw once, in either arrival order.
  - A live row from a daemon older than 1.19.0 is not read, because the halt
    row was broadcast there with nothing to pair it on.
  - A cancel caused by a guardrail now says so: `Turn canceled (cut by
    cost_ceiling).` (#114)
- **A result delivered before its run failed reads "used, with a warning"**,
  not a plain success (core-agent#1154). A subagent that returned and then
  hit a 429 used to show a bare ✓ Used, with `run_error` visible only in the
  JSON. The row keeps its ✓ and adds one warning-coloured line, `⚠ run
  failed after returning: <run_error>`. It's deliberately not a red ✗,
  which would say the result is junk. The line is keyed on the result key,
  not the tool name, and a real tool error still wins. (#108)

- **The mock now runs a turn when you send it a prompt, and STOP ends it.**
  `mast-web-server --mode=mock` used to replay its fixture once, when a
  stream opened, and answer every inject with a `wake` frame and nothing else.
  A prompt only looked like it worked when the attach-time replay happened to
  still be draining. Slowed to a pace a person could watch, the prompt opened
  a turn that nothing closed. STOP couldn't close it either: the interrupt
  handler cleared its own state but never sent the `canceled` turn-error a
  real daemon does. Now an inject (or a resume that puts the loop back to
  work) plays the fixture's turn on the live stream and ends it, an interrupt
  that cuts a turn sends `canceled`, and `POST /_mock/turns {"open":true}`
  restores the open-ended turn for testing a turn somebody else is running.
  Found by the first live run of the manual walkthrough.
- **A stopped turn no longer reads as an error.** A `turn-error` of kind
  `canceled` (protocol 1.8.0) went down the same path as a real failure, so
  pressing STOP printed `Error: canceled: turn canceled`, and a turn somebody
  else stopped printed `Turn error: canceled: …`. A cancel is something
  somebody asked for. It now reads `Turn canceled.` in both cases, and the
  batch runner records the prompt as `canceled` ("stopped before it
  finished") rather than as a red `error`. Who cancelled isn't on the frame,
  so neither line guesses. This affects every 1.8.0+ daemon, not only the
  mock.
- **"N running" no longer sticks after a turn ends in an error or a STOP.**
  Only a `turn-complete` cleared a `status-update`'s `turn_state:
  "streaming"`, so a turn that ended any other way left its panel claiming to
  work until reload. Both terminal frames now clear it, and the status poll,
  which the code had called "the backstop" while ignoring the server's
  `turn_state`, now applies it. Every 1.8.0+ daemon. (#124)
- **One line per hold, not two.** The server broadcasts the `pause` frame
  before it answers the request, so `/pause`, CONTINUE, ABANDON and a typed
  steer each printed both the broadcast's line and the command's own. While
  this tab's own request is in flight, the broadcast now leaves the line to
  the command; a hold set anywhere else is still narrated, once. (#123)
- **The permission card's buttons are readable on every theme.** A
  `<button>` doesn't inherit `color`, and DENY / ALLOW ONCE / ALLOW SESSION
  had none of their own, so they rendered in the browser's default black.
  `.term-btn` now carries `--text`, #62's colour for a control at rest.
  (#127)
- **`/help` is a real two-column table.** Its columns were padded text in a
  pre-wrap message, so a long description wrapped back under the command
  names. (#122)
- **`/subagents stop <name>` says a 404 in words**: "No subagent named …
  on this session", with a pointer to `/subagents`, instead of the method,
  path and status line. Any other failure keeps the full detail. (#125)
- *Mock:* **CONTINUE resumes held work, not a turn nobody asked for.** With
  nothing queued and nothing running, it opens the gate on an idle session,
  as a real daemon does. (#121)
- *Mock:* **an approved prompt's log row says what was approved**
  (`bash_exec rm -rf ./build`, not just `bash_exec`). (#126)

Everything above was found by the first complete run of
[`docs/walkthrough.md`](docs/walkthrough.md), whose record is at the end of
that file.

### Changed

- **mast-web speaks attach protocol 1.19.0** (was 1.12.0). *[embedders]*
  Every new surface is gated on the negotiated version, so an older daemon
  loses controls rather than breaking. Against a pre-1.13.0 daemon, halts
  still come through the old `cost_ceiling` turn-error path. (#110–#114)
- **The mock speaks attach protocol 1.19.0** (was 1.12.0), and its
  recordings are checked against core-agent's own captures, which are
  vendored under `cmd/mast-web-server/testdata/upstream/`. It can now:
  - **trip a guardrail on demand** with `POST /_mock/guardrail-trip`, in the
    order a daemon sends it: the `guardrail-trip` frame, a cut turn's
    `canceled`, then the durable row. Both a halt and a per-turn trip that
    leaves the session running are supported (core-agent#1049).
  - **queue a prompt sent to a halted session and run nothing** until
    `POST /guardrails/reset`, which then drains it (core-agent#1040).
  - write **durable rows** for every trip and turn error, paired with their
    typed frames by `event_id` (1.19.0).
  - answer **`/perms/respond`** the 1.14–1.18 ways: 404 for an id already
    answered or never issued; one of two 410s for a prompt that expired or
    whose turn was cut, with upstream's wording; the applied `decision` and
    `downgraded`; and deny-only `reason` validation.
  - serve **`POST /perms/mode`**, owner-only, with `settable_modes` on
    `GET /perms`.

  New test-only endpoints: `POST /_mock/guardrail-trip`,
  `DELETE /_mock/guardrails` and `POST /_mock/perms-prompt-end`.
  *[embedders]* The browser doesn't render any of this yet; the rest of
  v0.6 does. (#110)
- The client receives and stores **`guardrail-trip`** frames, can send a
  deny **`reason`** and set the **permission mode**, and puts the status on
  a failed permission answer so a 410 can be told from a 404. This is wire
  only, with no UI change. (#110)

### Known gaps

- **Protocol 1.20.0 is not consumed.** core-agent reached it on the day
  v0.6 executed. It adds subagent wake fields (`next_wake_at`,
  `wake_detail`) and a `last_report` that fills in while a subagent runs.
  It's additive, so nothing breaks, and the real-daemon run confirmed that.
  It's v0.7's.
- **A refusal-storm row isn't drawn on its own.** Its metadata isn't
  documented upstream. The cancel it causes says `Turn canceled (cut by
  refusal_storm).`, which carries the same fact.
- **No view of running subagents yet**: no tasks bar like core-tui's, and
  no count in the hold banner. The data is on the wire: `GET /agents` rows
  carry `status` and `started_at`, and 1.20.0 adds progress and wake
  fields. Earlier notes here and in 0.5.0 said otherwise. That came from
  reading the mock, whose `/agents` had the configured roster's shape,
  instead of the producer. It's v0.7's, together with 1.20.0.
  ([#106](https://github.com/go-steer/mast-web/issues/106))
- **Inline `/` autocomplete** was optional for this release and didn't make
  it. ([#43](https://github.com/go-steer/mast-web/issues/43))
- **The v0.6 walkthrough sections (§10–§14) haven't had a human run yet.**
  §1–§9 have.
- Unchanged and now v0.7: `--auth-mode=oidc`
  ([#86](https://github.com/go-steer/mast-web/issues/86)), the Kind job
  against a real `core-agent`
  ([#66](https://github.com/go-steer/mast-web/issues/66)), the hosted SPA
  ([#6](https://github.com/go-steer/mast-web/issues/6)), and a mistyped
  `?shell=` that silently lands in solo
  ([#120](https://github.com/go-steer/mast-web/issues/120)).

### Upgrading

- *[embedders]* **This is the release to embed in a current core-agent.**
  v0.5.0 in a 1.13.0+ daemon hides halts and can strand the composer;
  v0.6.0 doesn't. Nothing to change on your side.
- *[hosting]* **A local core-agent now needs a token.** Since core-agent#1266
  a token-less loopback listener on an agent with `bash` exits 2. Behind
  the BFF, set `BACKEND_TOKEN` to the token the agent was started with (as
  `dev/tools/e2e-real-backend` does, and it passes against current
  core-agent). For a browser talking to a local daemon directly, see the
  updated quickstart in the README.

## [0.5.0] - 2026-10-06

**Catching up to the wire, and the release where a parked session stopped
being a dead end.**

mast-web had been claiming attach protocol 1.7.0 since v0.3 while core-agent
moved to 1.12.0, and five minor versions of drift is not a version-number
problem: two of them changed behaviour the browser already depended on, and
both changes are invisible to a client that never asks. The sharp one is
**1.11.0, which removed the shim where an inject from a human-looking caller
released a hold** — on the grounds that callers carry an identity, not a
species. Correct upstream, and it turned a held session into a dead end here.
A session parked by another tab, an embedded `core-tui`, a scheduler or a cost
ceiling could be typed into forever: the message queues behind the gate and
nothing happens. The gate had been modelled in the store since v0.4 and there
was no control anywhere in either shell that could open one.

The rest of the release is the multi-user surface catching up with its own
premise. v0.4 made session ownership *visible*, and read-only — the v0.4 plan
recorded "core-agent ACL mutation — no route today" as the reason. 1.10.0
shipped the route, so v0.5 can grant and revoke from the browser that already
draws who owns what. And 1.12.0 made `state: "running"` reachable for the
first time, which is why this is also the release where "is anything running?"
became a question about the daemon rather than about this browser tab.

The reconciled architecture doc is [`web-design.md`](docs/web-design.md); the
release's plan, with the protocol drift enumerated item by item, is the
[v0.5 plan](docs/v0.5-plan.md).

### Added

- **The operator hold, in the browser.** A banner between the transcript and
  the prompt states the reason verbatim, whether the turn the hold interrupted
  was cancelled or is still unwinding, when it was set, and the ways out.
  `/pause [reason]`, `/continue` (alias `/cont`) and `/abandon` — `core-tui`'s
  vocabulary, deliberately, not the route's name `/resume`, which is the wrong
  word to say to a person. Typing at a held session **steers**: the text is
  sent as a correction rather than starting a turn that would block on the
  gate forever. A held count sits in the window's status bar, because the one
  place you cannot see a parked session from is anywhere but its own tab.
  (#70)
- **Session sharing — `/share`**, in the palette. `/share` lists the ACL,
  `/share viewer <identity>` and `/share contributor <identity>` grant, and
  `/share revoke <identity>` takes it back. Viewers and contributors stay distinct, and grants are
  exclusive: promoting a viewer removes them from viewers, because an identity
  in both lists would display two things about one permission. The `PATCH`
  sends only the list that actually changed, so an untouched list is never
  round-tripped from a snapshot that may already be stale — the lost-update
  window on an authorization decision is narrow enough as it is. What gets
  rendered is the server's echo, never the request. It is a command rather
  than a sidebar dialog for a load-bearing reason: the ACL routes are
  session-scoped and refuse with 404 rather than 403, so a sidebar row — which
  has never seen a protocol version, that header being stamped only on
  `/events` — could not tell "your backend is too old" from "this session is
  not yours". A panel knows both. (#91)
- **Rename a session from the sidebar.** A `✎` on rows the registry derived as
  mine. Clearing the name is a distinct instruction from leaving it alone, and
  re-arms the host's inference; the row shows the normalized title the server
  says it *stored*, not what was typed. `persisted: false` is not an error —
  it is the norm for a daemon with no ACL store, and reading it as failure
  would put an error on every successful rename. (#92)
- **`/perms`** — the permission mode, the standing allow/deny patterns, and
  the approval log. The log is the point: an allow-session granted an hour ago
  is invisible in every other surface. Since 1.10.0 a row can name who granted
  it. (#94)
- **Approval attribution on the permission card.** Answering a prompt now
  records the approver the daemon verified, beside the decision. The SPA never
  *sends* an approver — the server checks that field against its own verified
  caller, so anything the browser put there could only disagree — and it never
  fills a blank in with the reader's own identity. They are the likeliest
  author of any row and the most damaging to guess, because the log is
  consulted precisely when something got through that should not have. (#94)
- **Tool grants on `/specialists`**: per-source counts on the roster row, the
  full grouped grant on `/specialists <name>`. (#94)
- **`/subagents stop <name>`.** (#94)

### Changed

- **mast-web speaks attach protocol 1.12.0** (was 1.7.0). *[embedders]* Every
  new surface above is gated, so an older daemon loses controls rather than
  breaking — but the client now asks **three** capability questions instead of
  two, and the third defaults the other way. `emitsEvent` is about frames and
  `hasFeature` is about flags, where silence means a producer that predates
  the flag and *has* the feature; neither can answer "does this endpoint
  exist?", and the ACL and title routes carry no flag at all. So
  `protocolAtLeast()` joins them, and silence there means **off**: a server too
  old to have said is a server that will 404, and offering a Share control
  that 404s is worse than not offering one. (#90)
- **"N running" now counts sessions, not tabs.** Through 1.11.0 the browser
  could only answer "did I press send" — `state: "running"` was declared from
  the start and never produced, and `turn_in_flight` did not exist. A session
  another operator, an embedded TUI or a scheduler was driving looked idle in
  every surface this SPA draws: the fleet count, the panel footer, the busy
  pulse, the radar blip. A standing `GET /status` poll (ten seconds idle,
  three while held or in flight, stopped while the tab is hidden) makes the
  count honest. The two facts stay two facts, because `state` has one slot and
  pause outranks running in it: a session parked mid-turn reports "paused"
  while the turn the park interrupted is still executing, and a `⟳ turn in
  flight` slot in the footer is the only way that gets said. SEND and STOP
  keep their narrow local meaning — they are not things to do to an operator
  because somebody else is working. (#93)
- The tarball's mock backend (`mast-web-server --mode=mock`) advertises and
  implements 1.12.0, including a permission surface that can be prompted from
  outside (`POST /_mock/perms-prompt`) — it has no permission checker of its
  own, having no tools. (#90, #94)

### Fixed

- **`/pause`, `/continue` and `/abandon` were offered to backends that have no
  `/pause` route.** They were gated on the `pause` feature flag alone, and an
  absent flag reads as *on*, so a pre-1.5.0 daemon got all three. Caught by
  #91's version gate going past. Both gates now apply and they catch different
  backends: the flag catches one built without a `PauseController`, the
  version catches one built before the route existed. (#70, #91)
- The hold banner was drawn at **every** session: `.term-hold` sets
  `display:flex`, which beats the `[hidden]` attribute's UA rule. jsdom cannot
  see this, which is what the browser smoke suite is for. (#70)
- A `status-update` left at `streaming` was never retracted by
  `turn-complete` — not every producer retracts it — so a panel that believed
  the last frame it was given claimed to be working for the rest of the
  session. (#93)
- `client.js` documented `PauseResponse`'s keys as the short names the `pause`
  frame uses for the same two facts; they are `paused_since` and
  `pause_reason`. (#70)

### Known gaps

- **Nothing in CI has ever looked at the screen.** Every claim in this release
  is asserted by a test that runs headless. A manual walkthrough doc is
  written and in review; its acceptance criterion is a person running it once,
  which no presubmit can discharge.
  ([#99](https://github.com/go-steer/mast-web/issues/99))
- **The hold banner does not say how many subagents are still running** — the
  difference between "safe to walk away" and "wait". The subagent roster
  carries no status, and the one place a running count crosses the wire is an
  interrupt response, which a hold is not.
  ([#106](https://github.com/go-steer/mast-web/issues/106))
- **Upstream moved again before this tagged.** The work here is against
  protocol 1.12.0. By the tag, core-agent was at **1.19.0**, and two of those
  seven versions matter against a current daemon:
  - **1.13.0 — guardrail trip reasons are not shown.** A trip now rides its
    own `guardrail-trip` event instead of a `turn-error`, and this client does
    not know the event. You get a bare `canceled`, or nothing. That drops the
    one sentence that explains why the agent is about to refuse everything.
  - **1.18.0 — the permission card can name a decision that was not
    applied.** On auto mode's escalated prompts the daemon applies any allow
    as allow-once and says so in its reply; the card shows what was clicked.

  Both are the first items of the v0.6 catch-up.
- Unchanged from v0.4 and now v0.7 or later, behind the v0.6 catch-up:
  **`--auth-mode=oidc`** ([#86](https://github.com/go-steer/mast-web/issues/86)),
  the **Kind job running the mock rather than a real `core-agent`**
  ([#66](https://github.com/go-steer/mast-web/issues/66)), the **hosted SPA**
  ([#6](https://github.com/go-steer/mast-web/issues/6)), and **inline slash
  autocomplete** ([#43](https://github.com/go-steer/mast-web/issues/43)).

### Upgrading

- *[embedders]* Nothing to change. `core-agent` and `mast` can bump the
  embedded version; against a daemon older than the route a control is hidden
  rather than broken. What you get by *also* being on a current daemon:
  ≥1.10.0 for `/share` and rename, ≥1.12.0 for running counts that include
  turns this browser did not start. **The ceiling is the other direction:**
  embedded in a ≥1.13.0 daemon, guardrail trip reasons go missing (see Known
  gaps). That is no worse than v0.4.0 in the same binary, which did not know
  the event either. But it is the case to check before shipping it inside a
  current `core-agent`.
- *[hosting]* No new flags. Sharing grants to whatever identity string you
  type, and the agent enforces it against the caller it verified — so under
  `--auth-mode=none` every browser reaches the agent as the same caller and a
  grant is recorded without changing what anyone can see. Sharing is only
  meaningful in a deployment that authenticates at the edge (`proxy-header` or
  `iap-jwt`) and forwards the human as `X-Asserted-Caller`.

## [0.4.0] - 2026-09-15

**Consolidation, and the release where mast-web became something you can host
for more than one person.**

Two distinct bodies of work landed in this window. The first, through August,
turned the SPA into a real multi-user surface: a backend-for-frontend that
authenticates the human at its own edge, and two new shells. The second —
the [v0.4 plan](docs/v0.4-plan.md), eight roadmap PRs — was explicitly a
*consolidation* release: it retired the classic console, collapsed three
presentations to two, unified the state seam both of them grew around, and
made the container image deployable. Read together: the features arrived
first, and then the codebase was made to survive them.

The headline number is that `web/app.js` — 4,305 lines by the time it went —
is gone, and nothing it did was lost.

### Added

- **Hosted multi-user mode** *[hosting]*. `mast-web-server` gained a
  backend-for-frontend shape: it authenticates the human at its own HTTP edge
  and forwards that identity to the agent as `X-Asserted-Caller`, so **the
  browser never holds an agent credential** and the agent's per-caller ACLs
  apply to the person rather than to the service account. Two authenticating
  edge modes ship — `proxy-header` (an identity header from a trusted fronting
  proxy) and `iap-jwt` (a validated Google IAP assertion) — alongside the
  default `none`. `--allow-unauthenticated` is not a third mode but a required
  acknowledgement: running an open proxy on a non-loopback address is now
  something you have to say out loud. New flags: `--auth-mode`,
  `--auth-header`, `--iap-audience`, `--allow-unauthenticated`,
  `--backend-auth`, `--backend-audience`, `--external-url`,
  `--sse-max-lifetime`. (#48)
- **The SPA discovers its own attach API.** A hosted deployment serving the
  API under `--api-prefix` used to require a human to type `/attach` into a
  form. The server always knew the answer; now the SPA asks for it. (#55)
- **`spatial.html`** — a 3D room with one live terminal per session, camera,
  grid planes and a radar. (#49)
- **`solo.html`** — the same terminal at full size with no room: one panel
  filling the stage and a tab strip. Every open session stays mounted and
  connected, so a turn started in one tab keeps streaming while you read
  another. `alt+1`…`9` selects, `alt+[` / `alt+]` steps, `alt+w` closes, and
  the layout is restored on reload. (#53)
- **Session ownership, visible.** Session rows are marked mine vs shared,
  derived per-daemon from `whoami` — each backend runs its own auth mode, so
  two attached daemons can legitimately answer differently. A shared session
  offers no delete control. (#63)
- **Nine command surfaces ported into the surviving shells**, which was the
  bill for retiring the classic console: `/tools` (grouped by source),
  `/subagents` (with `events <name> [since]` drill-down), `/usage` (session
  totals plus the per-model split), `/whoami`, `/guardrails [reset]`, and
  session delete as a sidebar gesture. (#59, #60)
- **One capability table for every command.** `/help` is filtered by the same
  `available()` call that dispatch checks, so a command the backend does not
  support does not appear rather than failing when you run it. Window-level
  commands (`/attach`, `/theme`, `/layout`, `/batch`, `/shell`, `/shortcuts`)
  live in `web/shell.js` and join the same table, so a shell cannot shadow a
  built-in. (#45, #60)
- **A real status bar**, shared by both shells, reporting window-level facts
  only: agents up/down, terminals open and running, summed cost, and who is in
  front. Deliberately not the per-panel conn/model/turns/cost a panel already
  shows in its own footer. (#62)
- **Eleven themes**, up from six: Go brand, Google grayscale (dark/light),
  Google Cloud light, Google Pantheon (dark/light), Solarized (dark/light),
  high contrast, monochrome, paper.
- **Room audio for the spatial shell** — five synthesized cues, no sample
  files and no CDN. Each cue is a shape rather than a note, so a rising
  interval reads as arriving without anyone being told which is which. **Off
  by default and persisted**, because sound on a web page is an imposition
  until it has been asked for.
- **Attach protocol 1.4.0 → 1.7.0.** The pause gate (1.5.0 §2.8) is now held
  as state rather than inferred, because "paused" and "no turn running" are
  different facts and anyone — another tab, an embedded TUI, a scheduler, a
  cost ceiling — can cause the transition. Two sources report it and disagree
  for about a second at a time; an applied push beats a contradicting poll for
  a two-second window, then the server wins again. Also `wake` (1.7.0 §2.9),
  session titles, and two-way gating. **See *Known gaps* — the operator-facing
  hold UX is deliberately not in this release.** (#69)
- **Kubernetes manifests and a CI job that deploys them.** `deploy/k8s/` as a
  kustomize base plus a kind overlay, and `dev/tools/kind-cluster`, which is
  where the logic lives — `.github/workflows/kind.yml` is a thin wrapper, so a
  red CI run reproduces with one command on a laptop. The overlay seam is a
  Service name (`BACKEND_URL` → `mast-web-backend`), so a GKE overlay should
  be an image pin and an `AUTH_MODE` patch rather than a rewrite of the base.
  (#64)
- **`purser.Caller`** as the server's internal identity type, the shared
  contract the rest of go-steer is converging on. No behaviour change; it
  makes the eventual OIDC swap a wiring change rather than a type migration.
  (#65)
- **Smoke coverage grew from 5 specs to 19**, including `019-multi-user`,
  which asserts in a browser what the real-backend rig asserts over curl. The
  mock serves two identities, selected by a `mock_caller` cookie.
- Grounding evidence renders as chrome — a search row and a numbered sources
  strip — instead of nine opaque redirect URLs inside the assistant's bubble.

### Changed

- **`web/index.html` is now a 47-line shell chooser, not the application.**
  *[embedders]* Anyone serving the tarball at `/` gets a chooser rather than a
  console. It keeps its *name* on purpose: a static host has no Go server to
  rewrite `/` with, and `http.FileServer` on a directory without an
  `index.html` gives a listing or a 403. Shell precedence is `?shell=` →
  `localStorage['mast-web:shell']` → `solo`; a `?shell=` deep link
  deliberately does not persist. (#61)
- **`/config` is now behind authentication** *[hosting]*. It was previously
  exempt on the theory that an unauthenticated SPA must be able to discover
  that it is unauthenticated — which does not survive contact with how the SPA
  loads, since the document request is what gets 401'd, so an unauthenticated
  SPA is never running to ask. The exemption bought nothing and cost the
  deployment's map, API prefix included, which points at the path where the
  BFF stamps `BACKEND_TOKEN`. `/healthz` and `/readyz` are now the entire
  anonymous surface. (#55)
- **The state stores are factories.** `MastState.session` and
  `MastState.connection` no longer export singletons; `createSession()` and
  `createConnection()` are the whole surface, and every terminal holds its own
  pair. Tests assert the singletons stay gone. (#58, #61)
- **Stop cancels the turn again, instead of parking the agent.** A regression
  in the pause work; the fix is what makes this release correct without the
  hold UX. (#73)
- Per-turn cost is claimed from `usage-update.last_turn` rather than
  `turn-complete.cost_usd`, which does not carry it. The priced number arrives
  *before* the turn completes, so the old back-filled footer printed every
  cost one turn late and left the newest turn blank.
- `#spatial-hud` / `-sidebar` / `-status` are `#app-*`; `spatial.css` split
  into `chrome.css`, `panel.css` and a room-only `spatial.css`, with no
  selector defined in two sheets. **Colour rule going forward: `--accent`
  means "this one is live"** — selected, in front, mid-turn, under the
  pointer. A control at rest is `--text`. (#62)
- The Go directive moved to `1.26.6`, required by purser. (#65)

### Removed

- **`web/app.js`** (4,305 lines) and the classic console it drew. (#61)
- **`/stats`** — the same numbers as `/usage` from a worse source, and broken
  since the `byModel` alignment. **`/endpoint`** — these shells hold several
  backends at once, so one endpoint field is the wrong model.
  **`/replan`**. None were ported, each on purpose.
- The SSE token no longer rides in the URL, where it authenticated nothing and
  leaked into proxy logs. (#48)
- Three third-party browser bundles are vendored under `web/vendor/` instead
  of loaded from a CDN. (#48)
- `injectCitations()` and the `onGrounding` / `onSearchQueries` / `onURLFetch`
  callbacks — inline claim-anchored pills need spans that never cross the
  attach wire, so none of it could ever fire.

### Fixed

- Syntax highlighting never loaded at all: the CDN path was a CommonJS module
  that threw on load. (#48)
- `deleteSession` 415'd against every real backend. (#48)
- `--api-prefix=/` panicked at boot on a duplicate mux pattern. (#48)
- The sessions-list wire shape did not match what real backends send. (#41)
- The turn footer rendered above the reply, and attaching mid-session showed
  an empty transcript over a live conversation. (#51, #54)
- **The shipped image could not run `--mode=mock` at all** — the mode reads
  frames from disk and the distroless runtime layer carried none, so
  `docker run … --mode=mock` could only ever fail. The image now carries the
  conformance fixtures (~96KB next to a ~10MB binary). (#64)
- A flake in `smoke/014-replayed-history`: the test's click had to scroll the
  control into view, and scrolling to the top *is* the auto-load gesture, so
  the test raced the feature it was testing. (#85)

### Security

*[hosting]* — all of this applies to a hosted deployment, not to an embedded
tarball.

- A Content-Security-Policy is served with the shells, and proxied request
  lifetime is capped.
- **`proxy-header` duplicate-header impersonation.** `Header.Get` returns the
  first value, so a fronting proxy that *appends* rather than replaces let an
  attacker name any identity. Ambiguous identity headers are now refused
  outright.
- The browser holds no agent credential in any hosted mode (#48), and
  `/config` no longer discloses the deployment's map to anonymous callers
  (#55).

### Known gaps

Deliberately not in this release, each tracked:

- **The operator-facing hold UX** — banner, park, steer, `/continue`,
  `/abandon`. The pause gate is modelled in the store but has no UI. v0.4
  removes surface area and this adds a banner, three commands and a second
  input mode.
  ([#70](https://github.com/go-steer/mast-web/issues/70))
- **`--auth-mode=oidc`** stays a hard error rather than a half-implementation.
  It was long recorded as *blocked* on purser shipping `authn/oidc`; purser
  phase 1a is complete and tagged `v0.1.0`, so as of this release it is a
  scope choice, not a dependency.
  ([#86](https://github.com/go-steer/mast-web/issues/86))
- **The Kind job runs the mock, not a real `core-agent`.** An unqualified
  green Kind run reads as more than it is, and the workflow says so in its own
  comments. ([#66](https://github.com/go-steer/mast-web/issues/66))
- Inline slash autocomplete
  ([#43](https://github.com/go-steer/mast-web/issues/43)) and the hosted SPA
  on GitHub Pages ([#6](https://github.com/go-steer/mast-web/issues/6)).

### Upgrading

- *[embedders]* `core-agent` and `mast` can bump their embedded version. The
  one thing to check is that **`index.html` is a chooser now** — if your
  integration deep-links users into the console, point it at `solo.html` (or
  `index.html?shell=solo`) rather than `/`.
- *[hosting]* If you run `mast-web-server` behind a proxy, `/config` now
  requires authentication; only `/healthz` and `/readyz` are anonymous. If
  your proxy *appends* to an existing identity header rather than replacing
  it, requests will now be refused instead of silently trusting the first
  value — strip client-supplied copies at the edge.

## [0.3.0] - 2026-07-21

Multi-daemon fan-out, the observer footer, and the renderer registry — closing
the debt v0.2.0 deferred.

### Added

- **Multi-daemon peer fan-out.** Live SSE connections to every added daemon in
  parallel, so a cross-daemon session switch is instant. The sidebar
  aggregates sessions across daemons with per-daemon badges, persisted in
  `localStorage`. (#38)
- **Observer-mode footer stamping.** Externally-driven turns render fully —
  assistant text, tool chips, per-turn footer — without a matching
  `runPrompt`. (#37)
- **Renderer registry.** Server-advertised slash commands return
  `_render`-tagged payloads dispatched to built-in renderers: `text`,
  `markdown`, `json`, sortable `table`, `<details>`-based `tree`. An optional
  `_schema` (JSON-Schema Draft-07 subset) validates before render. (#35)
- **Batch runner against a real backend** — sequential inject-per-prompt with
  streaming row updates, a stop button, real TTFB and a cost column in the CSV
  export. (#39)
- **Playwright smoke suite** — headless Chromium against the standalone mock,
  one spec per conformance fixture, on every PR. (#36)
- Theme picker (6 themes) and a keyboard-shortcuts overlay. (#40)

### Changed

- `web/state/` observable-store refactor — behaviour-preserving, and what
  unblocked everything above. (#34)

## [0.2.1] - 2026-07-21

Static asset bundle; no user-visible change beyond the republished artifact.

## [0.2.0] - 2026-07-20

First release of `mast-web-<tag>.tar.gz` as the canonical artifact for
downstream agent binaries to fetch and embed via `go:embed`. See
[`docs/web-design.md`](docs/web-design.md) for how the embedding works.

[Unreleased]: https://github.com/go-steer/mast-web/compare/v0.8.1...HEAD
[0.8.1]: https://github.com/go-steer/mast-web/compare/v0.8.0...v0.8.1
[0.8.0]: https://github.com/go-steer/mast-web/compare/v0.7.0...v0.8.0
[0.7.0]: https://github.com/go-steer/mast-web/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/go-steer/mast-web/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/go-steer/mast-web/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/go-steer/mast-web/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/go-steer/mast-web/compare/v0.2.1...v0.3.0
[0.2.1]: https://github.com/go-steer/mast-web/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/go-steer/mast-web/releases/tag/v0.2.0
