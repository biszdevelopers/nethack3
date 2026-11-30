import type { CompetitionEditionStatus } from "@nethack/contracts";
import { ConflictError, ForbiddenError } from "../../../core/errors.js";
import { isEditionResultsFrozen } from "../../competitions/contracts.js";

export interface UserDeletionBlockers {
    readonly captainedTeams: number;
    readonly ownedProjects: number;
    readonly authoredAnnouncements: number;
    readonly submissionVersions: number;
    readonly submissionFiles: number;
    readonly awards: number;
    readonly teamAwards: number;
    readonly editionResults: number;
    readonly judgeFlags: number;
    readonly flaggedAssignments: number;
    readonly submittedEvaluations: number;
    readonly soleOwnedOrganizations: number;
}

const BLOCKER_LABELS: readonly (readonly [keyof UserDeletionBlockers, string])[] = [
    ["captainedTeams", "captaining a team"],
    ["ownedProjects", "owning a project"],
    ["authoredAnnouncements", "authoring an announcement"],
    ["submissionVersions", "creating a submission version"],
    ["submissionFiles", "uploading a submission file"],
    ["awards", "creating an award"],
    ["teamAwards", "assigning a team award"],
    ["editionResults", "publishing edition results"],
    ["judgeFlags", "reporting a judge flag"],
    ["flaggedAssignments", "holding flagged judging assignments"],
    ["submittedEvaluations", "holding submitted evaluations"],
    ["soleOwnedOrganizations", "the last owner of an organization"],
];

export interface EditionDeletionState {
    readonly status: CompetitionEditionStatus;
    readonly teams: number;
    readonly registrations: number;
    readonly submissions: number;
    readonly resultsPublished: boolean;
    readonly awards: number;
}

/** Only an edition that never started and holds no history can be deleted. */
const DELETABLE_EDITION_STATUSES: ReadonlySet<CompetitionEditionStatus> = new Set([
    "draft",
    "published",
    "registration_open",
    "registration_closed",
    "completed",
    "archived",
]);

export class AdministrationRules {
    static assertCanRevoke(administratorCount: number): void {
        if (administratorCount <= 1) {
            throw new ConflictError("The platform must retain at least one global administrator.");
        }
    }

    static assertNotSelfRevocation(actorUserId: string, targetUserId: string): void {
        if (actorUserId === targetUserId) {
            throw new ForbiddenError("You cannot revoke your own global administrator access.");
        }
    }

    static assertNotSelfDeletion(actorUserId: string, targetUserId: string): void {
        if (actorUserId === targetUserId) {
            throw new ForbiddenError("You cannot delete your own account.");
        }
    }

    static assertCanDeleteAdministrator(
        isGlobalAdministrator: boolean,
        administratorCount: number,
    ): void {
        if (isGlobalAdministrator) {
            AdministrationRules.assertCanRevoke(administratorCount);
        }
    }

    static assertCanDeleteAccount(blockers: UserDeletionBlockers): void {
        const blocking = BLOCKER_LABELS.filter(([key]) => blockers[key] > 0).map(
            ([, label]) => label,
        );
        if (blocking.length > 0) {
            throw new ConflictError(
                `This account cannot be deleted while it is ${blocking.join(", ")}.`,
            );
        }
    }

    static assertNoSubmittedEvaluations(submittedEvaluationCount: number): void {
        if (submittedEvaluationCount > 0) {
            throw new ConflictError("A submission with a submitted evaluation cannot be reopened.");
        }
    }

    static assertResultsNotPublished(resultsPublished: boolean): void {
        if (resultsPublished) {
            throw new ConflictError(
                "Results are published; unpublish the results before reopening a submission.",
            );
        }
    }

    /** Results publication freezes the edition and its teams. */
    static assertTeamDeletionAllowed(status: CompetitionEditionStatus): void {
        if (isEditionResultsFrozen(status)) {
            throw new ConflictError(
                "Teams cannot be force-deleted after results are published or the edition is archived.",
            );
        }
    }

    static editionDeletionBlockers(state: EditionDeletionState): readonly string[] {
        const blockers: string[] = [];
        if (!DELETABLE_EDITION_STATUSES.has(state.status)) {
            blockers.push(`the edition is ${state.status}`);
        }
        if (state.teams > 0) {
            blockers.push(`${String(state.teams)} team${state.teams === 1 ? "" : "s"}`);
        }
        if (state.registrations > 0) {
            blockers.push(
                `${String(state.registrations)} registration${state.registrations === 1 ? "" : "s"}`,
            );
        }
        if (state.submissions > 0) {
            blockers.push(
                `${String(state.submissions)} submission${state.submissions === 1 ? "" : "s"}`,
            );
        }
        if (state.resultsPublished) {
            blockers.push("published results");
        }
        if (state.awards > 0) {
            blockers.push(`${String(state.awards)} award${state.awards === 1 ? "" : "s"}`);
        }
        return blockers;
    }

    static assertEditionIsDeletable(state: EditionDeletionState): void {
        const blockers = AdministrationRules.editionDeletionBlockers(state);
        if (blockers.length > 0) {
            throw new ConflictError(`The edition cannot be deleted: ${blockers.join("; ")}.`);
        }
    }
}
