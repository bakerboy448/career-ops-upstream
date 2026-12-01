# Mode: refresh — re-score everything against the current profile (zero LLM)

Use this whenever the user changes their targeting (archetypes, comp floor, culture
preferences, IC-vs-management, employer-type weights in `modes/_profile.md` or
`config/profile.yml`) and wants every already-evaluated role re-ranked WITHOUT
paying for a fresh LLM evaluation of each one.

## Why this exists

A full LLM re-score of the pipeline is slow and costs real tokens, and most of
that cost is re-reading job descriptions that have not changed. The JD facts are
stable; only the profile changes. So the expensive facts are cached once (each
report's `## Machine Summary` YAML), and re-scoring is a deterministic decision
tree over that cache. Re-scoring all roles then takes seconds and is free.

## One command

```bash
npm run refresh
```

That runs three steps in order:

1. `node build-features.mjs` — parse every `reports/*.md` Machine-Summary block
   into `data/features.json` (company_type, is_canadian, ic_vs_mgmt, comp band,
   archetype, existing score).
2. `node rescore.mjs --summary` — score each cached role against the profile
   calibration rules with the decision tree in `rescore.mjs` (weights live in one
   `WEIGHTS` object; tune them there, they map 1:1 to the profile rules).
3. `node shortlist.mjs --summary` — combine fit score + all-in comp
   (`all-in-comp.mjs`) + culture flags into a ranked "apply to these" list, and
   flag PURSUE-tier roles whose all-in comp cannot clear the user's floor
   (`fit-yes / comp-no`).

## Finding NEW roles is a separate step

`refresh` only re-scores roles already evaluated. To pull new postings first
(credit unions, Canadian banks, etc. configured in `portals.yml`):

```bash
op run --env-file .env -- node scan.mjs --verify
```

Then run `npm run refresh` to score the newly-found roles. Full loop:
`scan` (find) -> `refresh` (score + rank).

## When the tree disagrees with your gut

The tree encodes the profile rules literally. If a role is ranked wrong, the fix
is usually a profile-rule edit (`modes/_profile.md` scoring calibration) or a
`WEIGHTS`/classifier tweak in `rescore.mjs` / `build-features.mjs`, not a manual
score override. Re-run `npm run refresh` after any such edit.
