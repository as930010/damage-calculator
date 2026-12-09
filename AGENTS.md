# Project development rules

- Use this repository's single primary working directory for normal development. Do not create or use additional Git worktrees for this project.
- Keep `main` as the only long-term development baseline. Ordinary branches in this same working directory are allowed for isolated changes; preserve or commit working changes before switching branches.
- Before handoff, state clearly which changes are uncommitted, committed but unpushed, pushed but not deployed, deployed, and not yet integrated.
- Keep the seasonal theme as a removable visual module. Put functionality, calculation/data changes, shared UI/UX, accessibility, and responsive layout in the main codebase; seasonal files may contain visual styling and decorative effects only.
- Do not remove user data, unintegrated work, or files with uncertain purpose. Verify generated artifacts and references before cleaning them; do not use broad Git cleanup commands.
- Do not retain, commit, or push temporary diagnostic tools, cleanup utilities, browser test profiles, screenshots, traces, test logs, or test/audit result reports. Run transient checks in memory when possible; remove required temporary artifacts immediately after use. Keep the existing formal automated tests and build/data validation scripts. Only retain a diagnostic artifact when the user explicitly requests it.
- For structural codebase exploration, use the installed `codebase-memory` skill.

## Scope and verification

- Size the implementation, investigation, tests, and safeguards to the affected paths and reversibility. Distinguish reproduced defects, risks supported by source or tests, and unverified hypotheses.
- Continue with the smallest maintainable solution that meets the requested scope. An explicitly requested contract upgrade needs an end-to-end implementation. Stop an affected operation only for a concrete blocker, and give evidence, impact, and available alternatives.
- Check copy and local styles with focused verification. Expand coverage for shared calculations, persisted formats, historical compatibility, releases, and known regressions. Keep formal CI intact.
- Prefer existing mechanisms. Add abstractions, dependencies, backups or migration infrastructure only for a demonstrated recurring need or contract. Evaluate correctness, maintainability and data protection. Tool counts, test counts and isolated metrics do not establish usability or quality.

## Catalog identity

- Persist and exchange stable item IDs scoped to the field, slot and application. Give series their own permanent IDs, distinct from item IDs and tier effect IDs. Reference series by ID for membership, order and conditions.
- Published IDs, field codes, hashes and historical identity records are permanent. Correct translations in the authoritative name field. Resolve labels at display time.
- Resolve historical names only at versioned import and migration boundaries. Preserve original fixtures and validate old snapshots under their published contract before conversion. Version changes to stored semantics explicitly.
