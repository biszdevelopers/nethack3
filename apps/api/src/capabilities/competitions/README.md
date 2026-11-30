# Competitions capability

Owns competition series, competition editions, divisions, and the edition schedule (`milestones`). It defines what a competition is, when it runs, how teams are sized, and which divisions exist. Registrations, participants, teams, projects, submissions, judging, and voting belong to other capabilities.

## Dependencies

- `organizations` (`organizations.v1`) for organization summaries and public showcase settings.
- Core services: database transactions, clock, audit log, transactional outbox.

## Public contracts

`competitions.v1` (`COMPETITIONS_CONTRACT`):

| Method | Behavior |
| --- | --- |
| `getEdition(organizationId, editionId)` | Edition summary including its series name. Runs in a transaction scoped to `organizationId` so row-level security exposes drafts. |
| `getDivision(organizationId, divisionId)` | Division summary. Runs in an organization-scoped transaction. |
| `listEditions(organizationId)` | All editions for an organization, newest first, including their series name. Runs in an organization-scoped transaction. |
| `isPublicEdition(editionId)` | True when the edition is visible through the public RLS predicate. Called without tenant context. |
| `deleteEdition(organizationId, editionId)` | Deletes an edition and the rows that cascade from it (divisions, milestones, rubrics, registrations, teams, projects, submissions, voting rounds, awards, results). Locks the edition row first, then returns `false` when it no longer exists. Callers must refuse the delete while the edition is running or still holds that data. |

## Tables

Owned writes: `competition_series`, `competition_editions`, `divisions`, `milestones`.

`competition_editions` stores the public theme (`theme_name`, `theme_description`, both nullable), the organizer contact channels (`contact_email`, `contact_url`, both nullable), and the results visibility switches (`show_scores`, `show_ranking`, both non-null, default `false`). Organizers set them on create and update; the public competition payload exposes all six. `contact_email` must be a valid address, `contact_url` must be `https`, and a blank value means not configured (`null`).

Read-only counts used by the edition detail response: `registrations`, `teams`, `submissions`, always scoped by `organization_id` and `edition_id` inside an organization transaction. Public detail reads published `projects` and `teams` through the RLS public predicates; it does not bypass row-level security. The public organization route resolves the slug against `organizations` and then uses `organizations.v1` for the summary and showcase decision.

## Routes and permissions

All routes require authentication unless listed as public. `x-nethack-organization-id` establishes the organization context for routes whose path has no organization id.

| Method | Route | Permission |
| --- | --- | --- |
| GET | `/api/v1/organizations/:organizationId/competitions` | Active organization member |
| POST | `/api/v1/organizations/:organizationId/competitions` | Owner or organizer |
| PATCH | `/api/v1/organizations/:organizationId/competitions/:seriesId` | Owner or organizer |
| DELETE | `/api/v1/organizations/:organizationId/competitions/:seriesId` | Owner or organizer |
| GET | `/api/v1/organizations/:organizationId/editions` | Owner or organizer |
| GET | `/api/v1/organizations/:organizationId/competitions/:seriesId/editions` | Owner or organizer |
| POST | `/api/v1/organizations/:organizationId/competitions/:seriesId/editions` | Owner or organizer |
| GET | `/api/v1/competitions/:editionId` | Active organization member |
| PATCH | `/api/v1/competitions/:editionId` | Owner or organizer |
| PATCH | `/api/v1/competitions/:editionId/approval` | Owner or organizer |
| POST | `/api/v1/competitions/:editionId/publish` | Owner or organizer |
| GET | `/api/v1/competitions/:editionId/divisions` | Active organization member |
| POST | `/api/v1/competitions/:editionId/divisions` | Owner or organizer |
| PATCH | `/api/v1/competitions/:editionId/divisions/:divisionId` | Owner or organizer |
| DELETE | `/api/v1/competitions/:editionId/divisions/:divisionId` | Owner or organizer |
| GET | `/api/v1/competitions/:editionId/milestones` | Active organization member |
| POST | `/api/v1/competitions/:editionId/milestones` | Owner or organizer |
| PATCH | `/api/v1/competitions/:editionId/milestones/:milestoneId` | Owner or organizer |
| DELETE | `/api/v1/competitions/:editionId/milestones/:milestoneId` | Owner or organizer |
| GET | `/api/v1/public/competitions` | Public, cacheable |
| GET | `/api/v1/public/competitions/:slug` | Public, cacheable |
| GET | `/api/v1/public/organizations/:slug` | Public, cacheable |

## Rules

- Edition status transitions are allowlisted: `draft -> published`, `published -> registration_open | archived`, `registration_open -> registration_closed | archived`, `registration_closed -> active | archived`, `active -> judging | completed | archived`, `judging -> voting | completed | archived`, `voting -> completed | archived`, `completed -> archived`. Anything else is a conflict.
- `POST /publish` and a status change to `published` are allowed from `draft` only. Publishing sets `publishedAt` and emits `competitions.edition.published`.
- `PATCH /approval` with `{ approved: boolean }` records `boardApprovedAt` and the caller, or clears both. It is separate from `requiresBoardApproval`, which is set on create/update. A blank shell defaults `requiresBoardApproval` to true.
- Activation readiness is checked for both publish paths. A blank shell needs a theme name, `startsAt`, `endsAt`, and board approval. Any edition with `requiresBoardApproval` needs board approval. One `409 conflict` lists every missing item. Judging rubric readiness belongs to the judging capability, so it remains an administration preflight check rather than a publish blocker here.
- Edition creation accepts `copyFromEditionId` to copy theme, schedule dates, timezone, team sizes, rules, contact fields, divisions, and milestones from another edition in the same series. It never copies registrations, teams, projects, results, or a judging rubric. `isBlankStart: true` creates only the shell and cannot be combined with a copy.
- Team size bounds (`teamMinSize <= teamMaxSize`) and date ordering are validated on create and on update using the merged edition state. Division bounds use the same rule. Update also rejects `resultsOpenAt` earlier than `startsAt` when both are set (`400 validation_error`).
- Edition lists are organizer views of every status, newest first, with cursor/limit pagination and an optional `seriesId` filter. `GET /organizations/:organizationId/competitions/:seriesId/editions` is the series-scoped equivalent.
- Series slug is immutable. Series updates accept name and description only.
- A series can be deleted only when it has no editions. A division can be deleted only when no registrations or teams reference it. Milestones can be deleted freely. Refused deletes return `409 conflict`.
- `deleteEdition` is a contract-only operation: it removes an edition and everything that cascades from it, so the administration capability owns the guard that refuses a running edition or one that still holds teams, registrations, submissions, published results, or awards. The edition row is locked before the delete, which serializes the delete with in-flight child inserts; a child row committed between the guard and the lock is still cascaded.
- Series and edition slugs are unique per organization; divisions are unique per edition. PostgreSQL `23505` violations become `409 conflict`.
- Edition detail counts are real row counts. Missing rows produce `0`.
- Divisions are ordered by name, milestones by occurrence time.
- Public listing and detail query without tenant context; the RLS public predicates hide drafts and non-showcased projects. Edition slugs are unique per organization, so the global public slug lookup returns the most recently published visible edition when the same slug exists in more than one organization.
- Public organization pages require `organization_settings.public_showcase_enabled`.
- Public list and detail reveal `themeName`/`themeDescription` only for `active`, `judging`, `voting`, `completed`, and `archived`. For `published`, `registration_open`, `registration_closed`, and `paused` the theme is masked to `null`; paused editions are also absent from public results. Organizer responses always include the theme.

## Audit and events

Audited organizer mutations:

- `competition.series.created`
- `competition.series.updated`
- `competition.series.deleted`
- `competition.edition.created`
- `competition.edition.updated`
- `competition.edition.published`
- `competition.edition.approved`
- `competition.edition.approval_revoked`
- `competition.division.created`
- `competition.division.updated`
- `competition.division.deleted`
- `competition.milestone.created`
- `competition.milestone.updated`
- `competition.milestone.deleted`

Published event: `competitions.edition.published` with `{ editionId, organizationId, actorUserId, name, slug, publishedAt }`.

`competition.edition.deleted` is written by the administration capability through Core audit because the delete contract carries no actor; it records `{ editionId, name, slug }`.

## Tests

`tests/competition-rules.test.ts` covers every allowed and forbidden status transition, publish eligibility, team-size bounds, date ordering including results release before the start, division bounds, and the series/division deletion guards. `tests/edition-lifecycle.test.ts` covers lifecycle transitions, the empty-edition delete, and the results release update validation against a fake repository. `tests/edition-theme.test.ts` covers the theme fields and results visibility flags in the create, update, and public contracts. `tests/contact-channels.test.ts` covers organizer contact validation and the public contact payload. `tests/season-approval.test.ts` covers approval transitions, copy/blank-shell creation, activation blockers, and public theme masking. The tests are pure and do not require a database.

## Extraction

The folder depends on organizations only through `organizations.v1` and on Core interfaces for transactions, clock, audit, and events. To extract it, move `apps/api/src/capabilities/competitions` to a package, keep the contract and event names stable, and provide the same Core interfaces. No other capability imports its domain, application, infrastructure, or HTTP files.
