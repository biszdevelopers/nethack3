import { describe, expect, it } from "vitest";
import type { CompetitionEditionStatus } from "@nethack/contracts";
import type { Clock } from "../../../core/clock.js";
import type { OutboxPublisher } from "../../../core/outbox.js";
import type { AuditLogger } from "../../../infrastructure/audit/audit-logger.js";
import type {
    DatabaseConnection,
    DatabaseExecutor,
} from "../../../infrastructure/database/client.js";
import { CompetitionService } from "../application/competition-service.js";
import type {
    CompetitionRepository,
    DivisionRow,
    MilestoneRow,
    PublicEditionRow,
    PublicProjectRow,
} from "../infrastructure/competition-repository.js";
import type { OrganizationsContract } from "../../organizations/contracts.js";

const ORGANIZATION_ID = "f1000000-0000-4000-8000-000000000001";
const EDITION_ID = "f1000000-0000-4000-8000-000000000003";
const SLUG = "fixture-build-weekend";
const NOW = new Date("2026-11-30T12:00:00.000Z");

function editionRow(status: CompetitionEditionStatus): PublicEditionRow {
    return {
        id: EDITION_ID,
        organizationId: ORGANIZATION_ID,
        seriesId: "f1000000-0000-4000-8000-000000000002",
        name: "Fixture Build Weekend",
        slug: SLUG,
        description: "",
        themeName: "Beneath the surface",
        themeDescription: "Hidden until the event starts.",
        contactEmail: null,
        contactUrl: null,
        showScores: false,
        showRanking: false,
        requiresBoardApproval: false,
        isBlankStart: false,
        boardApprovedAt: null,
        boardApprovedByUserId: null,
        status,
        statusBeforePause: null,
        timezone: "UTC",
        registrationOpensAt: null,
        registrationClosesAt: null,
        startsAt: null,
        endsAt: null,
        teamMinSize: 1,
        teamMaxSize: 4,
        maxParticipants: null,
        rulesMarkdown: "",
        resultsOpenAt: null,
        publishedAt: NOW,
        createdAt: NOW,
        updatedAt: NOW,
        seriesName: "Fixture Series",
    };
}

function projectRow(): PublicProjectRow {
    return {
        id: "f1000000-0000-4000-8000-000000000099",
        title: "Hidden project title",
        slug: "hidden-project-title",
        summary: "Hidden project summary",
        publishedAt: NOW,
        teamName: "Fixture Team",
    };
}

class FakeRepository {
    readonly row: PublicEditionRow;
    readonly projects: readonly PublicProjectRow[];
    listPublicProjectsCalls = 0;

    constructor(row: PublicEditionRow, projects: readonly PublicProjectRow[]) {
        this.row = row;
        this.projects = projects;
    }

    async listPublicEditions(): Promise<readonly PublicEditionRow[]> {
        return [this.row];
    }

    async findPublicEditionBySlug(): Promise<PublicEditionRow> {
        return this.row;
    }

    async listDivisions(): Promise<readonly DivisionRow[]> {
        return [];
    }

    async listMilestones(): Promise<readonly MilestoneRow[]> {
        return [];
    }

    async listPublicProjects(): Promise<readonly PublicProjectRow[]> {
        this.listPublicProjectsCalls += 1;
        return this.projects;
    }

    async countPublishedProjectsByEdition(
        _db: DatabaseExecutor,
        editionIds: readonly string[],
    ): Promise<Map<string, number>> {
        return new Map(editionIds.map((editionId) => [editionId, this.projects.length]));
    }

    async findOrganizationBySlug() {
        return {
            id: ORGANIZATION_ID,
            name: "Example Organization",
            slug: "example-organization",
            description: "",
            websiteUrl: null,
        };
    }
}

function serviceFor(status: CompetitionEditionStatus): {
    readonly service: CompetitionService;
    readonly repository: FakeRepository;
} {
    const repository = new FakeRepository(editionRow(status), [projectRow()]);
    const organizations = {
        async getSummary() {
            return {
                id: ORGANIZATION_ID,
                name: "Example Organization",
                slug: "example-organization",
                description: "",
                websiteUrl: null,
            };
        },
        async isPublicShowcaseEnabled() {
            return true;
        },
    } as unknown as OrganizationsContract;
    const database = { db: {} as DatabaseExecutor } as unknown as DatabaseConnection;
    return {
        service: new CompetitionService(
            database,
            repository as unknown as CompetitionRepository,
            {} as OutboxPublisher,
            {} as AuditLogger,
            { now: () => NOW } as Clock,
            organizations,
        ),
        repository,
    };
}

describe("public competition project gating", () => {
    it.each([
        "published",
        "registration_open",
        "registration_closed",
        "active",
        "judging",
    ] as const)("hides project rows and counts for a %s edition", async (status) => {
        const { service, repository } = serviceFor(status);

        const detail = await service.publicCompetitionDetail(SLUG);

        expect(detail.projects).toEqual([]);
        expect(detail.publishedProjectCount).toBe(0);
        expect(repository.listPublicProjectsCalls).toBe(0);
    });

    it.each(["voting", "completed", "archived"] as const)(
        "shows project rows and counts for a %s edition",
        async (status) => {
            const { service } = serviceFor(status);

            const detail = await service.publicCompetitionDetail(SLUG);

            expect(detail.projects).toEqual([
                {
                    id: projectRow().id,
                    title: "Hidden project title",
                    slug: "hidden-project-title",
                    summary: "Hidden project summary",
                    teamName: "Fixture Team",
                    publishedAt: NOW.toISOString(),
                },
            ]);
            expect(detail.publishedProjectCount).toBe(1);
        },
    );

    it.each(["published", "registration_open", "active", "judging"] as const)(
        "zeroes the list count for a %s edition",
        async (status) => {
            const { service } = serviceFor(status);

            const items = await service.publicCompetitions(10);

            expect(items[0]?.publishedProjectCount).toBe(0);
        },
    );

    it.each(["voting", "completed", "archived"] as const)(
        "keeps the list count for a %s edition",
        async (status) => {
            const { service } = serviceFor(status);

            const items = await service.publicCompetitions(10);

            expect(items[0]?.publishedProjectCount).toBe(1);
        },
    );

    it.each(["published", "registration_open", "active", "judging"] as const)(
        "zeroes the organization count for a %s edition",
        async (status) => {
            const { service } = serviceFor(status);

            const organization = await service.publicOrganization("example-organization");

            expect(organization.competitions[0]?.publishedProjectCount).toBe(0);
        },
    );

    it.each(["voting", "completed", "archived"] as const)(
        "keeps the organization count for a %s edition",
        async (status) => {
            const { service } = serviceFor(status);

            const organization = await service.publicOrganization("example-organization");

            expect(organization.competitions[0]?.publishedProjectCount).toBe(1);
        },
    );
});
