import type { JudgingResult, ScoreCurvePoint, TeamStatus } from "@nethack/contracts";
import { applyScoreCurve } from "./score-curve.js";

export interface JudgingResultRow {
    readonly assignmentId: string;
    readonly submissionId: string;
    readonly projectId: string;
    readonly projectTitle: string;
    readonly teamId: string | null;
    readonly teamName: string | null;
    readonly teamStatus: TeamStatus | null;
    readonly divisionId: string | null;
    readonly submissionSubmittedAt: string | null;
    readonly judgeUserId: string;
    readonly judgeDisplayName: string;
    readonly evaluationStatus: "draft" | "submitted" | null;
    readonly weightedScore: number | null;
    readonly submittedAt: string | null;
}

interface RankedResult extends JudgingResult {
    readonly divisionId: string | null;
    readonly submissionSubmittedAt: string | null;
    readonly exactAverage: number | null;
}

/** A team competes for results only while it is forming or ready. */
export function isActiveTeamStatus(status: TeamStatus): boolean {
    return status === "forming" || status === "ready";
}

/**
 * A teamless submission has no team status and stays eligible. A submission
 * whose team is missing or inactive keeps its row but never earns a score or
 * rank.
 */
function isScorableRow(row: JudgingResultRow): boolean {
    return row.teamId === null || (row.teamStatus !== null && isActiveTeamStatus(row.teamStatus));
}

/**
 * Ranks submissions by the mean weighted score of submitted evaluations.
 * Draft evaluations are shown for progress but never influence the average.
 * Each division ranks on its own; the unrounded average decides order, with
 * submission time and stable identifiers breaking ties. Withdrawn,
 * disqualified, no-show, and disbanded teams keep their row with a null score,
 * display score, and rank so they never occupy a podium position.
 */
export function aggregateJudgingResults(
    rows: readonly JudgingResultRow[],
    scoreCurve?: readonly ScoreCurvePoint[],
): readonly JudgingResult[] {
    const grouped = new Map<string, JudgingResultRow[]>();
    for (const row of rows) {
        const group = grouped.get(row.submissionId) ?? [];
        group.push(row);
        grouped.set(row.submissionId, group);
    }

    const results: RankedResult[] = [];
    for (const group of grouped.values()) {
        const first = group[0];
        if (first === undefined) {
            continue;
        }
        const submitted = group.filter(
            (row) => row.evaluationStatus === "submitted" && row.weightedScore !== null,
        );
        const exactAverage =
            submitted.length === 0 || !isScorableRow(first)
                ? null
                : submitted.reduce((total, row) => total + (row.weightedScore ?? 0), 0) /
                  submitted.length;
        const averageScore = exactAverage === null ? null : Math.round(exactAverage * 100) / 100;
        results.push({
            submissionId: first.submissionId,
            projectId: first.projectId,
            projectTitle: first.projectTitle,
            teamId: first.teamId,
            teamName: first.teamName,
            assignmentCount: group.length,
            submittedCount: submitted.length,
            averageScore,
            displayScore: averageScore === null ? null : applyScoreCurve(averageScore, scoreCurve),
            rank: null,
            evaluations: group.map((row) => ({
                assignmentId: row.assignmentId,
                judgeUserId: row.judgeUserId,
                judgeDisplayName: row.judgeDisplayName,
                status: row.evaluationStatus,
                weightedScore: row.weightedScore,
                submittedAt: row.submittedAt,
            })),
            divisionId: first.divisionId,
            submissionSubmittedAt: first.submissionSubmittedAt,
            exactAverage,
        });
    }

    const byDivision = new Map<string | null, RankedResult[]>();
    for (const result of results) {
        const group = byDivision.get(result.divisionId) ?? [];
        group.push(result);
        byDivision.set(result.divisionId, group);
    }

    const ordered: JudgingResult[] = [];
    for (const divisionKey of [...byDivision.keys()].toSorted(compareDivisionKeys)) {
        const group = byDivision.get(divisionKey) ?? [];
        group.sort(compareResults);
        let position = 0;
        let previousRank = 0;
        let previous: { readonly exact: number; readonly submittedAt: string | null } | null = null;
        for (const {
            divisionId: _divisionId,
            submissionSubmittedAt,
            exactAverage,
            ...result
        } of group) {
            position += 1;
            if (exactAverage === null) {
                ordered.push(result);
                continue;
            }
            // Identical exact scores submitted at the same time share a rank,
            // matching the reference's competition ranking.
            const sharesRank =
                previous !== null &&
                previous.exact === exactAverage &&
                previous.submittedAt === submissionSubmittedAt;
            if (!sharesRank) {
                previousRank = position;
            }
            previous = { exact: exactAverage, submittedAt: submissionSubmittedAt };
            ordered.push({ ...result, rank: previousRank });
        }
    }
    return ordered;
}

function compareDivisionKeys(left: string | null, right: string | null): number {
    if (left === right) {
        return 0;
    }
    if (left === null) {
        return 1;
    }
    if (right === null) {
        return -1;
    }
    return left.localeCompare(right);
}

function compareResults(left: RankedResult, right: RankedResult): number {
    if (left.exactAverage === null || right.exactAverage === null) {
        if (left.exactAverage === null && right.exactAverage === null) {
            return (
                left.projectTitle.localeCompare(right.projectTitle) ||
                left.submissionId.localeCompare(right.submissionId)
            );
        }
        return left.exactAverage === null ? 1 : -1;
    }
    const byAverage = right.exactAverage - left.exactAverage;
    if (byAverage !== 0) {
        return byAverage;
    }
    const bySubmittedAt = compareNullableAscending(
        left.submissionSubmittedAt,
        right.submissionSubmittedAt,
    );
    if (bySubmittedAt !== 0) {
        return bySubmittedAt;
    }
    const byTeam = compareNullableAscending(left.teamId, right.teamId);
    if (byTeam !== 0) {
        return byTeam;
    }
    return left.submissionId.localeCompare(right.submissionId);
}

function compareNullableAscending(left: string | null, right: string | null): number {
    if (left === right) {
        return 0;
    }
    if (left === null) {
        return 1;
    }
    if (right === null) {
        return -1;
    }
    return left.localeCompare(right);
}
