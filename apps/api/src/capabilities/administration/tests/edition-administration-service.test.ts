import { describe, expect, it, vi } from "vitest";
import type { JudgingResult, PublicResults, SubmissionStatus } from "@nethack/contracts";
import type { AuthContext } from "../../../authentication/types.js";
import type { DivisionSummary, EditionSummary } from "../../competitions/contracts.js";
import type { ProjectSummary } from "../../projects/contracts.js";
import type { SubmissionSummary } from "../../submissions/contracts.js";
import type { TeamWithMembers } from "../../teams/contracts.js";
import { ConflictError, NotFoundError } from "../../../core/errors.js";
import type { AuditEntry, AuditLogger } from "../../../infrastructure/audit/audit-logger.js";
import type {
    DatabaseConnection,
    DatabaseExecutor,
    DatabaseSession,
} from "../../../infrastructure/database/client.js";
import {
    EditionAdministrationService,
    type EditionAdministrationSources,
} from "../application/edition-administration-service.js";

const organizationId = "11111111-1111-4111-8111-111111111111";
const editionId = "22222222-2222-4222-8222-222222222222";
const teamId = "33333333-3333-4333-8333-333333333333";
const submissionId = "44444444-4444-4444-8444-444444444444";
const userId = "55555555-5555-4555-8555-555555555555";

function auth(): AuthContext {
    return {
        method: "session",
        sessionId: null,
        sessionTokenHash: null,
        csrfToken: null,
        csrfHash: null,
        user: {
            id: userId,
            displayName: "Organizer",
            email: "organizer@example.test",
            avatarUrl: null,
            locale: "en",
            status: "active",
            createdAt: new Date("2026-01-01T00:00:00.000Z"),
            updatedAt: new Date("2026-01-01T00:00:00.000Z"),
        },
        memberships: [],
        globalAdministrator: false,
        permissions: [],
        expiresAt: new Date("2026-02-01T00:00:00.000Z"),
    };
}

function edition(): EditionSummary {
    return {
        id: editionId,
        organizationId,
        seriesId: "66666666-6666-4666-8666-666666666666",
        seriesName: "Series",
        name: "Edition",
        slug: "edition",
        description: "",
        status: "judging",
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

function editionWithStatus(status: EditionSummary["status"]): EditionSummary {
    return { ...edition(), status };
}

function division(): DivisionSummary {
    return {
        id: "66666666-6666-4666-8666-666666666667",
        organizationId,
        editionId,
        name: "Open",
        slug: "open",
        description: "",
        minTeamSize: null,
        maxTeamSize: null,
    };
}

function team(): TeamWithMembers {
    return {
        id: teamId,
        organizationId,
        editionId,
        divisionId: division().id,
        name: "Fixture Team",
        description: "",
        status: "ready",
        statusReason: "",
        lockedAt: null,
        captainUserId: userId,
        memberCount: 1,
        maxMembers: 4,
        members: [
            {
                userId,
                displayName: "Fixture Organizer",
                email: "organizer@example.com",
                avatarUrl: null,
                role: "captain",
                joinedAt: "2026-01-01T00:00:00.000Z",
            },
        ],
    };
}

function submission(
    status: SubmissionStatus,
    overrides: Partial<SubmissionSummary> = {},
): SubmissionSummary {
    return {
        id: submissionId,
        organizationId,
        editionId,
        projectId: "77777777-7777-4777-8777-777777777777",
        projectSlug: "fixture-project",
        teamId,
        status,
        currentVersion: 1,
        submittedAt: "2026-01-02T00:00:00.000Z",
        title: "Fixture Project",
        summary: "",
        ...overrides,
    };
}

function result(submittedCount: number, overrides: Partial<JudgingResult> = {}): JudgingResult {
    return {
        submissionId,
        projectId: "77777777-7777-4777-8777-777777777777",
        projectTitle: "Fixture Project",
        teamId,
        teamName: "Fixture Team",
        assignmentCount: 2,
        submittedCount,
        averageScore: null,
        rank: null,
        evaluations: [],
        ...overrides,
    };
}

function project(overrides: Partial<ProjectSummary> = {}): ProjectSummary {
    return {
        id: "77777777-7777-4777-8777-777777777777",
        organizationId,
        editionId,
        teamId,
        ownerUserId: userId,
        title: "Fixture Project",
        slug: "fixture-project",
        summary: "",
        descriptionMarkdown: "",
        repositoryUrl: "https://example.test/repo",
        demoUrl: "https://example.test/demo",
        videoUrl: null,
        aiDisclosure: "",
        tags: [],
        status: "published",
        publishedAt: "2026-01-02T00:00:00.000Z",
        lockedAt: null,
        ...overrides,
    };
}

function publishedResults(overrides: Partial<PublicResults> = {}): PublicResults {
    return {
        edition: {
            id: editionId,
            name: "Edition",
            slug: "edition",
            description: "",
            status: "judging",
            seriesName: "Series",
            organizationName: "Organization",
            organizationSlug: "organization",
            startsAt: null,
            endsAt: null,
        },
        showScores: true,
        showRanking: true,
        scoreCurveLabel: "Default",
        judgingEntries: [],
        votingRounds: [],
        peopleChoice: null,
        awards: [
            {
                id: "99999999-9999-4999-8999-999999999999",
                namespace: "best-overall",
                name: "Best Overall",
                description: "",
                icon: "award",
                color: "#00DC82",
                teams: [
                    {
                        teamId,
                        teamName: "Fixture Team",
                        projectId: null,
                        projectTitle: null,
                        note: "",
                    },
                ],
            },
        ],
        publishedAt: "2026-01-03T00:00:00.000Z",
        ...overrides,
    };
}

function sources(options: {
    readonly team?: TeamWithMembers;
    readonly submissions?: readonly SubmissionSummary[];
    readonly results?: readonly JudgingResult[];
    readonly teamSubmissions?: number;
    readonly published?: PublicResults | null;
    readonly project?: ProjectSummary;
    readonly edition?: EditionSummary;
    readonly teamCount?: number;
    readonly registrationCount?: number;
    readonly submissionCount?: number;
    readonly deletionSucceeds?: boolean;
}): {
    readonly sources: EditionAdministrationSources;
    readonly overrideTeamStatus: ReturnType<typeof vi.fn>;
    readonly forceDeleteTeam: ReturnType<typeof vi.fn>;
    readonly forceDeleteTeams: ReturnType<typeof vi.fn>;
    readonly deleteEdition: ReturnType<typeof vi.fn>;
    readonly reopenSubmission: ReturnType<typeof vi.fn>;
    readonly removeSubmissionVotes: ReturnType<typeof vi.fn>;
} {
    const overrideTeamStatus = vi.fn(async () => undefined);
    const forceDeleteTeam = vi.fn(async () => undefined);
    const forceDeleteTeams = vi.fn(async () => undefined);
    const deleteEdition = vi.fn(async () => options.deletionSucceeds ?? true);
    const reopenSubmission = vi.fn(async () => undefined);
    const removeSubmissionVotes = vi.fn(async () => 0);
    return {
        sources: {
            editions: {
                getEdition: async () => options.edition ?? edition(),
                listDivisions: async () => [division()],
                deleteEdition,
            },
            teams: {
                countTeams: async () => options.teamCount ?? 0,
                listEditionTeams: async () => [options.team ?? team()],
                listEditionTeamsWithMembers: async () => [options.team ?? team()],
                getTeam: async () => options.team ?? team(),
                overrideTeamStatus,
                forceDeleteTeam,
                forceDeleteTeams,
            },
            submissions: {
                countSubmissions: async () => options.submissionCount ?? 0,
                getSubmission: async () => options.submissions?.[0] ?? submission("submitted"),
                listEditionSubmissions: async () =>
                    options.submissions ?? [submission("submitted")],
                countTeamSubmissions: async () => options.teamSubmissions ?? 0,
                reopenSubmission,
            },
            judging: {
                listEditionResults: async () => options.results ?? [result(0)],
            },
            projects: {
                getProject: async () => options.project ?? project(),
            },
            recognition: {
                getPublishedResults: async () => options.published ?? null,
                listTeamAwardNames: async () =>
                    (options.published?.awards ?? []).flatMap((award) =>
                        award.teams.map((team) => ({ teamId: team.teamId, name: award.name })),
                    ),
            },
            voting: {
                removeSubmissionVotes,
            },
            participants: {
                countRegistrations: async () => ({
                    total: options.registrationCount ?? 0,
                    approved: options.registrationCount ?? 0,
                }),
            },
        },
        overrideTeamStatus,
        forceDeleteTeam,
        forceDeleteTeams,
        deleteEdition,
        reopenSubmission,
        removeSubmissionVotes,
    };
}

const auditEntries: AuditEntry[] = [];

function service(contractSources: EditionAdministrationSources): EditionAdministrationService {
    const session: DatabaseSession = {
        db: {} as DatabaseExecutor,
        organizationId,
        userId,
    };
    const database = {
        transaction: async <T>(
            _options: unknown,
            work: (value: DatabaseSession) => Promise<T>,
        ): Promise<T> => work(session),
    } as unknown as DatabaseConnection;
    const audit = {
        async record(_session: DatabaseSession, entry: AuditEntry): Promise<void> {
            auditEntries.push(entry);
        },
    } as unknown as AuditLogger;
    return new EditionAdministrationService(contractSources, database, audit);
}

describe("EditionAdministrationService", () => {
    it("composes teams, members, divisions, submissions, and results from contracts", async () => {
        const { sources: contractSources } = sources({
            results: [result(2, { averageScore: 80, displayScore: 88, rank: 1 })],
        });
        const teams = await service(contractSources).listTeams(organizationId, editionId);

        expect(teams).toHaveLength(1);
        expect(teams[0]?.members[0]?.displayName).toBe("Fixture Organizer");
        expect(teams[0]?.submissions[0]?.projectTitle).toBe("Fixture Project");
        expect(teams[0]?.statusReason).toBe("");
        expect(teams[0]?.divisionName).toBe("Open");
        expect(teams[0]?.projectTitle).toBe("Fixture Project");
        expect(teams[0]?.submittedAt).toBe("2026-01-02T00:00:00.000Z");
        expect(teams[0]?.score).toBe(88);
        expect(teams[0]?.rank).toBe(1);
    });

    it("uses the latest submission and falls back to the average score", async () => {
        const newerId = "88888888-8888-4888-8888-888888888888";
        const { sources: contractSources } = sources({
            submissions: [
                submission("submitted", {
                    title: "Older Project",
                    submittedAt: "2026-01-01T00:00:00.000Z",
                }),
                submission("submitted", {
                    id: newerId,
                    title: "Newer Project",
                    submittedAt: "2026-01-05T00:00:00.000Z",
                    currentVersion: 2,
                }),
            ],
            results: [result(2, { averageScore: 73.5 })],
        });

        const teams = await service(contractSources).listTeams(organizationId, editionId);

        expect(teams[0]?.projectTitle).toBe("Newer Project");
        expect(teams[0]?.submittedAt).toBe("2026-01-05T00:00:00.000Z");
        expect(teams[0]?.score).toBe(73.5);
        expect(teams[0]?.rank).toBeNull();
    });

    it("reports null project and result fields when the team has neither", async () => {
        const { sources: contractSources } = sources({ submissions: [], results: [] });

        const teams = await service(contractSources).listTeams(organizationId, editionId);

        expect(teams[0]?.projectTitle).toBeNull();
        expect(teams[0]?.submittedAt).toBeNull();
        expect(teams[0]?.score).toBeNull();
        expect(teams[0]?.rank).toBeNull();
    });

    it("maps standings rows with status, pathway, exact and display scores, links, and awards", async () => {
        const { sources: contractSources } = sources({
            team: { ...team(), status: "disqualified" },
            results: [
                result(3, {
                    averageScore: 87.4567,
                    displayScore: 91.2,
                    rank: 1,
                }),
            ],
            published: publishedResults(),
        });

        const rows = await service(contractSources).listStandings(organizationId, editionId);

        expect(rows).toHaveLength(1);
        expect(rows[0]).toEqual({
            teamId,
            teamName: "Fixture Team",
            status: "disqualified",
            pathway: "Open",
            rank: 1,
            averageScore: 87.4567,
            displayScore: 91.2,
            awards: ["Best Overall"],
            projectTitle: "Fixture Project",
            demoUrl: "https://example.test/demo",
            repositoryUrl: "https://example.test/repo",
            submitted: true,
        });
    });

    it("falls back to the latest submission and leaves awards empty without published results", async () => {
        const { sources: contractSources } = sources({
            submissions: [
                submission("draft", {
                    id: "88888888-8888-4888-8888-888888888888",
                    title: "Draft Project",
                    submittedAt: null,
                }),
            ],
            results: [],
            published: null,
        });

        const rows = await service(contractSources).listStandings(organizationId, editionId);

        expect(rows[0]?.projectTitle).toBe("Draft Project");
        expect(rows[0]?.awards).toEqual([]);
        expect(rows[0]?.submitted).toBe(false);
        expect(rows[0]?.rank).toBeNull();
        expect(rows[0]?.averageScore).toBeNull();
        expect(rows[0]?.displayScore).toBeNull();
    });

    it("orders ranked teams before unranked teams", async () => {
        const secondTeamId = "88888888-8888-4888-8888-888888888888";
        const { sources: contractSources } = sources({
            results: [
                result(3, { teamId: secondTeamId, teamName: "Second Team", rank: 2 }),
                result(3, { teamId, teamName: "Fixture Team", rank: 1 }),
            ],
        });
        const standings = service({
            ...contractSources,
            teams: {
                ...contractSources.teams,
                listEditionTeams: async () => [
                    {
                        ...team(),
                        id: secondTeamId,
                        divisionId: null,
                        name: "Second Team",
                    },
                    team(),
                ],
            },
        });
        const rows = await standings.listStandings(organizationId, editionId);

        expect(rows.map((row) => row.teamName)).toEqual(["Fixture Team", "Second Team"]);
    });

    it("delegates team status changes with the acting user and reason", async () => {
        const { sources: contractSources, overrideTeamStatus } = sources({});
        await service(contractSources).updateTeamStatus(
            auth(),
            organizationId,
            editionId,
            teamId,
            "disbanded",
            "The team left the competition.",
            "127.0.0.1",
        );

        expect(overrideTeamStatus).toHaveBeenCalledWith(
            { userId, ip: "127.0.0.1" },
            organizationId,
            teamId,
            "disbanded",
            "The team left the competition.",
        );
    });

    it("force deletes a team with its submissions through the teams contract", async () => {
        const { sources: contractSources, forceDeleteTeam } = sources({ teamSubmissions: 1 });
        await service(contractSources).deleteTeam(auth(), organizationId, editionId, teamId, null);

        expect(forceDeleteTeam).toHaveBeenCalledWith({ userId, ip: null }, organizationId, teamId);
    });

    it("rejects deleting a team from another edition", async () => {
        const { sources: contractSources, forceDeleteTeam } = sources({
            team: { ...team(), editionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" },
        });
        await expect(
            service(contractSources).deleteTeam(auth(), organizationId, editionId, teamId, null),
        ).rejects.toBeInstanceOf(NotFoundError);
        expect(forceDeleteTeam).not.toHaveBeenCalled();
    });

    it("blocks reopening after a submitted evaluation", async () => {
        const {
            sources: contractSources,
            reopenSubmission,
            removeSubmissionVotes,
        } = sources({
            results: [result(1)],
        });

        await expect(
            service(contractSources).reopenSubmission(
                auth(),
                organizationId,
                editionId,
                submissionId,
                { status: "draft" },
                null,
            ),
        ).rejects.toBeInstanceOf(ConflictError);
        expect(removeSubmissionVotes).not.toHaveBeenCalled();
        expect(reopenSubmission).not.toHaveBeenCalled();
    });

    it("blocks reopening after results are published before changing anything", async () => {
        const {
            sources: contractSources,
            reopenSubmission,
            removeSubmissionVotes,
        } = sources({ published: publishedResults() });

        await expect(
            service(contractSources).reopenSubmission(
                auth(),
                organizationId,
                editionId,
                submissionId,
                { status: "draft" },
                null,
            ),
        ).rejects.toBeInstanceOf(ConflictError);
        expect(removeSubmissionVotes).not.toHaveBeenCalled();
        expect(reopenSubmission).not.toHaveBeenCalled();
    });

    it("reopens the submission before clearing its votes", async () => {
        const {
            sources: contractSources,
            reopenSubmission,
            removeSubmissionVotes,
        } = sources({
            results: [result(0)],
        });

        await service(contractSources).reopenSubmission(
            auth(),
            organizationId,
            editionId,
            submissionId,
            { status: "changes_requested" },
            null,
        );

        expect(reopenSubmission).toHaveBeenCalledWith(
            { userId, ip: null },
            organizationId,
            submissionId,
            "changes_requested",
        );
        expect(removeSubmissionVotes).toHaveBeenCalledWith(
            { userId, ip: null },
            organizationId,
            submissionId,
        );
        expect(reopenSubmission.mock.invocationCallOrder[0]).toBeLessThan(
            removeSubmissionVotes.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY,
        );
    });

    it("refuses a submission that is neither submitted nor already reopened", async () => {
        const {
            sources: contractSources,
            reopenSubmission,
            removeSubmissionVotes,
        } = sources({
            submissions: [submission("accepted")],
            results: [result(0)],
        });

        await expect(
            service(contractSources).reopenSubmission(
                auth(),
                organizationId,
                editionId,
                submissionId,
                { status: "draft" },
                null,
            ),
        ).rejects.toBeInstanceOf(ConflictError);
        expect(reopenSubmission).not.toHaveBeenCalled();
        expect(removeSubmissionVotes).not.toHaveBeenCalled();
    });

    it("retries the vote clear after a failed clear without reopening twice", async () => {
        const {
            sources: baseSources,
            reopenSubmission,
            removeSubmissionVotes,
        } = sources({
            results: [result(0)],
        });
        let status: SubmissionStatus = "submitted";
        const contractSources: EditionAdministrationSources = {
            ...baseSources,
            submissions: {
                ...baseSources.submissions,
                getSubmission: async () => submission(status),
            },
        };
        removeSubmissionVotes.mockRejectedValueOnce(new Error("vote clear failed"));

        await expect(
            service(contractSources).reopenSubmission(
                auth(),
                organizationId,
                editionId,
                submissionId,
                { status: "draft" },
                null,
            ),
        ).rejects.toThrow("vote clear failed");
        expect(reopenSubmission).toHaveBeenCalledTimes(1);

        status = "draft";
        await service(contractSources).reopenSubmission(
            auth(),
            organizationId,
            editionId,
            submissionId,
            { status: "draft" },
            null,
        );

        expect(reopenSubmission).toHaveBeenCalledTimes(1);
        expect(removeSubmissionVotes).toHaveBeenCalledTimes(2);
    });
});

describe("EditionAdministrationService team deletion freeze", () => {
    it.each(["completed", "archived"] as const)(
        "refuses force deleting one team in a %s edition",
        async (status) => {
            const { sources: contractSources, forceDeleteTeam } = sources({
                edition: editionWithStatus(status),
            });

            await expect(
                service(contractSources).deleteTeam(
                    auth(),
                    organizationId,
                    editionId,
                    teamId,
                    null,
                ),
            ).rejects.toBeInstanceOf(ConflictError);
            expect(forceDeleteTeam).not.toHaveBeenCalled();
        },
    );

    it.each(["completed", "archived"] as const)(
        "refuses force deleting teams in bulk in a %s edition",
        async (status) => {
            const { sources: contractSources, forceDeleteTeams } = sources({
                edition: editionWithStatus(status),
            });

            await expect(
                service(contractSources).deleteTeams(
                    auth(),
                    organizationId,
                    editionId,
                    [teamId],
                    null,
                ),
            ).rejects.toBeInstanceOf(ConflictError);
            expect(forceDeleteTeams).not.toHaveBeenCalled();
        },
    );
});

describe("EditionAdministrationService.deleteEdition", () => {
    it.each(["active", "judging", "voting", "paused"] as const)(
        "refuses a %s edition before deleting anything",
        async (status) => {
            const { sources: contractSources, deleteEdition } = sources({
                edition: editionWithStatus(status),
            });

            await expect(
                service(contractSources).deleteEdition(auth(), organizationId, editionId, null),
            ).rejects.toMatchObject({ code: "conflict" });
            expect(deleteEdition).not.toHaveBeenCalled();
        },
    );

    it.each([
        "draft",
        "published",
        "registration_open",
        "registration_closed",
        "completed",
        "archived",
    ] as const)("deletes an empty %s edition", async (status) => {
        const { sources: contractSources, deleteEdition } = sources({
            edition: editionWithStatus(status),
        });

        await service(contractSources).deleteEdition(auth(), organizationId, editionId, null);
        expect(deleteEdition).toHaveBeenCalledWith(organizationId, editionId);
    });

    it("lists teams, registrations, submissions, published results, and awards in one conflict", async () => {
        const { sources: contractSources, deleteEdition } = sources({
            edition: editionWithStatus("draft"),
            teamCount: 2,
            registrationCount: 3,
            submissionCount: 1,
            published: publishedResults(),
        });

        const attempt = service(contractSources).deleteEdition(
            auth(),
            organizationId,
            editionId,
            null,
        );

        await expect(attempt).rejects.toBeInstanceOf(ConflictError);
        await expect(attempt).rejects.toThrow(
            "The edition cannot be deleted: 2 teams; 3 registrations; 1 submission; published results; 1 award.",
        );
        expect(deleteEdition).not.toHaveBeenCalled();
    });

    it("names the running phase together with the stored data", async () => {
        const { sources: contractSources, deleteEdition } = sources({
            edition: editionWithStatus("judging"),
            teamCount: 1,
        });

        await expect(
            service(contractSources).deleteEdition(auth(), organizationId, editionId, null),
        ).rejects.toThrow("The edition cannot be deleted: the edition is judging; 1 team.");
        expect(deleteEdition).not.toHaveBeenCalled();
    });

    it("deletes an empty edition and audits the removal", async () => {
        auditEntries.length = 0;
        const { sources: contractSources, deleteEdition } = sources({
            edition: editionWithStatus("draft"),
        });

        await service(contractSources).deleteEdition(
            auth(),
            organizationId,
            editionId,
            "203.0.113.10",
        );

        expect(deleteEdition).toHaveBeenCalledWith(organizationId, editionId);
        expect(auditEntries).toHaveLength(1);
        expect(auditEntries[0]).toMatchObject({
            organizationId,
            actorUserId: userId,
            action: "competition.edition.deleted",
            entityType: "competition_edition",
            entityId: editionId,
            metadata: {
                editionId,
                name: "Edition",
                slug: "edition",
                before: {
                    editionId,
                    name: "Edition",
                    slug: "edition",
                    status: "draft",
                },
            },
            ip: "203.0.113.10",
        });
    });

    it("reports a missing edition instead of deleting", async () => {
        const { sources: contractSources, deleteEdition } = sources({
            edition: editionWithStatus("draft"),
            deletionSucceeds: false,
        });

        await expect(
            service(contractSources).deleteEdition(auth(), organizationId, editionId, null),
        ).rejects.toMatchObject({ code: "not_found" });
        expect(deleteEdition).toHaveBeenCalledWith(organizationId, editionId);
    });
});
