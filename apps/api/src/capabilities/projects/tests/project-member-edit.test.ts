import { describe, expect, it, vi } from "vitest";
import type { AuthContext } from "../../../authentication/types.js";
import type { Clock } from "../../../core/clock.js";
import { ConflictError, ForbiddenError } from "../../../core/errors.js";
import type { OutboxPublisher } from "../../../core/outbox.js";
import type { AuditLogger } from "../../../infrastructure/audit/audit-logger.js";
import type {
    DatabaseConnection,
    DatabaseExecutor,
    DatabaseSession,
} from "../../../infrastructure/database/client.js";
import type { EditionSummary } from "../../competitions/contracts.js";
import { ProjectService, type ProjectContracts } from "../application/project-service.js";
import { ProjectRules } from "../domain/project-rules.js";
import type { ProjectRepository, ProjectRow } from "../infrastructure/project-repository.js";

const ORGANIZATION_ID = "f1000000-0000-4000-8000-000000000001";
const EDITION_ID = "f1000000-0000-4000-8000-000000000003";
const PROJECT_ID = "f1000000-0000-4000-8000-000000000030";
const OWNER_ID = "f1000000-0000-4000-8000-000000000011";
const MEMBER_ID = "f1000000-0000-4000-8000-000000000012";

const now = new Date("2026-02-10T12:00:00.000Z");
const memberAuth = { user: { id: MEMBER_ID } } as unknown as AuthContext;

const project = {
    ownerUserId: OWNER_ID,
    status: "draft",
} as const;

function edition(): EditionSummary {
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
    };
}

function projectRow(overrides: Partial<ProjectRow> = {}): ProjectRow {
    return {
        id: PROJECT_ID,
        organizationId: ORGANIZATION_ID,
        editionId: EDITION_ID,
        teamId: null,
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
        createdAt: now,
        updatedAt: now,
        ...overrides,
    };
}

function serviceFor(options: {
    readonly row?: ProjectRow;
    readonly memberRole?: "owner" | "member" | null;
    readonly teamMember?: boolean;
    readonly endsAt?: string;
}): { service: ProjectService; repository: Record<string, ReturnType<typeof vi.fn>> } {
    const row = options.row ?? projectRow();
    const repository = {
        findById: vi.fn(async () => row),
        memberRole: vi.fn(async () => options.memberRole ?? null),
        update: vi.fn(async () => ({ ...row, title: "Renamed" })),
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
        competitions: {
            getEdition: async () => ({ ...edition(), endsAt: options.endsAt ?? null }),
        },
        teams: { isTeamMember: async () => options.teamMember === true },
    } as unknown as ProjectContracts;
    const service = new ProjectService(
        database,
        repository as unknown as ProjectRepository,
        contracts,
        {} as OutboxPublisher,
        { record: async () => undefined } as unknown as AuditLogger,
        { now: () => now } as Clock,
    );
    return { service, repository };
}

describe("ProjectRules edit access", () => {
    it("lets any project member edit", () => {
        expect(() =>
            ProjectRules.assertCanEdit(project, MEMBER_ID, "participant", "member"),
        ).not.toThrow();
    });

    it("lets a team member edit the team's project", () => {
        expect(() =>
            ProjectRules.assertCanEdit(project, MEMBER_ID, "participant", null, true),
        ).not.toThrow();
    });

    it("keeps organizers able to edit", () => {
        expect(() =>
            ProjectRules.assertCanEdit(project, MEMBER_ID, "organizer", null),
        ).not.toThrow();
    });

    it("rejects someone outside the project and team", () => {
        expect(() => ProjectRules.assertCanEdit(project, MEMBER_ID, "participant", null)).toThrow(
            ForbiddenError,
        );
    });
});

describe("ProjectService member edit", () => {
    it("updates the project for a plain project member", async () => {
        const { service, repository } = serviceFor({ memberRole: "member" });

        const updated = await service.update(
            memberAuth,
            ORGANIZATION_ID,
            "participant",
            PROJECT_ID,
            { title: "Renamed" },
            null,
        );

        expect(updated.title).toBe("Renamed");
        expect(repository.update).toHaveBeenCalledTimes(1);
    });

    it("updates the team's project for a team member", async () => {
        const { service } = serviceFor({
            teamMember: true,
            row: projectRow({ teamId: "f1000000-0000-4000-8000-000000000020" }),
        });

        const updated = await service.update(
            memberAuth,
            ORGANIZATION_ID,
            "participant",
            PROJECT_ID,
            { title: "Renamed" },
            null,
        );

        expect(updated.title).toBe("Renamed");
    });

    it("rejects a participant who is neither a project nor team member", async () => {
        const { service, repository } = serviceFor({});

        await expect(
            service.update(
                memberAuth,
                ORGANIZATION_ID,
                "participant",
                PROJECT_ID,
                { title: "Renamed" },
                null,
            ),
        ).rejects.toBeInstanceOf(ForbiddenError);
        expect(repository.update).not.toHaveBeenCalled();
    });

    it("refuses edits after the submission deadline", async () => {
        const { service, repository } = serviceFor({
            memberRole: "member",
            endsAt: "2026-01-01T00:00:00.000Z",
        });

        await expect(
            service.update(
                memberAuth,
                ORGANIZATION_ID,
                "participant",
                PROJECT_ID,
                { title: "No" },
                null,
            ),
        ).rejects.toBeInstanceOf(ConflictError);
        expect(repository.update).not.toHaveBeenCalled();
    });
});
