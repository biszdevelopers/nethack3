import { describe, expect, it } from "vitest";
import { ConflictError } from "../../../core/errors.js";
import { isOrganizerRole } from "../../../http/guards.js";
import { AdministrationRules } from "../domain/administration-rules.js";

describe("AdministrationRules.assertCanRevoke", () => {
    it("refuses to revoke the last global administrator", () => {
        expect(() => AdministrationRules.assertCanRevoke(1)).toThrow(ConflictError);
    });

    it("refuses when no administrator remains", () => {
        expect(() => AdministrationRules.assertCanRevoke(0)).toThrow(ConflictError);
    });

    it("allows revocation while another administrator remains", () => {
        expect(() => AdministrationRules.assertCanRevoke(2)).not.toThrow();
    });
});

describe("organization role guards", () => {
    it("permits owners and organizers", () => {
        expect(isOrganizerRole("owner")).toBe(true);
        expect(isOrganizerRole("organizer")).toBe(true);
    });

    it("rejects judges and participants", () => {
        expect(isOrganizerRole("judge")).toBe(false);
        expect(isOrganizerRole("participant")).toBe(false);
    });
});

describe("AdministrationRules submission guards", () => {
    it("refuses to reopen after a submitted evaluation", () => {
        expect(() => AdministrationRules.assertNoSubmittedEvaluations(1)).toThrow(ConflictError);
        expect(() => AdministrationRules.assertNoSubmittedEvaluations(0)).not.toThrow();
    });

    it("refuses to reopen after results are published", () => {
        expect(() => AdministrationRules.assertResultsNotPublished(true)).toThrow(ConflictError);
        expect(() => AdministrationRules.assertResultsNotPublished(false)).not.toThrow();
    });
});

describe("AdministrationRules team deletion guards", () => {
    it.each([
        "draft",
        "published",
        "registration_open",
        "registration_closed",
        "active",
        "judging",
        "voting",
        "paused",
    ] as const)("allows force deletion while the edition is %s", (status) => {
        expect(() => AdministrationRules.assertTeamDeletionAllowed(status)).not.toThrow();
    });

    it.each(["completed", "archived"] as const)(
        "refuses force deletion after results freeze the edition (%s)",
        (status) => {
            expect(() => AdministrationRules.assertTeamDeletionAllowed(status)).toThrow(
                ConflictError,
            );
        },
    );
});

describe("AdministrationRules edition deletion guards", () => {
    const empty = {
        status: "draft",
        teams: 0,
        registrations: 0,
        submissions: 0,
        resultsPublished: false,
        awards: 0,
    } as const;

    it.each([
        "draft",
        "published",
        "registration_open",
        "registration_closed",
        "completed",
        "archived",
    ] as const)("allows an empty %s edition", (status) => {
        expect(() =>
            AdministrationRules.assertEditionIsDeletable({ ...empty, status }),
        ).not.toThrow();
    });

    it.each(["active", "judging", "voting", "paused"] as const)(
        "refuses a %s edition",
        (status) => {
            expect(() =>
                AdministrationRules.assertEditionIsDeletable({ ...empty, status }),
            ).toThrow(ConflictError);
        },
    );

    it("lists every blocker in one conflict", () => {
        expect(() =>
            AdministrationRules.assertEditionIsDeletable({
                status: "active",
                teams: 2,
                registrations: 1,
                submissions: 3,
                resultsPublished: true,
                awards: 1,
            }),
        ).toThrow(
            "The edition cannot be deleted: the edition is active; 2 teams; 1 registration; 3 submissions; published results; 1 award.",
        );
    });
});
