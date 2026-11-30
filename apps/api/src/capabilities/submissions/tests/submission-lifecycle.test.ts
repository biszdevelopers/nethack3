import { describe, expect, it, vi } from "vitest";
import type { SubmissionStatus } from "@nethack/contracts";
import type { AuthContext } from "../../../authentication/types.js";
import type { Clock } from "../../../core/clock.js";
import { ConflictError, ValidationError } from "../../../core/errors.js";
import type { OutboxPublisher } from "../../../core/outbox.js";
import type { AuditLogger } from "../../../infrastructure/audit/audit-logger.js";
import type {
    DatabaseConnection,
    DatabaseExecutor,
    DatabaseSession,
} from "../../../infrastructure/database/client.js";
import type { EditionSummary } from "../../competitions/contracts.js";
import type { ProjectSummary, ProjectsContract } from "../../projects/contracts.js";
import type { TeamsContract } from "../../teams/contracts.js";
import { SubmissionService } from "../application/submission-service.js";
import type { SubmissionRepository } from "../infrastructure/submission-repository.js";

const ORGANIZATION_ID = "f1000000-0000-4000-8000-000000000001";
const EDITION_ID = "f1000000-0000-4000-8000-000000000003";
const PROJECT_ID = "f1000000-0000-4000-8000-000000000030";
const SUBMISSION_ID = "f1000000-0000-4000-8000-000000000031";
const TEAM_ID = "f1000000-0000-4000-8000-000000000020";
const OWNER_ID = "f1000000-0000-4000-8000-000000000011";
const MEMBER_ID = "f1000000-0000-4000-8000-000000000012";

const now = new Date("2026-02-10T12:00:00.000Z");
const memberAuth = { user: { id: MEMBER_ID } } as unknown as AuthContext;

function edition(overrides: Partial<EditionSummary> = {}): EditionSummary {
    return {
        id: EDITION_ID,
        organizationId: ORGANIZATION_ID,
        seriesId: "f1000000-0000-4000-8000-000000000002",
        seriesName: "Series",
        name: "Edition",
        slug: "edition",
        description: "",
        status: "active",
        timezone: "UTC",
        registrationOpensAt: null,
        registrationClosesAt: null,
        startsAt: null,
        endsAt: null,
        teamMinSize: 1,
        teamMaxSize: 4,
        maxParticipants: null,
        rulesMarkdown: "",
        publishedAt: null,
        themeName: null,
        themeDescription: null,
        showScores: false,
        showRanking: false,
        ...overrides,
    };
}

function project(overrides: Partial<ProjectSummary> = {}): ProjectSummary {
    return {
        id: PROJECT_ID,
        organizationId: ORGANIZATION_ID,
        editionId: EDITION_ID,
        teamId: TEAM_ID,
        ownerUserId: OWNER_ID,
        title: "Project",
        slug: "project",
        summary: "Summary",
        descriptionMarkdown: "",
        repositoryUrl: "https://example.com/repo",
        demoUrl: "https://example.com/demo",
        videoUrl: "https://example.com/video",
        aiDisclosure: "No AI tools or models were used in this project.",
        tags: [],
        status: "draft",
        publishedAt: null,
        lockedAt: null,
        ...overrides,
    };
}

function submissionRow(status: SubmissionStatus = "draft") {
    return {
        id: SUBMISSION_ID,
        organizationId: ORGANIZATION_ID,
        editionId: EDITION_ID,
        projectId: PROJECT_ID,
        teamId: TEAM_ID,
        status,
        currentVersion: 0,
        submittedAt: null,
        reviewNote: "",
        reviewNoteUpdatedAt: null,
        createdAt: now,
        updatedAt: now,
    };
}

function serviceFor(options: {
    readonly project?: ProjectSummary;
    readonly isProjectMember?: boolean;
    readonly teamMember?: boolean;
    readonly teamSubmissions?: number;
    readonly insert?: () => Promise<unknown>;
    readonly endsAt?: string;
    readonly status?: SubmissionStatus;
}): {
    readonly service: SubmissionService;
    readonly repository: Record<string, ReturnType<typeof vi.fn>>;
} {
    const row = submissionRow(options.status);
    const repository = {
        findByProjectId: vi.fn(async () => null),
        countByTeam: vi.fn(async () => options.teamSubmissions ?? 0),
        insert: vi.fn(options.insert ?? (async () => row)),
        findByIdForUpdate: vi.fn(async () => row),
        insertVersion: vi.fn(async () => ({
            id: "f1000000-0000-4000-8000-000000000032",
            organizationId: ORGANIZATION_ID,
            submissionId: SUBMISSION_ID,
            version: 1,
            title: "Version",
            summary: "Summary",
            descriptionMarkdown: "",
            repositoryUrl: null,
            demoUrl: null,
            createdByUserId: MEMBER_ID,
            createdAt: now,
        })),
        update: vi.fn(async () => row),
        listVersions: vi.fn(async () => []),
        listAttachedFiles: vi.fn(async () => []),
    };
    const database = {
        transaction: async (
            _options: unknown,
            work: (session: DatabaseSession) => Promise<unknown>,
        ) =>
            work({
                db: {} as DatabaseExecutor,
                organizationId: ORGANIZATION_ID,
                userId: MEMBER_ID,
            }),
    } as unknown as DatabaseConnection;
    const contracts = {
        projects: {
            getProject: async () => options.project ?? project(),
            isProjectMember: async () => options.isProjectMember === true,
        } as unknown as ProjectsContract,
        teams: {
            isTeamMember: async () => options.teamMember === true,
            getTeam: async () => ({ id: TEAM_ID, name: "Fixture Team" }),
        } as unknown as TeamsContract,
        competitions: { getEdition: async () => edition({ endsAt: options.endsAt ?? null }) },
        files: {
            listProjectFiles: async () => [],
            attachToSubmission: async () => undefined,
        },
        organizations: {},
    } as never;
    const service = new SubmissionService(
        database,
        repository as unknown as SubmissionRepository,
        contracts,
        {} as OutboxPublisher,
        { record: async () => undefined } as unknown as AuditLogger,
        { now: () => now } as Clock,
    );
    return { service, repository };
}

describe("SubmissionService one submission per team", () => {
    it("refuses a second submission for the same team", async () => {
        const { service, repository } = serviceFor({
            isProjectMember: true,
            teamSubmissions: 1,
        });

        await expect(
            service.create(
                memberAuth,
                ORGANIZATION_ID,
                "participant",
                { projectId: PROJECT_ID },
                null,
            ),
        ).rejects.toBeInstanceOf(ConflictError);
        expect(repository.insert).not.toHaveBeenCalled();
    });

    it("maps the team unique index race to the same conflict", async () => {
        const { service } = serviceFor({
            isProjectMember: true,
            insert: async () => {
                throw Object.assign(new Error("duplicate key"), {
                    code: "23505",
                    constraint: "submissions_team_unique",
                });
            },
        });

        await expect(
            service.create(
                memberAuth,
                ORGANIZATION_ID,
                "participant",
                { projectId: PROJECT_ID },
                null,
            ),
        ).rejects.toThrow("already has a submission");
    });

    it("lets a team member start the team's submission", async () => {
        const { service } = serviceFor({ teamMember: true });

        const created = await service.create(
            memberAuth,
            ORGANIZATION_ID,
            "participant",
            { projectId: PROJECT_ID },
            null,
        );

        expect(created.id).toBe(SUBMISSION_ID);
    });
});

describe("SubmissionService submitted description", () => {
    it("refuses a submitted version with a short description", async () => {
        const { service, repository } = serviceFor({ teamMember: true });

        await expect(
            service.createVersion(
                memberAuth,
                ORGANIZATION_ID,
                "participant",
                SUBMISSION_ID,
                {
                    title: "Version",
                    summary: "Summary",
                    descriptionMarkdown: "Too short.",
                    repositoryUrl: null,
                    demoUrl: null,
                    submit: true,
                },
                null,
            ),
        ).rejects.toBeInstanceOf(ValidationError);
        expect(repository.insertVersion).not.toHaveBeenCalled();
    });

    it("allows a short draft description", async () => {
        const { service, repository } = serviceFor({ teamMember: true });

        await service.createVersion(
            memberAuth,
            ORGANIZATION_ID,
            "participant",
            SUBMISSION_ID,
            {
                title: "Version",
                summary: "Summary",
                descriptionMarkdown: "Draft only.",
                repositoryUrl: null,
                demoUrl: null,
                submit: false,
            },
            null,
        );

        expect(repository.insertVersion).toHaveBeenCalledTimes(1);
    });

    it("refuses a new version while the submission is submitted", async () => {
        const { service, repository } = serviceFor({
            teamMember: true,
            status: "submitted",
        });

        await expect(
            service.createVersion(
                memberAuth,
                ORGANIZATION_ID,
                "participant",
                SUBMISSION_ID,
                {
                    title: "Version",
                    summary: "Summary",
                    descriptionMarkdown: "A draft revision after the first submission.",
                    repositoryUrl: null,
                    demoUrl: null,
                    submit: false,
                },
                null,
            ),
        ).rejects.toThrow(/cannot receive a new version/i);
        expect(repository.insertVersion).not.toHaveBeenCalled();
    });

    it("allows a new version after an organizer reopened the submission", async () => {
        const { service, repository } = serviceFor({
            teamMember: true,
            status: "changes_requested",
        });

        await service.createVersion(
            memberAuth,
            ORGANIZATION_ID,
            "participant",
            SUBMISSION_ID,
            {
                title: "Version",
                summary: "Summary",
                descriptionMarkdown: "A reopened submission accepts a revision.",
                repositoryUrl: null,
                demoUrl: null,
                submit: false,
            },
            null,
        );

        expect(repository.insertVersion).toHaveBeenCalledTimes(1);
    });

    it("still enforces the deadline after an organizer reopen cleared the lock", async () => {
        const { service, repository } = serviceFor({
            teamMember: true,
            endsAt: "2026-01-01T00:00:00.000Z",
        });

        await expect(
            service.createVersion(
                memberAuth,
                ORGANIZATION_ID,
                "participant",
                SUBMISSION_ID,
                {
                    title: "Version",
                    summary: "Summary",
                    descriptionMarkdown:
                        "A reopened submission still respects the shared deadline.",
                    repositoryUrl: null,
                    demoUrl: null,
                    submit: false,
                },
                null,
            ),
        ).rejects.toThrow(/deadline has passed/i);
        expect(repository.insertVersion).not.toHaveBeenCalled();
    });
});
