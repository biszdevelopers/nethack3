import { describe, expect, it } from "vitest";
import { aggregateJudgingResults, type JudgingResultRow } from "../domain/judging-results.js";

function row(
    overrides: Partial<JudgingResultRow> &
        Pick<
            JudgingResultRow,
            | "assignmentId"
            | "submissionId"
            | "projectId"
            | "projectTitle"
            | "judgeUserId"
            | "judgeDisplayName"
        >,
): JudgingResultRow {
    return {
        teamId: null,
        teamName: null,
        teamStatus: null,
        divisionId: null,
        submissionSubmittedAt: null,
        evaluationStatus: null,
        weightedScore: null,
        submittedAt: null,
        ...overrides,
    };
}

describe("judging results", () => {
    it("averages submitted evaluations, excludes drafts, and orders ties deterministically", () => {
        const results = aggregateJudgingResults([
            row({
                assignmentId: "a1",
                submissionId: "s1",
                projectId: "p1",
                projectTitle: "Alpha",
                judgeUserId: "j1",
                judgeDisplayName: "Judge One",
                evaluationStatus: "submitted",
                weightedScore: 90,
                submittedAt: "2026-11-27T10:00:00.000Z",
            }),
            row({
                assignmentId: "a2",
                submissionId: "s1",
                projectId: "p1",
                projectTitle: "Alpha",
                judgeUserId: "j2",
                judgeDisplayName: "Judge Two",
                evaluationStatus: "submitted",
                weightedScore: 80,
                submittedAt: "2026-11-27T11:00:00.000Z",
            }),
            row({
                assignmentId: "a3",
                submissionId: "s2",
                projectId: "p2",
                projectTitle: "Beta",
                judgeUserId: "j1",
                judgeDisplayName: "Judge One",
                evaluationStatus: "submitted",
                weightedScore: 85,
                submittedAt: "2026-11-27T12:00:00.000Z",
            }),
            row({
                assignmentId: "a4",
                submissionId: "s2",
                projectId: "p2",
                projectTitle: "Beta",
                judgeUserId: "j2",
                judgeDisplayName: "Judge Two",
                evaluationStatus: "draft",
                weightedScore: 10,
            }),
            row({
                assignmentId: "a5",
                submissionId: "s3",
                projectId: "p3",
                projectTitle: "Gamma",
                judgeUserId: "j1",
                judgeDisplayName: "Judge One",
            }),
        ]);

        expect(
            results.map((result) => [result.projectTitle, result.averageScore, result.rank]),
        ).toEqual([
            ["Alpha", 85, 1],
            ["Beta", 85, 1],
            ["Gamma", null, null],
        ]);
        expect(results[1]?.submittedCount).toBe(1);
        expect(results[1]?.assignmentCount).toBe(2);
        expect(results[2]?.submittedCount).toBe(0);
    });

    it("shares ranks for identical exact scores submitted at the same time", () => {
        const results = aggregateJudgingResults([
            row({
                assignmentId: "a1",
                submissionId: "s1",
                projectId: "p1",
                projectTitle: "First tied",
                teamId: "t1",
                teamStatus: "ready",
                submissionSubmittedAt: "2026-11-27T10:00:00.000Z",
                judgeUserId: "j1",
                judgeDisplayName: "Judge One",
                evaluationStatus: "submitted",
                weightedScore: 90,
            }),
            row({
                assignmentId: "a2",
                submissionId: "s2",
                projectId: "p2",
                projectTitle: "Second tied",
                teamId: "t2",
                teamStatus: "ready",
                submissionSubmittedAt: "2026-11-27T10:00:00.000Z",
                judgeUserId: "j1",
                judgeDisplayName: "Judge One",
                evaluationStatus: "submitted",
                weightedScore: 90,
            }),
            row({
                assignmentId: "a3",
                submissionId: "s3",
                projectId: "p3",
                projectTitle: "Next place",
                teamId: "t3",
                teamStatus: "ready",
                submissionSubmittedAt: "2026-11-27T11:00:00.000Z",
                judgeUserId: "j1",
                judgeDisplayName: "Judge One",
                evaluationStatus: "submitted",
                weightedScore: 80,
            }),
        ]);

        expect(results.map((result) => [result.projectTitle, result.rank])).toEqual([
            ["First tied", 1],
            ["Second tied", 1],
            ["Next place", 3],
        ]);
    });

    it("keeps inactive teams in the list with no score, display score, or rank", () => {
        const results = aggregateJudgingResults([
            row({
                assignmentId: "a1",
                submissionId: "s1",
                projectId: "p1",
                projectTitle: "Active",
                teamId: "t1",
                teamName: "Active team",
                teamStatus: "ready",
                judgeUserId: "j1",
                judgeDisplayName: "Judge One",
                evaluationStatus: "submitted",
                weightedScore: 70,
                submittedAt: "2026-11-27T10:00:00.000Z",
            }),
            row({
                assignmentId: "a2",
                submissionId: "s2",
                projectId: "p2",
                projectTitle: "Withdrawn",
                teamId: "t2",
                teamName: "Withdrawn team",
                teamStatus: "withdrawn",
                judgeUserId: "j1",
                judgeDisplayName: "Judge One",
                evaluationStatus: "submitted",
                weightedScore: 99,
                submittedAt: "2026-11-27T11:00:00.000Z",
            }),
        ]);

        expect(results.map((result) => [result.projectTitle, result.rank])).toEqual([
            ["Active", 1],
            ["Withdrawn", null],
        ]);
        const withdrawn = results.find((result) => result.projectTitle === "Withdrawn");
        expect(withdrawn).toMatchObject({
            averageScore: null,
            displayScore: null,
            rank: null,
            submittedCount: 1,
        });
    });

    it("still ranks forming and teamless submissions", () => {
        const results = aggregateJudgingResults([
            row({
                assignmentId: "a1",
                submissionId: "s1",
                projectId: "p1",
                projectTitle: "Forming",
                teamId: "t1",
                teamName: "Forming team",
                teamStatus: "forming",
                judgeUserId: "j1",
                judgeDisplayName: "Judge One",
                evaluationStatus: "submitted",
                weightedScore: 80,
                submittedAt: "2026-11-27T10:00:00.000Z",
            }),
            row({
                assignmentId: "a2",
                submissionId: "s2",
                projectId: "p2",
                projectTitle: "Solo",
                judgeUserId: "j1",
                judgeDisplayName: "Judge One",
                evaluationStatus: "submitted",
                weightedScore: 90,
                submittedAt: "2026-11-27T11:00:00.000Z",
            }),
        ]);

        expect(results.map((result) => [result.projectTitle, result.rank])).toEqual([
            ["Solo", 1],
            ["Forming", 2],
        ]);
    });

    it("ranks each division independently and groups the list by division", () => {
        const results = aggregateJudgingResults([
            row({
                assignmentId: "a1",
                submissionId: "s1",
                projectId: "p1",
                projectTitle: "Division leader",
                teamId: "t1",
                teamStatus: "ready",
                divisionId: "d1",
                judgeUserId: "j1",
                judgeDisplayName: "Judge One",
                evaluationStatus: "submitted",
                weightedScore: 70,
                submittedAt: "2026-11-27T10:00:00.000Z",
            }),
            row({
                assignmentId: "a2",
                submissionId: "s2",
                projectId: "p2",
                projectTitle: "Overall leader",
                teamId: "t2",
                teamStatus: "ready",
                divisionId: "d2",
                judgeUserId: "j1",
                judgeDisplayName: "Judge One",
                evaluationStatus: "submitted",
                weightedScore: 90,
                submittedAt: "2026-11-27T11:00:00.000Z",
            }),
            row({
                assignmentId: "a3",
                submissionId: "s3",
                projectId: "p3",
                projectTitle: "Division runner-up",
                teamId: "t3",
                teamStatus: "ready",
                divisionId: "d1",
                judgeUserId: "j1",
                judgeDisplayName: "Judge One",
                evaluationStatus: "submitted",
                weightedScore: 60,
                submittedAt: "2026-11-27T12:00:00.000Z",
            }),
            row({
                assignmentId: "a4",
                submissionId: "s4",
                projectId: "p4",
                projectTitle: "Teamless",
                judgeUserId: "j1",
                judgeDisplayName: "Judge One",
                evaluationStatus: "submitted",
                weightedScore: 65,
                submittedAt: "2026-11-27T13:00:00.000Z",
            }),
        ]);

        expect(results.map((result) => [result.projectTitle, result.rank])).toEqual([
            ["Division leader", 1],
            ["Division runner-up", 2],
            ["Overall leader", 1],
            ["Teamless", 1],
        ]);
    });

    it("orders by the exact average before rounding the displayed score", () => {
        const results = aggregateJudgingResults([
            row({
                assignmentId: "a1",
                submissionId: "s1",
                projectId: "p1",
                projectTitle: "Rounded up",
                judgeUserId: "j1",
                judgeDisplayName: "Judge One",
                evaluationStatus: "submitted",
                weightedScore: 80.66,
                submittedAt: "2026-11-27T09:00:00.000Z",
            }),
            row({
                assignmentId: "a2",
                submissionId: "s1",
                projectId: "p1",
                projectTitle: "Rounded up",
                judgeUserId: "j2",
                judgeDisplayName: "Judge Two",
                evaluationStatus: "submitted",
                weightedScore: 80.67,
                submittedAt: "2026-11-27T09:00:00.000Z",
            }),
            row({
                assignmentId: "a3",
                submissionId: "s1",
                projectId: "p1",
                projectTitle: "Rounded up",
                judgeUserId: "j3",
                judgeDisplayName: "Judge Three",
                evaluationStatus: "submitted",
                weightedScore: 80.67,
                submittedAt: "2026-11-27T09:00:00.000Z",
            }),
            row({
                assignmentId: "a4",
                submissionId: "s2",
                projectId: "p2",
                projectTitle: "Exact leader",
                judgeUserId: "j1",
                judgeDisplayName: "Judge One",
                evaluationStatus: "submitted",
                weightedScore: 80.67,
                submittedAt: "2026-11-27T10:00:00.000Z",
            }),
        ]);

        expect(results.map((result) => [result.projectTitle, result.rank])).toEqual([
            ["Exact leader", 1],
            ["Rounded up", 2],
        ]);
        expect(results.every((result) => result.averageScore === 80.67)).toBe(true);
    });

    it("breaks exact ties by submission time, then team, then submission id", () => {
        const results = aggregateJudgingResults([
            row({
                assignmentId: "a1",
                submissionId: "s1",
                projectId: "p1",
                projectTitle: "Later",
                teamId: "t2",
                teamStatus: "ready",
                submissionSubmittedAt: "2026-11-27T12:00:00.000Z",
                judgeUserId: "j1",
                judgeDisplayName: "Judge One",
                evaluationStatus: "submitted",
                weightedScore: 80,
            }),
            row({
                assignmentId: "a2",
                submissionId: "s2",
                projectId: "p2",
                projectTitle: "Earlier",
                teamId: "t3",
                teamStatus: "ready",
                submissionSubmittedAt: "2026-11-27T10:00:00.000Z",
                judgeUserId: "j1",
                judgeDisplayName: "Judge One",
                evaluationStatus: "submitted",
                weightedScore: 80,
            }),
            row({
                assignmentId: "a3",
                submissionId: "s3",
                projectId: "p3",
                projectTitle: "No submission time",
                teamId: "t1",
                teamStatus: "ready",
                submissionSubmittedAt: null,
                judgeUserId: "j1",
                judgeDisplayName: "Judge One",
                evaluationStatus: "submitted",
                weightedScore: 80,
            }),
        ]);

        expect(results.map((result) => [result.projectTitle, result.rank])).toEqual([
            ["Earlier", 1],
            ["Later", 2],
            ["No submission time", 3],
        ]);
    });
});
