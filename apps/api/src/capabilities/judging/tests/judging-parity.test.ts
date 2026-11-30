import { describe, expect, it } from "vitest";
import type {
    CompetitionEditionStatus,
    JudgeAssignmentStatus,
    SubmissionStatus,
} from "@nethack/contracts";
import type { AuthContext } from "../../../authentication/types.js";
import type { Clock } from "../../../core/clock.js";
import { ConflictError, ValidationError } from "../../../core/errors.js";
import type { OutboxPublisher } from "../../../core/outbox.js";
import type { AuditEntry, AuditLogger } from "../../../infrastructure/audit/audit-logger.js";
import type {
    DatabaseConnection,
    DatabaseExecutor,
    DatabaseSession,
} from "../../../infrastructure/database/client.js";
import type { JobQueue } from "../../../infrastructure/jobs/job-queue.js";
import { JudgingService, type JudgingContracts } from "../application/judging-service.js";
import type {
    AssignmentUpdateValues,
    AssignmentView,
    EvaluationRow,
    EvaluationWithScores,
    JudgingRepository,
    JudgingSettingsRow,
    NewAssignmentValues,
    NewEvaluationValues,
    NewEvaluationVersionValues,
    RubricWithCriteria,
} from "../infrastructure/judging-repository.js";

const ORGANIZATION_ID = "a1000000-0000-4000-8000-000000000001";
const EDITION_ID = "a1000000-0000-4000-8000-000000000002";
const RUBRIC_ID = "a1000000-0000-4000-8000-000000000003";
const CRITERION_A = "a1000000-0000-4000-8000-000000000004";
const CRITERION_B = "a1000000-0000-4000-8000-000000000005";
const ASSIGNMENT_ID = "a1000000-0000-4000-8000-000000000006";
const SUBMISSION_ID = "a1000000-0000-4000-8000-000000000007";
const OTHER_SUBMISSION_ID = "a1000000-0000-4000-8000-000000000008";
const JUDGE_ID = "a1000000-0000-4000-8000-000000000009";
const OTHER_JUDGE_ID = "a1000000-0000-4000-8000-000000000010";
const TEAM_ID = "a1000000-0000-4000-8000-000000000011";
const ORGANIZER_ID = "a1000000-0000-4000-8000-00000000000a";
const PROJECT_ID = "a1000000-0000-4000-8000-00000000000b";
const EVALUATION_ID = "a1000000-0000-4000-8000-00000000000c";
const NOW = new Date("2026-06-01T12:00:00.000Z");

function assignmentRow(overrides: Partial<ReturnType<typeof baseAssignment>> = {}) {
    return { ...baseAssignment(), ...overrides };
}

function baseAssignment() {
    return {
        id: ASSIGNMENT_ID,
        organizationId: ORGANIZATION_ID,
        editionId: EDITION_ID,
        rubricId: RUBRIC_ID,
        submissionId: SUBMISSION_ID,
        judgeUserId: JUDGE_ID,
        status: "assigned" as JudgeAssignmentStatus,
        conflictNote: null as string | null,
        assignmentNote: "",
        dueAt: null as Date | null,
        assignedByUserId: ORGANIZER_ID as string | null,
        assignedAt: NOW,
        updatedAt: NOW,
    };
}

const rubric: RubricWithCriteria = {
    rubric: {
        id: RUBRIC_ID,
        organizationId: ORGANIZATION_ID,
        editionId: EDITION_ID,
        divisionId: null,
        familyId: "a1000000-0000-4000-8000-00000000000d",
        version: 1,
        active: true,
        name: "Parity rubric",
        description: "",
        commentGuidance: { introduction: "", guidelines: [], templates: [] },
        createdAt: NOW,
        updatedAt: NOW,
    },
    criteria: [
        {
            id: CRITERION_A,
            organizationId: ORGANIZATION_ID,
            rubricId: RUBRIC_ID,
            name: "Impact",
            description: "",
            minScore: 0,
            maxScore: 10,
            weight: "1.00",
            position: 0,
        },
        {
            id: CRITERION_B,
            organizationId: ORGANIZATION_ID,
            rubricId: RUBRIC_ID,
            name: "Craft",
            description: "",
            minScore: 0,
            maxScore: 10,
            weight: "1.00",
            position: 1,
        },
    ],
};

function submissionRow(id: string, teamId: string | null = null) {
    return {
        id,
        organizationId: ORGANIZATION_ID,
        editionId: EDITION_ID,
        projectId: PROJECT_ID,
        projectSlug: "parity-project",
        teamId,
        status: "submitted" as SubmissionStatus,
        currentVersion: 1,
        submittedAt: NOW.toISOString(),
        title: "Parity project",
        summary: "",
    };
}

function judgeAuth(): AuthContext {
    return {
        user: { id: JUDGE_ID, displayName: "Parity Judge", email: "judge@example.com" },
        memberships: [
            {
                organizationId: ORGANIZATION_ID,
                organizationName: "Parity",
                organizationSlug: "parity",
                role: "judge",
                status: "active",
            },
        ],
    } as unknown as AuthContext;
}

class FakeRepository {
    assignments: ReturnType<typeof baseAssignment>[];
    evaluation: EvaluationWithScores | null = null;
    readonly settings: JudgingSettingsRow | null;
    readonly configuredAssignments: number | ReadonlyMap<string, number>;
    readonly createdAssignments: NewAssignmentValues[] = [];
    readonly versions: NewEvaluationVersionValues[] = [];

    constructor(options: {
        readonly assignments?: ReturnType<typeof baseAssignment>[];
        readonly settings?: JudgingSettingsRow | null;
        readonly configuredAssignments?: number | ReadonlyMap<string, number>;
    }) {
        this.assignments = options.assignments ?? [assignmentRow()];
        this.settings = options.settings ?? null;
        this.configuredAssignments = options.configuredAssignments ?? 1;
    }

    async findAssignment(_db: DatabaseExecutor, organizationId: string, assignmentId: string) {
        return (
            this.assignments.find(
                (row) => row.organizationId === organizationId && row.id === assignmentId,
            ) ?? null
        );
    }

    async findAssignmentForUpdate(
        _session: DatabaseSession,
        organizationId: string,
        assignmentId: string,
    ) {
        return this.findAssignment({} as DatabaseExecutor, organizationId, assignmentId);
    }

    async findAssignmentView(
        _db: DatabaseExecutor,
        organizationId: string,
        assignmentId: string,
    ): Promise<AssignmentView | null> {
        const assignment = await this.findAssignment(
            {} as DatabaseExecutor,
            organizationId,
            assignmentId,
        );
        return assignment === null ? null : { assignment, judgeDisplayName: "Parity Judge" };
    }

    async findRubric(): Promise<RubricWithCriteria | null> {
        return rubric;
    }

    async findJudgingSettings(): Promise<JudgingSettingsRow | null> {
        return this.settings;
    }

    async findEvaluation(
        _db: DatabaseExecutor,
        organizationId: string,
        assignmentId: string,
    ): Promise<EvaluationRow | null> {
        return this.evaluation !== null &&
            this.evaluation.evaluation.organizationId === organizationId &&
            this.evaluation.evaluation.assignmentId === assignmentId
            ? this.evaluation.evaluation
            : null;
    }

    async findEvaluationWithScores(
        db: DatabaseExecutor,
        organizationId: string,
        assignmentId: string,
    ): Promise<EvaluationWithScores | null> {
        return this.findEvaluation(db, organizationId, assignmentId).then((evaluation) =>
            evaluation === null ? null : this.evaluation,
        );
    }

    async insertEvaluation(
        _session: DatabaseSession,
        values: NewEvaluationValues,
    ): Promise<EvaluationRow> {
        const evaluation: EvaluationRow = {
            id: EVALUATION_ID,
            organizationId: values.organizationId,
            assignmentId: values.assignmentId,
            judgeUserId: values.judgeUserId,
            status: values.status,
            overallComment: values.overallComment,
            weightedScore: values.weightedScore,
            submittedAt: null,
            createdAt: NOW,
            updatedAt: NOW,
        };
        this.evaluation = { evaluation, scores: [] };
        return evaluation;
    }

    async updateEvaluation(
        _session: DatabaseSession,
        _organizationId: string,
        _evaluationId: string,
        values: {
            readonly status?: "draft" | "submitted";
            readonly overallComment?: string;
            readonly weightedScore?: string | null;
            readonly submittedAt?: Date | null;
        },
    ): Promise<EvaluationRow | null> {
        if (this.evaluation === null) {
            return null;
        }
        const current = this.evaluation.evaluation;
        const evaluation: EvaluationRow = {
            ...current,
            ...(values.status === undefined ? {} : { status: values.status }),
            ...(values.overallComment === undefined
                ? {}
                : { overallComment: values.overallComment }),
            ...(values.weightedScore === undefined ? {} : { weightedScore: values.weightedScore }),
            ...(values.submittedAt === undefined ? {} : { submittedAt: values.submittedAt }),
            updatedAt: NOW,
        };
        this.evaluation = { evaluation, scores: this.evaluation.scores };
        return evaluation;
    }

    async deleteScores(): Promise<void> {
        if (this.evaluation !== null) {
            this.evaluation = { evaluation: this.evaluation.evaluation, scores: [] };
        }
    }

    async insertScores(
        _session: DatabaseSession,
        values: readonly {
            readonly criterionId: string;
            readonly score: number;
            readonly comment: string;
        }[],
    ): Promise<void> {
        if (this.evaluation === null) {
            return;
        }
        this.evaluation = {
            evaluation: this.evaluation.evaluation,
            scores: values.map((value, index) => ({
                id: `score-${String(index)}`,
                organizationId: ORGANIZATION_ID,
                evaluationId: EVALUATION_ID,
                criterionId: value.criterionId,
                score: value.score,
                comment: value.comment,
            })),
        };
    }

    async updateAssignment(
        _session: DatabaseSession,
        _organizationId: string,
        assignmentId: string,
        values: AssignmentUpdateValues,
    ) {
        const index = this.assignments.findIndex((row) => row.id === assignmentId);
        const current = this.assignments[index];
        if (current === undefined) {
            return null;
        }
        const updated = { ...current, ...values };
        this.assignments[index] = updated;
        return updated;
    }

    async latestEvaluationRevision(): Promise<number | null> {
        return this.versions.length === 0 ? null : this.versions.length;
    }

    async insertEvaluationVersion(
        _session: DatabaseSession,
        values: NewEvaluationVersionValues,
    ): Promise<void> {
        this.versions.push(values);
    }

    async findAssignmentBySubmissionAndJudge(
        _db: DatabaseExecutor,
        organizationId: string,
        submissionId: string,
        judgeUserId: string,
    ) {
        return (
            this.assignments.find(
                (row) =>
                    row.organizationId === organizationId &&
                    row.submissionId === submissionId &&
                    row.judgeUserId === judgeUserId,
            ) ?? null
        );
    }

    async listActiveSubmissionIdsForJudge(
        _db: DatabaseExecutor,
        _organizationId: string,
        _editionId: string,
        judgeUserId: string,
    ): Promise<readonly string[]> {
        return this.assignments
            .filter((row) => row.judgeUserId === judgeUserId && row.status !== "revoked")
            .map((row) => row.submissionId);
    }

    async insertAssignment(_session: DatabaseSession, values: NewAssignmentValues) {
        this.createdAssignments.push(values);
        const row = {
            id: `created-${String(this.createdAssignments.length)}`,
            organizationId: values.organizationId,
            editionId: values.editionId,
            rubricId: values.rubricId,
            submissionId: values.submissionId,
            judgeUserId: values.judgeUserId,
            status: values.status,
            conflictNote: null,
            assignmentNote: values.assignmentNote,
            dueAt: values.dueAt,
            assignedByUserId: values.assignedByUserId,
            assignedAt: NOW,
            updatedAt: NOW,
        };
        this.assignments.push(row);
        return row;
    }

    async countConfiguredAssignmentsForJudge(
        _db: DatabaseExecutor,
        _organizationId: string,
        _editionId: string,
        judgeUserId: string,
    ): Promise<number> {
        return typeof this.configuredAssignments === "number"
            ? this.configuredAssignments
            : (this.configuredAssignments.get(judgeUserId) ?? 0);
    }

    async listAssignmentsForJudge(
        _db: DatabaseExecutor,
        organizationId: string,
        judgeUserId: string,
        status: string | null,
    ): Promise<readonly AssignmentView[]> {
        return this.assignments
            .filter(
                (row) =>
                    row.organizationId === organizationId &&
                    row.judgeUserId === judgeUserId &&
                    (status === null || row.status === status),
            )
            .map((assignment) => ({ assignment, judgeDisplayName: "Parity Judge" }));
    }

    async listRubrics(): Promise<readonly RubricWithCriteria[]> {
        return [rubric];
    }

    async findScoreCurve(): Promise<null> {
        return null;
    }
}

function harness(options: {
    readonly assignments?: ReturnType<typeof baseAssignment>[];
    readonly settings?: JudgingSettingsRow | null;
    readonly configuredAssignments?: number | ReadonlyMap<string, number>;
    readonly submissions?: readonly ReturnType<typeof submissionRow>[];
    readonly teamHistory?: readonly { readonly teamId: string }[];
    readonly editionStatus?: CompetitionEditionStatus;
    readonly role?: "judge" | "organizer";
}) {
    const repository = new FakeRepository(options);
    const audits: AuditEntry[] = [];
    const session: DatabaseSession = {
        db: {} as DatabaseExecutor,
        organizationId: ORGANIZATION_ID,
        userId: JUDGE_ID,
    };
    const database = {
        transaction: async <T>(
            _options: unknown,
            work: (value: DatabaseSession) => Promise<T>,
        ): Promise<T> => work(session),
    } as unknown as DatabaseConnection;
    const submissions = options.submissions ?? [submissionRow(SUBMISSION_ID)];
    const editionStatus = options.editionStatus ?? "judging";
    const teamHistory = options.teamHistory ?? [];
    const contracts = {
        competitions: {
            async getEdition() {
                return {
                    id: EDITION_ID,
                    organizationId: ORGANIZATION_ID,
                    name: "Parity edition",
                    status: editionStatus,
                };
            },
            async listEditions() {
                return [
                    {
                        id: EDITION_ID,
                        organizationId: ORGANIZATION_ID,
                        name: "Parity edition",
                        status: editionStatus,
                    },
                ];
            },
            async getDivision() {
                return null;
            },
        },
        submissions: {
            async getSubmission(_organizationId: string, submissionId: string) {
                return submissions.find((row) => row.id === submissionId) ?? null;
            },
            async listEditionSubmissions() {
                return submissions;
            },
        },
        organizations: {
            async getSummary() {
                return {
                    id: ORGANIZATION_ID,
                    name: "Parity",
                    slug: "parity",
                    description: "",
                    websiteUrl: null,
                };
            },
        },
        teams: {
            async listUserTeamHistory() {
                return teamHistory;
            },
            async getTeam() {
                return null;
            },
            async listEditionTeams() {
                return [];
            },
        },
        projects: {
            async getProject() {
                return null;
            },
        },
    } as unknown as JudgingContracts;
    const audit = {
        async record(_session: DatabaseSession, entry: AuditEntry): Promise<void> {
            audits.push(entry);
        },
    } as unknown as AuditLogger;
    const service = new JudgingService(
        database,
        repository as unknown as JudgingRepository,
        contracts,
        { async publish() {} } as unknown as OutboxPublisher,
        {} as unknown as JobQueue,
        audit,
        { now: () => NOW } as Clock,
        "https://workspace.example.com",
    );
    const auth =
        options.role === "organizer"
            ? ({
                  user: {
                      id: ORGANIZER_ID,
                      displayName: "Parity Organizer",
                      email: "org@example.com",
                  },
                  memberships: [
                      {
                          organizationId: ORGANIZATION_ID,
                          organizationName: "Parity",
                          organizationSlug: "parity",
                          role: "organizer",
                          status: "active",
                      },
                  ],
              } as unknown as AuthContext)
            : judgeAuth();
    return { service, repository, audits, auth };
}

describe("JudgingService partial drafts", () => {
    it("saves only the entered criteria and an empty comment as a draft", async () => {
        const { service, auth, repository } = harness({});

        const saved = await service.saveEvaluation(auth, ORGANIZATION_ID, ASSIGNMENT_ID, {
            scores: [{ criterionId: CRITERION_A, score: 7, comment: "" }],
            overallComment: "",
        });

        expect(saved.status).toBe("draft");
        expect(saved.scores).toHaveLength(1);
        expect(saved.weightedScore).toBeNull();
        expect(repository.evaluation?.evaluation.weightedScore).toBeNull();
        expect(repository.versions.at(-1)?.status).toBe("draft");
    });

    it("rejects a draft score outside the criterion bounds", async () => {
        const { service, auth } = harness({});

        await expect(
            service.saveEvaluation(auth, ORGANIZATION_ID, ASSIGNMENT_ID, {
                scores: [{ criterionId: CRITERION_A, score: 11, comment: "" }],
                overallComment: "",
            }),
        ).rejects.toBeInstanceOf(ValidationError);
    });

    it("refuses to submit a partial draft", async () => {
        const { service, auth } = harness({});

        await service.saveEvaluation(auth, ORGANIZATION_ID, ASSIGNMENT_ID, {
            scores: [{ criterionId: CRITERION_A, score: 7, comment: "" }],
            overallComment: "",
        });
        await expect(
            service.submitEvaluation(auth, ORGANIZATION_ID, ASSIGNMENT_ID, null),
        ).rejects.toBeInstanceOf(ValidationError);
    });

    it("refuses to submit a complete score set with a short comment", async () => {
        const { service, auth } = harness({});

        await service.saveEvaluation(auth, ORGANIZATION_ID, ASSIGNMENT_ID, {
            scores: [
                { criterionId: CRITERION_A, score: 7, comment: "" },
                { criterionId: CRITERION_B, score: 8, comment: "" },
            ],
            overallComment: "Short.",
        });
        await expect(
            service.submitEvaluation(auth, ORGANIZATION_ID, ASSIGNMENT_ID, null),
        ).rejects.toBeInstanceOf(ValidationError);
    });
});

describe("JudgingService recusals", () => {
    it("removes a recused assignment from the judge queue", async () => {
        const { service, auth } = harness({
            assignments: [
                assignmentRow(),
                assignmentRow({
                    id: "a1000000-0000-4000-8000-00000000000e",
                    submissionId: OTHER_SUBMISSION_ID,
                    status: "conflict_declared",
                }),
            ],
            submissions: [submissionRow(SUBMISSION_ID), submissionRow(OTHER_SUBMISSION_ID)],
        });

        const items = await service.listMyAssignments(auth, ORGANIZATION_ID, null);

        expect(items.map((item) => item.id)).toEqual([ASSIGNMENT_ID]);
    });

    it("rejects opening a recused assignment", async () => {
        const { service, auth } = harness({
            assignments: [assignmentRow({ status: "conflict_declared" })],
        });

        await expect(
            service.assignmentDetail(auth, ORGANIZATION_ID, ASSIGNMENT_ID),
        ).rejects.toBeInstanceOf(ConflictError);
    });

    it("still lets an organizer open a recused assignment", async () => {
        const { service, auth } = harness({
            assignments: [assignmentRow({ status: "conflict_declared" })],
            role: "organizer",
        });

        const detail = await service.assignmentDetail(auth, ORGANIZATION_ID, ASSIGNMENT_ID);

        expect(detail.assignment.status).toBe("conflict_declared");
    });
});

describe("JudgingService fallback queue", () => {
    it("creates queue entries for submitted and accepted submissions when none are configured", async () => {
        const second = {
            ...submissionRow(OTHER_SUBMISSION_ID),
            status: "accepted" as const,
        };
        const { service, auth, repository } = harness({
            assignments: [],
            configuredAssignments: 0,
            submissions: [submissionRow(SUBMISSION_ID), second],
        });

        const items = await service.listMyAssignments(auth, ORGANIZATION_ID, null);

        expect(repository.createdAssignments).toHaveLength(2);
        expect(repository.createdAssignments.every((row) => row.assignedByUserId === null)).toBe(
            true,
        );
        expect(items.map((item) => item.submissionId).toSorted()).toEqual(
            [SUBMISSION_ID, OTHER_SUBMISSION_ID].toSorted(),
        );
    });

    it("gives a queue to an unassigned judge while another judge stays configured", async () => {
        const { service, auth, repository } = harness({
            assignments: [
                assignmentRow({
                    id: "a1000000-0000-4000-8000-000000000012",
                    judgeUserId: OTHER_JUDGE_ID,
                    submissionId: OTHER_SUBMISSION_ID,
                }),
            ],
            configuredAssignments: new Map([[OTHER_JUDGE_ID, 1]]),
            submissions: [submissionRow(SUBMISSION_ID), submissionRow(OTHER_SUBMISSION_ID)],
        });

        const items = await service.listMyAssignments(auth, ORGANIZATION_ID, null);

        expect(repository.createdAssignments.map((row) => row.submissionId).toSorted()).toEqual(
            [SUBMISSION_ID, OTHER_SUBMISSION_ID].toSorted(),
        );
        expect(items.map((item) => item.submissionId).toSorted()).toEqual(
            [SUBMISSION_ID, OTHER_SUBMISSION_ID].toSorted(),
        );
    });

    it("creates no fallback rows for a judge who already holds an organizer assignment", async () => {
        const { service, auth, repository } = harness({
            assignments: [assignmentRow()],
            configuredAssignments: new Map([[JUDGE_ID, 1]]),
            submissions: [submissionRow(SUBMISSION_ID)],
        });

        const items = await service.listMyAssignments(auth, ORGANIZATION_ID, null);

        expect(repository.createdAssignments).toEqual([]);
        expect(items.map((item) => item.id)).toEqual([ASSIGNMENT_ID]);
    });

    it("skips a submission from a team the judge used to be on", async () => {
        const { service, auth, repository } = harness({
            assignments: [],
            configuredAssignments: 0,
            teamHistory: [{ teamId: TEAM_ID }],
            submissions: [
                submissionRow(SUBMISSION_ID, TEAM_ID),
                submissionRow(OTHER_SUBMISSION_ID),
            ],
        });

        await service.listMyAssignments(auth, ORGANIZATION_ID, null);

        expect(repository.createdAssignments.map((row) => row.submissionId)).toEqual([
            OTHER_SUBMISSION_ID,
        ]);
    });

    it("does not reactivate a recused fallback submission", async () => {
        const { service, auth, repository } = harness({
            assignments: [assignmentRow({ status: "conflict_declared", assignedByUserId: null })],
            configuredAssignments: 0,
            submissions: [submissionRow(SUBMISSION_ID), submissionRow(OTHER_SUBMISSION_ID)],
        });

        const items = await service.listMyAssignments(auth, ORGANIZATION_ID, null);

        expect(repository.createdAssignments.map((row) => row.submissionId)).toEqual([
            OTHER_SUBMISSION_ID,
        ]);
        expect(items.map((item) => item.submissionId)).toEqual([OTHER_SUBMISSION_ID]);
    });

    it("keeps the explicit scope when an organizer assignment exists", async () => {
        const { service, auth, repository } = harness({
            assignments: [assignmentRow({ assignedByUserId: null })],
            configuredAssignments: 1,
            submissions: [submissionRow(SUBMISSION_ID)],
        });

        const items = await service.listMyAssignments(auth, ORGANIZATION_ID, null);

        expect(items).toEqual([]);
        expect(repository.createdAssignments).toEqual([]);
    });
});

describe("JudgingService publication freeze", () => {
    const frozenStatuses = ["completed", "archived", "paused"] as const;

    it.each(frozenStatuses)(
        "refuses judging settings changes while the edition is %s",
        async (status) => {
            const { service, auth } = harness({ role: "organizer", editionStatus: status });

            await expect(
                service.updateJudgingSettings(
                    auth,
                    ORGANIZATION_ID,
                    EDITION_ID,
                    { open: false },
                    null,
                ),
            ).rejects.toBeInstanceOf(ConflictError);
        },
    );

    it.each(frozenStatuses)("refuses bulk assignments while the edition is %s", async (status) => {
        const { service, auth } = harness({ role: "organizer", editionStatus: status });

        await expect(
            service.createBulkAssignments(
                auth,
                ORGANIZATION_ID,
                EDITION_ID,
                {
                    judgeEmail: "judge@example.com",
                    rubricId: RUBRIC_ID,
                    scope: "all",
                    dueAt: null,
                    note: "",
                },
                null,
            ),
        ).rejects.toBeInstanceOf(ConflictError);
    });

    it.each(frozenStatuses)(
        "refuses voiding an evaluation while the edition is %s",
        async (status) => {
            const { service, auth } = harness({ role: "organizer", editionStatus: status });

            await expect(
                service.voidEvaluation(auth, ORGANIZATION_ID, ASSIGNMENT_ID, null),
            ).rejects.toBeInstanceOf(ConflictError);
        },
    );

    it.each(frozenStatuses)(
        "refuses revoking an assignment while the edition is %s",
        async (status) => {
            const { service, auth } = harness({ role: "organizer", editionStatus: status });

            await expect(
                service.revokeAssignment(auth, ORGANIZATION_ID, ASSIGNMENT_ID, null),
            ).rejects.toBeInstanceOf(ConflictError);
        },
    );
});

describe("JudgingService judging gate", () => {
    const closed: JudgingSettingsRow = {
        id: "a1000000-0000-4000-8000-00000000000f",
        organizationId: ORGANIZATION_ID,
        editionId: EDITION_ID,
        open: false,
        updatedAt: NOW,
        updatedByUserId: ORGANIZER_ID,
    };

    it("rejects draft saves while the edition gate is closed", async () => {
        const { service, auth } = harness({ settings: closed });

        await expect(
            service.saveEvaluation(auth, ORGANIZATION_ID, ASSIGNMENT_ID, {
                scores: [{ criterionId: CRITERION_A, score: 7, comment: "" }],
                overallComment: "",
            }),
        ).rejects.toBeInstanceOf(ConflictError);
    });

    it("rejects submissions while the edition gate is closed", async () => {
        const { service, auth } = harness({ settings: closed });

        await expect(
            service.submitEvaluation(auth, ORGANIZATION_ID, ASSIGNMENT_ID, null),
        ).rejects.toBeInstanceOf(ConflictError);
    });

    it("defaults to open when no settings row exists", async () => {
        const { service, auth } = harness({ settings: null });

        const saved = await service.saveEvaluation(auth, ORGANIZATION_ID, ASSIGNMENT_ID, {
            scores: [],
            overallComment: "",
        });

        expect(saved.status).toBe("draft");
    });
});
