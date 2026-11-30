import { describe, expect, it } from "vitest";
import type { JudgingResult } from "@nethack/contracts";
import type { AuthContext } from "../../../authentication/types.js";
import type { Clock } from "../../../core/clock.js";
import type { OutboxPublisher } from "../../../core/outbox.js";
import type { AuditLogger } from "../../../infrastructure/audit/audit-logger.js";
import type {
    DatabaseConnection,
    DatabaseSession,
} from "../../../infrastructure/database/client.js";
import type { CompetitionsContract, EditionSummary } from "../../competitions/contracts.js";
import type { JudgingContract } from "../../judging/contracts.js";
import type { OrganizationsContract } from "../../organizations/contracts.js";
import type { SubmissionsContract } from "../../submissions/contracts.js";
import type { TeamsContract, TeamSummary } from "../../teams/contracts.js";
import type { VotingContract } from "../../voting/contracts.js";
import { RecognitionService } from "../application/recognition-service.js";
import { assemblePublicResults } from "../domain/results-assembly.js";
import type {
    EditionResultsRow,
    RecognitionRepository,
} from "../infrastructure/recognition-repository.js";

const ORGANIZATION_ID = "b1000000-0000-4000-8000-000000000001";
const EDITION_ID = "b1000000-0000-4000-8000-000000000002";
const PAST_EDITION_ID = "b1000000-0000-4000-8000-000000000003";
const TEAM_ID = "b1000000-0000-4000-8000-000000000004";
const PAST_TEAM_ID = "b1000000-0000-4000-8000-000000000005";
const DIVISION_ID = "b1000000-0000-4000-8000-000000000006";
const USER_ID = "b1000000-0000-4000-8000-000000000007";
const SUBMISSION_ID = "b1000000-0000-4000-8000-000000000008";
const PROJECT_ID = "b1000000-0000-4000-8000-000000000009";
const NOW = new Date("2026-07-01T12:00:00.000Z");

function edition(id: string, name: string): EditionSummary {
    return {
        id,
        organizationId: ORGANIZATION_ID,
        seriesId: "b1000000-0000-4000-8000-00000000000a",
        seriesName: "Parity series",
        name,
        slug: name.toLowerCase(),
        description: "",
        status: "completed",
        timezone: "UTC",
        registrationOpensAt: null,
        registrationClosesAt: null,
        startsAt: null,
        endsAt: null,
        teamMinSize: 1,
        teamMaxSize: 4,
        maxParticipants: null,
        rulesMarkdown: "",
        publishedAt: NOW.toISOString(),
        themeName: null,
        themeDescription: null,
        showScores: true,
        showRanking: true,
    };
}

function team(id: string, name: string, editionId: string): TeamSummary {
    return {
        id,
        organizationId: ORGANIZATION_ID,
        editionId,
        divisionId: DIVISION_ID,
        name,
        description: "",
        status: "ready",
        statusReason: "",
        lockedAt: null,
        captainUserId: USER_ID,
        memberCount: 1,
        maxMembers: 4,
    };
}

function judgingEntry(submittedCount: number): JudgingResult {
    return {
        submissionId: SUBMISSION_ID,
        projectId: PROJECT_ID,
        projectTitle: "Parity project",
        teamId: TEAM_ID,
        teamName: "Parity Team",
        assignmentCount: 3,
        submittedCount,
        averageScore: 88,
        displayScore: 92,
        rank: 2,
        evaluations: [],
    };
}

function snapshot(
    editionId: string,
    teamId: string,
    submittedCount: number,
    curveLabel: string,
): EditionResultsRow["snapshot"] {
    return assemblePublicResults({
        edition: {
            id: editionId,
            name: "Parity edition",
            slug: "parity-edition",
            description: "",
            status: "completed",
            seriesName: "Parity series",
            organizationName: "Parity",
            organizationSlug: "parity",
            startsAt: null,
            endsAt: null,
        },
        showScores: true,
        showRanking: true,
        scoreCurveLabel: curveLabel,
        judging: [{ ...judgingEntry(submittedCount), teamId }],
        voting: [],
        teams: [{ id: teamId, name: "Parity Team", divisionId: DIVISION_ID, status: "ready" }],
        submissions: [
            {
                id: SUBMISSION_ID,
                projectId: PROJECT_ID,
                projectSlug: "parity-project",
                teamId,
                title: "Parity project",
            },
        ],
        divisions: [{ id: DIVISION_ID, name: "Design" }],
        awards: [],
        teamAwards: [],
        publishedAt: NOW.toISOString(),
    });
}

function resultsRow(
    editionId: string,
    teamId: string,
    submittedCount: number,
    curveLabel: string,
): EditionResultsRow {
    return {
        editionId,
        organizationId: ORGANIZATION_ID,
        publishedAt: NOW,
        publishedByUserId: USER_ID,
        previousEditionStatus: "judging",
        snapshot: snapshot(editionId, teamId, submittedCount, curveLabel),
    };
}

function auth(): AuthContext {
    return {
        user: { id: USER_ID, displayName: "Parity Participant", email: "p@example.com" },
        memberships: [
            {
                organizationId: ORGANIZATION_ID,
                organizationName: "Parity",
                organizationSlug: "parity",
                role: "participant",
                status: "active",
            },
        ],
    } as unknown as AuthContext;
}

function harness(options: {
    readonly submittedCount: number;
    readonly curveLabel?: string;
    readonly feedback?: readonly {
        comment: string;
        weightedScore: number | null;
        submittedAt: string;
    }[];
}) {
    const rows = new Map<string, EditionResultsRow>([
        [
            EDITION_ID,
            resultsRow(
                EDITION_ID,
                TEAM_ID,
                options.submittedCount,
                options.curveLabel ?? "Default",
            ),
        ],
        [PAST_EDITION_ID, resultsRow(PAST_EDITION_ID, PAST_TEAM_ID, 3, "Custom curve")],
    ]);
    const database = {
        transaction: async <T>(
            _options: unknown,
            work: (session: DatabaseSession) => Promise<T>,
        ): Promise<T> =>
            work({
                db: {} as never,
                organizationId: ORGANIZATION_ID,
                userId: USER_ID,
            }),
    } as unknown as DatabaseConnection;
    const repository = {
        async findResults(_db: unknown, _organizationId: string, editionId: string) {
            return rows.get(editionId) ?? null;
        },
    } as unknown as RecognitionRepository;
    const competitions = {
        async getEdition(_organizationId: string, editionId: string) {
            return editionId === EDITION_ID
                ? edition(EDITION_ID, "Parity edition")
                : edition(PAST_EDITION_ID, "Past edition");
        },
        async getDivision() {
            return {
                id: DIVISION_ID,
                organizationId: ORGANIZATION_ID,
                editionId: EDITION_ID,
                name: "Design",
                slug: "design",
                description: "",
                minTeamSize: null,
                maxTeamSize: null,
            };
        },
    } as unknown as CompetitionsContract;
    const teams = {
        async getTeamForUser(_organizationId: string, editionId: string, _userId: string) {
            return editionId === EDITION_ID ? team(TEAM_ID, "Parity Team", EDITION_ID) : null;
        },
        async listUserTeamHistory() {
            return [
                {
                    teamId: TEAM_ID,
                    teamName: "Parity Team",
                    editionId: EDITION_ID,
                    editionName: "Parity edition",
                    editionSlug: "parity-edition",
                    joinedAt: NOW,
                    leftAt: null,
                },
                {
                    teamId: PAST_TEAM_ID,
                    teamName: "Past Team",
                    editionId: PAST_EDITION_ID,
                    editionName: "Past edition",
                    editionSlug: "past-edition",
                    joinedAt: NOW,
                    leftAt: NOW,
                },
            ];
        },
    } as unknown as TeamsContract;
    const judging = {
        async listTeamFeedback() {
            return options.feedback ?? [];
        },
    } as unknown as JudgingContract;
    const service = new RecognitionService(
        database,
        repository,
        competitions,
        teams,
        {} as unknown as SubmissionsContract,
        judging,
        {} as unknown as VotingContract,
        {} as unknown as OrganizationsContract,
        {} as unknown as OutboxPublisher,
        {} as unknown as AuditLogger,
        { now: () => NOW } as Clock,
    );
    return { service };
}

describe("RecognitionService.myResults parity fields", () => {
    it("returns division, original and display scores, a curve label, and a withheld flag", async () => {
        const { service } = harness({ submittedCount: 1, curveLabel: "Custom curve" });

        const results = await service.myResults(auth(), ORGANIZATION_ID, EDITION_ID);

        expect(results.current).toMatchObject({
            teamName: "Parity Team",
            divisionName: "Design",
            score: null,
            averageScore: null,
            displayScore: null,
            scoreCurveLabel: "Custom curve",
            rank: null,
            feedback: [],
            feedbackWithheld: true,
            feedbackThreshold: 3,
        });
    });

    it("returns the original average and display score once the review threshold is met", async () => {
        const { service } = harness({
            submittedCount: 3,
            curveLabel: "Linear",
            feedback: [
                { comment: "Clear and useful.", weightedScore: 88, submittedAt: NOW.toISOString() },
            ],
        });

        const results = await service.myResults(auth(), ORGANIZATION_ID, EDITION_ID);

        expect(results.current).toMatchObject({
            divisionName: "Design",
            score: 92,
            averageScore: 88,
            displayScore: 92,
            scoreCurveLabel: "Linear",
            rank: 2,
            feedback: [{ comment: "Clear and useful.", submittedAt: NOW.toISOString() }],
            feedbackWithheld: false,
        });
    });

    it("includes the same fields for past editions", async () => {
        const { service } = harness({ submittedCount: 3 });

        const results = await service.myResults(auth(), ORGANIZATION_ID, EDITION_ID);

        expect(results.past).toHaveLength(1);
        expect(results.past[0]).toMatchObject({
            editionId: PAST_EDITION_ID,
            divisionName: "Design",
            averageScore: 88,
            displayScore: 92,
            scoreCurveLabel: "Custom curve",
            feedbackWithheld: false,
        });
    });
});
