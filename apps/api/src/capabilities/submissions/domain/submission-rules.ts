import {
    missingProjectEvidence,
    PROJECT_EVIDENCE_LABELS,
    type OrganizationRole,
    type ProjectEvidence,
    type SubmissionStatus,
} from "@nethack/contracts";
import { ConflictError, ValidationError } from "../../../core/errors.js";
import { submissionWindowState, type SubmissionWindowEdition } from "../../teams/contracts.js";

export type EditionSubmissionWindow = SubmissionWindowEdition;

const MIN_SUBMITTED_DESCRIPTION = 30;

/**
 * A new version is allowed before the first submission and after an organizer
 * reopen. Once submitted, only review, withdrawal, or a reopen can move it.
 */
const REVISABLE_STATUSES: ReadonlySet<SubmissionStatus> = new Set(["draft", "changes_requested"]);

const WITHDRAWABLE_STATUSES: ReadonlySet<SubmissionStatus> = new Set([
    "draft",
    "submitted",
    "changes_requested",
]);

/** Explicit review state machine. Statuses outside the map are terminal. */
const REVIEW_TRANSITIONS: Readonly<Record<SubmissionStatus, readonly SubmissionStatus[]>> = {
    draft: [],
    submitted: ["under_review", "changes_requested", "accepted", "rejected", "disqualified"],
    under_review: ["changes_requested", "accepted", "rejected", "disqualified"],
    changes_requested: ["under_review", "accepted", "rejected"],
    accepted: ["accepted"],
    rejected: ["rejected"],
    withdrawn: [],
    disqualified: [],
};

export class SubmissionRules {
    static isOrganizer(role: OrganizationRole): boolean {
        return role === "owner" || role === "organizer";
    }

    /**
     * Display title: current version title, then project title, then a neutral
     * placeholder. Never fabricate content beyond the placeholder.
     */
    static displayTitle(versionTitle: string | null, projectTitle: string | null): string {
        if (versionTitle !== null && versionTitle.trim().length > 0) {
            return versionTitle;
        }
        if (projectTitle !== null && projectTitle.trim().length > 0) {
            return projectTitle;
        }
        return "Untitled project";
    }

    /**
     * Submission integrity: a project must carry the repository, demo, video,
     * and AI-use evidence before any version exists or is marked ready.
     */
    static assertProjectEvidence(project: ProjectEvidence): void {
        const missing = missingProjectEvidence(project);
        if (missing.length > 0) {
            throw new ConflictError(
                `The project is missing required submission evidence: ${missing
                    .map((field) => PROJECT_EVIDENCE_LABELS[field])
                    .join(", ")}.`,
            );
        }
    }

    static assertSubmissionWindow(edition: EditionSubmissionWindow, now: Date): void {
        switch (submissionWindowState(edition, now)) {
            case "open":
                return;
            case "before":
                throw new ConflictError("The submission window has not opened yet.");
            case "after":
                throw new ConflictError("The submission deadline has passed.");
            case "closed":
                throw new ConflictError(
                    edition.status === "completed" || edition.status === "archived"
                        ? "This competition has ended and no longer accepts submissions."
                        : "This competition is not accepting submissions.",
                );
        }
    }

    /** A submitted version needs a real description; drafts may stay empty. */
    static assertSubmissionDescription(descriptionMarkdown: string, submit: boolean): void {
        if (!submit || descriptionMarkdown.trim().length >= MIN_SUBMITTED_DESCRIPTION) {
            return;
        }
        throw new ValidationError(
            `A submitted version needs a description of at least ${String(
                MIN_SUBMITTED_DESCRIPTION,
            )} characters.`,
            {
                descriptionMarkdown: [
                    `Describe the project in at least ${String(
                        MIN_SUBMITTED_DESCRIPTION,
                    )} characters before submitting.`,
                ],
            },
        );
    }

    static canTransition(from: SubmissionStatus, to: SubmissionStatus): boolean {
        return (REVIEW_TRANSITIONS[from] ?? []).includes(to);
    }

    static assertReviewTransition(from: SubmissionStatus, to: SubmissionStatus): void {
        if (!SubmissionRules.canTransition(from, to)) {
            throw new ConflictError(`A ${from} submission cannot move to ${to}.`);
        }
    }

    static assertRevisable(status: SubmissionStatus): void {
        if (!REVISABLE_STATUSES.has(status)) {
            throw new ConflictError(`A ${status} submission cannot receive a new version.`);
        }
    }

    static assertWithdrawable(status: SubmissionStatus): void {
        if (!WITHDRAWABLE_STATUSES.has(status)) {
            throw new ConflictError(`A ${status} submission cannot be withdrawn.`);
        }
    }

    /** Administrative reopen returns a submitted submission to an editable state. */
    static assertReopenable(status: SubmissionStatus): void {
        if (status !== "submitted") {
            throw new ConflictError("Only a submitted submission can be reopened.");
        }
    }
}
