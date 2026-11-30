# Teams capability

Version `1.0.0`. Dependencies: `competitions`, `participants`. Organization names and the caller's organization role come from the public `organizations.v1` contract, reached through the declared `competitions -> organizations` chain (same convention as `participants`). Disbanding reads `submissions.v1` lazily through the contract registry because `submissions` already depends on `teams`; declaring it here would form a cycle.

Owns team formation for a competition edition: team records, membership, captaincy, email invitations, and the team activity feed. All database access runs through `database.transaction({ organizationId })` so row-level security sees an organization context.

## Routes

All routes require authentication (`AuthGuard`) and read the organization from the `x-nethack-organization-id` header. The caller must be an active member of that organization.

| Method | Path | Access | Response |
| --- | --- | --- | --- |
| GET | `/api/v1/competitions/:editionId/teams` | active organization member | `listResponseSchema(teamSchema)` |
| POST | `/api/v1/competitions/:editionId/teams` | approved participant, no team in edition, submission window open | `teamSchema` (201) |
| GET | `/api/v1/teams/:teamId` | active organization member | `teamDetailSchema` |
| PATCH | `/api/v1/teams/:teamId` | captain or owner/organizer | `teamDetailSchema` |
| POST | `/api/v1/teams/:teamId/invitations` | captain only | `teamInvitationCreatedSchema` (201) |
| POST | `/api/v1/teams/:teamId/invitations/:invitationId/link` | captain only | `teamInvitationLinkSchema` |
| DELETE | `/api/v1/teams/:teamId/invitations/:invitationId` | captain only; pending invitations only | 204 |
| POST | `/api/v1/team-invitations/accept` | active organization member invitee with matching email | `teamInvitationAcceptanceSchema` |
| POST | `/api/v1/team-invitations/:invitationId/accept` | active organization member invitee with matching email | `teamInvitationAcceptanceSchema` |
| POST | `/api/v1/team-invitations/:invitationId/decline` | active organization member invitee with matching email | 204 |
| GET | `/api/v1/me/team-invitations` | active organization member | `listResponseSchema(myTeamInvitationSchema)` |
| DELETE | `/api/v1/teams/:teamId` | captain or owner/organizer; disbands the team | 204 |
| DELETE | `/api/v1/teams/:teamId/members/:userId` | captain or owner/organizer; non-captain self-removal allowed | 204 |
| POST | `/api/v1/teams/:teamId/captain` | current captain or owner/organizer | 204 |
| POST | `/api/v1/teams/:teamId/leave` | team member; a solo captain disbands the team | 204 |
| GET | `/api/v1/me/teams` | active organization member | `listResponseSchema(teamSchema)` |
| GET | `/api/v1/teams/:teamId/activity` | team member only | `listResponseSchema(auditLogSchema)` |

Invitation routes require `x-nethack-organization-id`, because `team_invitations` is protected by organization-scoped row-level security and the invitation cannot be located before an organization context is set. The header is only used as the RLS scope; the invitation's own organization, the caller's active membership, and the caller's email are still verified.

## Rules

- One team per participant per edition. Creation and acceptance lock the participant's `registrations` row (`SELECT ... FOR UPDATE`) and re-check `team_members` joined to `teams` inside the transaction. `participants.team_id` is kept in sync through the participants contract.
- Teams, their projects, and their submissions share one window: the edition status must be `published`, `registration_open`, `registration_closed`, or `active` and the current time must fall inside `startsAt`/`endsAt` when those are set. Creating, updating, inviting, accepting an invitation, removing a member, leaving, disbanding, and transferring captaincy all require the window to be open. Reopening a submission clears its lock but does not move the window.
- Only the `participant` organization role may create or join a team. Judges, organizers, and owners are refused with `409 conflict` before any team write; they may still administer teams through the captain/organizer routes. Accepting an invitation also requires an active membership, so a removed or suspended member cannot join. The role is read through `organizations.v1`.
- Team size is resolved live from the edition and division (`TeamRules.limits`) on every create, update, invite, and acceptance. Division limits override edition limits per field. The resolved maximum is stored on the team (`max_members`) for display, but enforcement never trusts the stored value. `status: "ready"` requires the resolved minimum and maximum.
- Team statuses are `forming`, `ready`, `withdrawn`, `disqualified`, `no_show`, and `disbanded`. Only `forming` and `ready` can change status; the other values are terminal. `disqualified` and `no_show` are organizer-only. A terminal status requires a trimmed reason of 5 to 500 characters, stored in `teams.status_reason` and returned as `statusReason`; returning to `forming` or `ready` clears it. Inactive teams reject updates, invitations, invitation acceptance, captain transfers, and readiness, while members may still leave.
- Captaincy is always a team membership. Transfers update `teams.captain_user_id` and both `team_members.role` rows in one transaction. A captain with other members cannot leave until captaincy is transferred; a solo captain leaves by disbanding. A team locked after its first submission refuses captain transfers until an organizer reopens the submission.
- Invitations use a 32-byte random token; only its SHA-256 hash is stored. Tokens expire after 7 days. The raw token and relative `/invitations?token=...` link are returned once when an invitation is created and again when the captain rotates the link for a pending invitation.
- Pending, unexpired invitations reserve roster seats: creating an invitation requires `members + pending invitations < the live resolved maximum`. Expired invitations are reported and treated as expired; they cannot be accepted, declined, revoked, or have their link rotated. Re-inviting the same email reuses the existing row with a fresh token and expiry.
- Disbanding keeps the team row and history: the status becomes `disbanded`, pending invitations are revoked, every member row is removed, and participants are detached. A team with any submission cannot be disbanded.
- PostgreSQL unique violations (`23505`) are mapped to `ConflictError` (team name, duplicate invitation, duplicate membership).
- Members list is visible to team members and owners/organizers. Invitations are visible only to the captain and owners/organizers. Team lists never include member emails; team detail returns member emails to team members and owners/organizers.
- Administration operations assume the caller is already an owner/organizer. A team with members cannot be deleted; the team row is locked, member rows are counted, and deletion refuses instead of removing members. Callers must also confirm through `submissions.v1` that the team has no submission.
- `forceDeleteTeam` and `forceDeleteTeams` remove a team regardless of members or submissions. Member and invitation rows cascade with the team; submissions, projects, and participants keep their history with `teamId` cleared by the foreign key. A missing team or a team outside the addressed edition is a `404`.
- `overrideTeamStatus` lets an organizer repair a mistaken status: every transition is allowed except into or out of `disbanded`, which stays terminal. The override is audited as `team.status.overridden` with the previous and next status.

## Domain events

- `teams.team.created` — team, organization, captain id/email.
- `teams.invitation.created` — invitation id, team, organization, email, raw token, role, expiry.
- `teams.invitation.accepted` — team, organization, captain user id.
- `teams.member.removed` — team, organization, removed user id (also emitted on leave).

Every mutation writes an `audit_logs` row with `entity_type = "team"` and `entity_id = teamId`; the activity route pages those rows.

## Contract

`TeamsContract` (`teams.v1`) exposes `getTeam`, `listEditionTeams`, `listEditionTeamsWithMembers`, `isTeamMember`, `hasActiveTeamMembership`, `getTeamForUser`, `countTeams`, `updateTeamStatus`, `deleteTeam`, `forceDeleteTeam`, `forceDeleteTeams`, and `overrideTeamStatus`. It also exports `submissionWindowState`, the shared window rule used by the teams, projects, and submissions capabilities. Each method opens its own organization-scoped transaction and reports `memberCount` from `team_members`; team summaries include `statusReason`. `hasActiveTeamMembership` reports any un-ended team membership in the organization across editions.

Administration methods (`updateTeamStatus`, `deleteTeam`, `forceDeleteTeam`, `forceDeleteTeams`, `overrideTeamStatus`) take a `{ userId, ip }` actor and assume authorization was already established. `updateTeamStatus` and `overrideTeamStatus` take the status reason and reject terminal statuses without a valid one. All enforce organization scope (and edition scope where applicable), audit with the actor, and never expose invitation tokens.
