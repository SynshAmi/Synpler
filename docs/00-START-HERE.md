# Synpler — Start Here

**For Antigravity (implementing agent). Read this first.**

Synpler is a Chrome extension plus a standalone web studio. Users capture audio from browser tabs (or import files), analyse it, separate stems, chop it into a playable sampler, program beats, transcribe MIDI, and arrange everything in a lightweight multitrack DAW, then export.

It is a **fun, approachable music playground**. It is not a professional DAW, and it is not just an analyser with a few controls. Every feature must work for real.

The owner (Suryansh) reviews progress and makes product decisions. You implement autonomously.

## Read in this order

1. `01-PRODUCT.md` — what to build: features, behaviour, acceptance criteria, golden path GP-1.
2. `02-ARCHITECTURE.md` — components, data model, interfaces, audio engine, storage, ML API.
3. `03-IMPLEMENTATION-PLAN.md` — spikes, milestones, dependencies, risks.
4. `04-ENGINEERING.md` — conventions, testing, local dev, deployment, configuration, licences.
5. `05-DECISIONS.md` — decision log, assumptions register, known limitations, open questions.
6. `06-STATUS.md` — status tracker **you** maintain.

If two documents conflict: `01-PRODUCT.md` wins on behaviour, `02-ARCHITECTURE.md` wins on structure. Log the conflict and your resolution in `05-DECISIONS.md`.

## Feature status labels

| Label | Meaning |
|---|---|
| **COMPLETE** | Works end to end in the real app; every acceptance criterion passes; evidence recorded in `06-STATUS.md`. |
| **SIMPLIFIED** | Works end to end with documented limits. Limits are listed in `05-DECISIONS.md` §3 and visible in the UI where they affect the user. |
| **EXPERIMENTAL** | Works end to end but output quality isn't guaranteed; the UI warns the user. |
| **FUTURE** | Not built in v1. Listed so it isn't lost. Don't build it unless the owner asks. |

- A feature whose UI exists but doesn't do its job is **not started**. UI alone is never progress toward a label.
- Every feature has a **target label** in `01-PRODUCT.md` §4. Shipping below the target needs an owner decision.

## Operating rules

1. **Decide and continue.** For details the docs don't specify, make a simple, feasible choice and keep going. Log it in `05-DECISIONS.md` if it is significant: it affects architecture, data formats, dependencies, user-visible behaviour, or involves a real trade-off. Don't log trivia.
2. **Stop and ask the owner only when:**
   - a gating spike (S1, S3, S6) fails its pass criteria;
   - a feature cannot reach its target label;
   - you would need to change product behaviour defined in `01-PRODUCT.md`;
   - a licence conflict appears;
   - you want a dependency that is not listed in `04-ENGINEERING.md` §9 and is heavy (> ~1 MB gzipped added to the main bundle) or not permissively licensed.

   When you stop, bring: what happened, the evidence, 2–3 options and your recommendation.
3. **No silent scope changes.** Don't remove, replace or weaken agreed features without an owner decision. Don't add features beyond `01-PRODUCT.md`, except small UX polish (log it).
4. **Estimates are not facts.** Numbers in these docs that depend on `A-xxx` assumptions are unverified. Verify them; record measurements; never show unverified numbers to users as guarantees.
5. **Keep `06-STATUS.md` current** at the end of every working session and milestone.
6. **Audio content rules:** never commit copyrighted audio (fixtures are generated); no DRM circumvention; capture only via Chrome's `tabCapture` API.
7. **Build order:** follow `03-IMPLEMENTATION-PLAN.md`. Run the spikes first.
8. **GitHub as shared source of truth:** Never push directly to `main`. Implement work on feature branches and open PRs. Update relevant docs (`05-DECISIONS.md`, `06-STATUS.md`, etc.) in the same work cycle and push alongside code changes, including relevant test commands and evidence in every PR description.

## Definition of done (whole project)

- Every feature in `01-PRODUCT.md` §4 is at its target label, with evidence in `06-STATUS.md`.
- GP-1 passes as an automated test and as a manual run with real music.
- All automated tests pass; the manual QA checklist (`04-ENGINEERING.md` §5.6) is completed and recorded.
- A fresh clone runs locally by following `04-ENGINEERING.md` §6 and the repo README alone.
- `05-DECISIONS.md` (decisions, assumption results, limitations) is up to date.
