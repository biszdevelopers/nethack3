import { describe, expect, it } from "vitest";
import { ConflictError, ForbiddenError, ValidationError } from "../../../core/errors.js";
import { TeamRules, type EditionTeamPolicy, type TeamSizeLimits } from "../domain/team-rules.js";

const openEdition: EditionTeamPolicy = {
    status: "registration_open",
    startsAt: null,
    endsAt: null,
    teamMinSize: 2,
    teamMaxSize: 4,
};

const limits: TeamSizeLimits = { min: 2, max: 4 };

describe("TeamRules.limits", () => {
    it("uses edition limits without a division", () => {
        expect(TeamRules.limits(openEdition, null)).toEqual({ min: 2, max: 4 });
    });

    it("lets division limits override edition limits", () => {
        expect(TeamRules.limits(openEdition, { minTeamSize: 3, maxTeamSize: 8 })).toEqual({
            min: 3,
            max: 8,
        });
    });

    it("falls back per field when a division limit is absent", () => {
        expect(TeamRules.limits(openEdition, { minTeamSize: null, maxTeamSize: 6 })).toEqual({
            min: 2,
            max: 6,
        });
        expect(TeamRules.limits(openEdition, { minTeamSize: 5, maxTeamSize: null })).toEqual({
            min: 5,
            max: 4,
        });
    });
});

describe("TeamRules capacity", () => {
    it("rejects an invitation when the team is full", () => {
        expect(() => TeamRules.assertCapacity(4, limits)).toThrow(ConflictError);
    });

    it("allows an invitation below capacity", () => {
        expect(() => TeamRules.assertCapacity(3, limits)).not.toThrow();
    });
});

describe("TeamRules invitation capacity", () => {
    it("allows an invitation while members plus pending invitations leave a seat", () => {
        expect(() => TeamRules.assertInviteCapacity(2, 1, limits)).not.toThrow();
        expect(() => TeamRules.assertInviteCapacity(1, 0, limits)).not.toThrow();
    });

    it("rejects an invitation that would fill the team with pending invitations", () => {
        expect(() => TeamRules.assertInviteCapacity(2, 2, limits)).toThrow(ConflictError);
        expect(() => TeamRules.assertInviteCapacity(4, 0, limits)).toThrow(ConflictError);
    });
});

describe("TeamRules invitation lifecycle", () => {
    const now = new Date("2026-01-01T00:00:00.000Z");

    it("treats a pending invitation past its expiry as expired", () => {
        expect(() =>
            TeamRules.assertInvitationPending("pending", new Date("2025-12-31T23:59:59.000Z"), now),
        ).toThrow(/expired/i);
        expect(() =>
            TeamRules.assertInvitationPending("pending", new Date("2026-01-02T00:00:00.000Z"), now),
        ).not.toThrow();
    });

    it("rejects accepted, declined, and revoked invitations", () => {
        for (const status of ["accepted", "declined", "revoked", "expired"] as const) {
            expect(() =>
                TeamRules.assertInvitationPending(
                    status,
                    new Date("2026-01-02T00:00:00.000Z"),
                    now,
                ),
            ).toThrow(ConflictError);
        }
    });

    it("only lets the addressed email respond", () => {
        expect(() =>
            TeamRules.assertInvitationMatchesEmail("Member@Example.com", "member@example.com"),
        ).not.toThrow();
        expect(() =>
            TeamRules.assertInvitationMatchesEmail("other@example.com", "member@example.com"),
        ).toThrow(ForbiddenError);
    });
});

describe("TeamRules readiness", () => {
    it("requires the minimum team size", () => {
        expect(() => TeamRules.assertReady(1, limits)).toThrow(ConflictError);
    });

    it("rejects readiness above the maximum team size", () => {
        expect(() => TeamRules.assertReady(5, limits)).toThrow(ConflictError);
    });

    it("accepts readiness at both limits", () => {
        expect(() => TeamRules.assertReady(2, limits)).not.toThrow();
        expect(() => TeamRules.assertReady(4, limits)).not.toThrow();
    });
});

describe("TeamRules submission window", () => {
    const now = new Date("2026-01-01T00:00:00.000Z");

    it("accepts every open edition status", () => {
        for (const status of [
            "published",
            "registration_open",
            "registration_closed",
            "active",
        ] as const) {
            expect(() =>
                TeamRules.assertSubmissionsOpen({ ...openEdition, status }, now),
            ).not.toThrow();
        }
    });

    it("rejects editions that are not accepting work", () => {
        for (const status of [
            "draft",
            "judging",
            "voting",
            "paused",
            "completed",
            "archived",
        ] as const) {
            expect(() => TeamRules.assertSubmissionsOpen({ ...openEdition, status }, now)).toThrow(
                ConflictError,
            );
        }
    });

    it("enforces the scheduled window inclusively", () => {
        const windowed: EditionTeamPolicy = {
            ...openEdition,
            startsAt: "2026-01-10T00:00:00.000Z",
            endsAt: "2026-01-20T00:00:00.000Z",
        };
        expect(() =>
            TeamRules.assertSubmissionsOpen(windowed, new Date("2026-01-01T00:00:00Z")),
        ).toThrow(/not opened/i);
        expect(() =>
            TeamRules.assertSubmissionsOpen(windowed, new Date("2026-01-25T00:00:00Z")),
        ).toThrow(/deadline has passed/i);
        expect(() =>
            TeamRules.assertSubmissionsOpen(windowed, new Date("2026-01-10T00:00:00Z")),
        ).not.toThrow();
        expect(() =>
            TeamRules.assertSubmissionsOpen(windowed, new Date("2026-01-20T00:00:00Z")),
        ).not.toThrow();
    });

    it("accepts editions without a start or end time", () => {
        expect(() =>
            TeamRules.assertSubmissionsOpen(openEdition, new Date("2030-01-01T00:00:00Z")),
        ).not.toThrow();
    });
});

describe("TeamRules registration eligibility", () => {
    it("requires an approved registration", () => {
        expect(() => TeamRules.requireApprovedRegistration(null)).toThrow(ForbiddenError);
        expect(() => TeamRules.requireApprovedRegistration({ status: "pending" })).toThrow(
            ForbiddenError,
        );
        expect(() => TeamRules.requireApprovedRegistration({ status: "waitlisted" })).toThrow(
            ForbiddenError,
        );
    });

    it("returns the approved registration", () => {
        const registration = { status: "approved" as const };
        expect(TeamRules.requireApprovedRegistration(registration)).toBe(registration);
    });
});

describe("TeamRules role conflict", () => {
    it("lets participants, including teamless users, join or create a team", () => {
        expect(() => TeamRules.assertParticipantRole("participant")).not.toThrow();
        expect(() => TeamRules.assertParticipantRole(null)).not.toThrow();
    });

    it("refuses judges, organizers, and owners from joining or creating a team", () => {
        for (const role of ["judge", "organizer", "owner"] as const) {
            expect(() => TeamRules.assertParticipantRole(role)).toThrow(ConflictError);
        }
    });

    it("requires an active participant membership to accept an invitation", () => {
        expect(() => TeamRules.assertActiveParticipantRole("participant")).not.toThrow();
        expect(() => TeamRules.assertActiveParticipantRole(null)).toThrow(ForbiddenError);
        for (const role of ["judge", "organizer", "owner"] as const) {
            expect(() => TeamRules.assertActiveParticipantRole(role)).toThrow(ConflictError);
        }
    });

    it("still lets organizers administer a team", () => {
        expect(() =>
            TeamRules.assertCaptainOrOrganizer("captain", "organizer", true),
        ).not.toThrow();
    });
});

describe("TeamRules deletion", () => {
    it("allows deleting a team without members", () => {
        expect(() => TeamRules.assertCanDelete(0)).not.toThrow();
    });

    it("refuses to delete a team with members", () => {
        expect(() => TeamRules.assertCanDelete(1)).toThrow(ConflictError);
    });
});

describe("TeamRules captain rules", () => {
    const captainUserId = "captain";
    const memberUserId = "member";

    it("allows only the captain to invite", () => {
        expect(() => TeamRules.assertCaptainOnly(captainUserId, captainUserId)).not.toThrow();
        expect(() => TeamRules.assertCaptainOnly(captainUserId, memberUserId)).toThrow(
            ForbiddenError,
        );
    });

    it("allows the captain or an organizer to manage the team", () => {
        expect(() =>
            TeamRules.assertCaptainOrOrganizer(captainUserId, captainUserId, false),
        ).not.toThrow();
        expect(() =>
            TeamRules.assertCaptainOrOrganizer(captainUserId, memberUserId, true),
        ).not.toThrow();
        expect(() =>
            TeamRules.assertCaptainOrOrganizer(captainUserId, memberUserId, false),
        ).toThrow(ForbiddenError);
    });

    it("refuses to remove or leave without transferring captaincy", () => {
        expect(() => TeamRules.assertNotRemovingCaptain(captainUserId, captainUserId)).toThrow(
            ConflictError,
        );
        expect(() => TeamRules.assertNotRemovingCaptain(captainUserId, memberUserId)).not.toThrow();
        expect(() => TeamRules.assertCanLeave(captainUserId, captainUserId)).toThrow(ConflictError);
        expect(() => TeamRules.assertCanLeave(captainUserId, memberUserId)).not.toThrow();
    });

    it("lets a solo captain leave by disbanding and requires transfer otherwise", () => {
        expect(() => TeamRules.assertCaptainMayLeave(1)).not.toThrow();
        expect(() => TeamRules.assertCaptainMayLeave(2)).toThrow(/transfer captaincy/i);
    });

    it("refuses to disband a team with a submission", () => {
        expect(() => TeamRules.assertCanDisband(false)).not.toThrow();
        expect(() => TeamRules.assertCanDisband(true)).toThrow(ConflictError);
    });

    it("refuses mutations on an inactive team", () => {
        expect(() => TeamRules.assertActiveTeam("disbanded")).toThrow(ConflictError);
        expect(() => TeamRules.assertActiveTeam("withdrawn")).toThrow(ConflictError);
        expect(() => TeamRules.assertActiveTeam("disqualified")).toThrow(ConflictError);
        expect(() => TeamRules.assertActiveTeam("no_show")).toThrow(ConflictError);
        expect(() => TeamRules.assertActiveTeam("forming")).not.toThrow();
        expect(() => TeamRules.assertActiveTeam("ready")).not.toThrow();
    });

    it("rejects roster and metadata changes after the team is locked", () => {
        expect(() => TeamRules.assertNotLocked(null)).not.toThrow();
        expect(() => TeamRules.assertNotLocked(new Date())).toThrow(ConflictError);
        expect(() => TeamRules.assertNotLocked(new Date())).toThrow("locked");
    });
});

describe("TeamRules status reasons", () => {
    it("clears the reason for active statuses", () => {
        expect(TeamRules.statusReason("forming", "Stale reason")).toBe("");
        expect(TeamRules.statusReason("ready", undefined)).toBe("");
    });

    it("requires a trimmed reason of 5 to 500 characters for terminal statuses", () => {
        for (const status of ["withdrawn", "disqualified", "no_show", "disbanded"] as const) {
            expect(() => TeamRules.statusReason(status, "")).toThrow(ValidationError);
            expect(() => TeamRules.statusReason(status, "    ")).toThrow(ValidationError);
            expect(() => TeamRules.statusReason(status, "four")).toThrow(ValidationError);
            expect(() => TeamRules.statusReason(status, "x".repeat(501))).toThrow(ValidationError);
            expect(TeamRules.statusReason(status, "  Left early  ")).toBe("Left early");
        }
    });
});

describe("TeamRules status transitions", () => {
    it("allows active teams to become ready or terminal", () => {
        for (const status of [
            "ready",
            "withdrawn",
            "disqualified",
            "no_show",
            "disbanded",
        ] as const) {
            expect(() => TeamRules.assertStatusTransition("forming", status)).not.toThrow();
            expect(() => TeamRules.assertStatusTransition("ready", status)).not.toThrow();
        }
        expect(() => TeamRules.assertStatusTransition("ready", "forming")).not.toThrow();
    });

    it("allows re-applying the current status", () => {
        for (const status of [
            "forming",
            "ready",
            "withdrawn",
            "disqualified",
            "no_show",
            "disbanded",
        ] as const) {
            expect(() => TeamRules.assertStatusTransition(status, status)).not.toThrow();
        }
    });

    it("keeps terminal statuses closed", () => {
        for (const status of ["withdrawn", "disqualified", "no_show", "disbanded"] as const) {
            expect(() => TeamRules.assertStatusTransition(status, "forming")).toThrow(
                ConflictError,
            );
            expect(() => TeamRules.assertStatusTransition(status, "ready")).toThrow(ConflictError);
        }
    });

    it("lets an organizer override every transition except around disbanded", () => {
        for (const from of ["withdrawn", "disqualified", "no_show"] as const) {
            expect(() => TeamRules.assertOverrideTransition(from, "forming")).not.toThrow();
            expect(() => TeamRules.assertOverrideTransition(from, "ready")).not.toThrow();
        }
        expect(() => TeamRules.assertOverrideTransition("forming", "ready")).not.toThrow();
        expect(() => TeamRules.assertOverrideTransition("ready", "withdrawn")).not.toThrow();
        expect(() => TeamRules.assertOverrideTransition("disbanded", "forming")).toThrow(
            ConflictError,
        );
        expect(() => TeamRules.assertOverrideTransition("forming", "disbanded")).toThrow(
            ConflictError,
        );
        expect(() => TeamRules.assertOverrideTransition("disbanded", "disbanded")).not.toThrow();
    });
});
