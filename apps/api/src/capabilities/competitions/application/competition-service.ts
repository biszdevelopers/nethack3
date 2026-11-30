import type {
    CompetitionEdition,
    CompetitionEditionDetail,
    CompetitionEditionStatus,
    CompetitionSeries,
    CreateDivisionRequest,
    CreateEditionRequest,
    CreateMilestoneRequest,
    CreateSeriesRequest,
    Division,
    EditionLifecycleRequest,
    Milestone,
    OrganizerEdition,
    PublicCompetition,
    PublicCompetitionDetail,
    PublicOrganization,
    UpdateDivisionRequest,
    UpdateEditionApprovalRequest,
    UpdateEditionRequest,
    UpdateMilestoneRequest,
    UpdateSeriesRequest,
} from "@nethack/contracts";
import type { AuthContext } from "../../../authentication/types.js";
import type { Clock } from "../../../core/clock.js";
import { domainEvents } from "../../../core/domain-event.js";
import {
    ConflictError,
    isUniqueViolationError as isUniqueViolation,
    NotFoundError,
    ValidationError,
} from "../../../core/errors.js";
import type { OutboxPublisher } from "../../../core/outbox.js";
import type { AuditLogger } from "../../../infrastructure/audit/audit-logger.js";
import type {
    DatabaseConnection,
    DatabaseExecutor,
    DatabaseSession,
} from "../../../infrastructure/database/client.js";
import type { OrganizationSummary, OrganizationsContract } from "../../organizations/contracts.js";
import {
    CompetitionRules,
    isProjectShowcasePublished,
    isThemePublished,
    type EditionSchedule,
} from "../domain/competition-rules.js";
import type {
    CompetitionRepository,
    DivisionRow,
    EditionRow,
    EditionUpdateValues,
    EditionWithSeriesRow,
    MilestoneRow,
    OrganizerEditionRow,
    PublicEditionRow,
    PublicProjectRow,
    SeriesRow,
} from "../infrastructure/competition-repository.js";

const PUBLIC_EDITION_LIMIT = 100;

/**
 * Readiness that only the composition root can answer, such as whether a
 * blank-start edition has an active judging rubric. It runs inside the publish
 * transaction so the read shares the tenant context.
 */
export type PublishReadinessCheck = (
    db: DatabaseExecutor,
    organizationId: string,
    editionId: string,
) => Promise<readonly string[]>;

type MutableEditionUpdate = { -readonly [K in keyof EditionUpdateValues]: EditionUpdateValues[K] };

export interface EditionPageOptions {
    readonly limit: number;
    readonly seriesId: string | null;
    readonly before: Date | null;
    readonly beforeId: string | null;
}

export interface EditionPage {
    readonly items: readonly OrganizerEdition[];
    readonly hasMore: boolean;
}

export class CompetitionService {
    private readonly database: DatabaseConnection;
    private readonly repository: CompetitionRepository;
    private readonly events: OutboxPublisher;
    private readonly audit: AuditLogger;
    private readonly clock: Clock;
    private readonly organizations: OrganizationsContract;
    private readonly publishReadiness: PublishReadinessCheck | null;

    constructor(
        database: DatabaseConnection,
        repository: CompetitionRepository,
        events: OutboxPublisher,
        audit: AuditLogger,
        clock: Clock,
        organizations: OrganizationsContract,
        publishReadiness: PublishReadinessCheck | null = null,
    ) {
        this.database = database;
        this.repository = repository;
        this.events = events;
        this.audit = audit;
        this.clock = clock;
        this.organizations = organizations;
        this.publishReadiness = publishReadiness;
    }

    async listSeries(organizationId: string): Promise<readonly CompetitionSeries[]> {
        const rows = await this.database.transaction({ organizationId }, (session) =>
            this.repository.listSeries(session.db, organizationId),
        );
        return rows.map(toSeries);
    }

    async createSeries(
        auth: AuthContext,
        organizationId: string,
        input: CreateSeriesRequest,
        ip: string | null,
    ): Promise<CompetitionSeries> {
        try {
            const row = await this.database.transaction(
                { organizationId, userId: auth.user.id },
                async (session) => {
                    const series = await this.repository.insertSeries(session, {
                        organizationId,
                        name: input.name,
                        slug: input.slug,
                        description: input.description,
                    });
                    await this.audit.record(session, {
                        organizationId,
                        actorUserId: auth.user.id,
                        action: "competition.series.created",
                        entityType: "competition_series",
                        entityId: series.id,
                        metadata: { slug: series.slug },
                        ip,
                    });
                    return series;
                },
            );
            return toSeries(row);
        } catch (error) {
            throw this.rethrowUnique(error, "That competition series slug is already in use.");
        }
    }

    async updateSeries(
        auth: AuthContext,
        organizationId: string,
        seriesId: string,
        input: UpdateSeriesRequest,
        ip: string | null,
    ): Promise<CompetitionSeries> {
        const now = this.clock.now();
        const row = await this.database.transaction(
            { organizationId, userId: auth.user.id },
            async (session) => {
                const existing = await this.repository.findSeriesById(
                    session.db,
                    organizationId,
                    seriesId,
                );
                if (existing === null) {
                    throw new NotFoundError("The competition series was not found.");
                }
                const updated = await this.repository.updateSeries(
                    session,
                    organizationId,
                    seriesId,
                    {
                        ...(input.name === undefined ? {} : { name: input.name }),
                        ...(input.description === undefined
                            ? {}
                            : { description: input.description }),
                        updatedAt: now,
                    },
                );
                if (updated === null) {
                    throw new NotFoundError("The competition series was not found.");
                }
                await this.audit.record(session, {
                    organizationId,
                    actorUserId: auth.user.id,
                    action: "competition.series.updated",
                    entityType: "competition_series",
                    entityId: seriesId,
                    metadata: {
                        fields: Object.keys(input),
                        before: { name: existing.name },
                        after: { name: updated.name },
                    },
                    ip,
                });
                return updated;
            },
        );
        return toSeries(row);
    }

    async deleteSeries(
        auth: AuthContext,
        organizationId: string,
        seriesId: string,
        ip: string | null,
    ): Promise<void> {
        await this.database.transaction(
            { organizationId, userId: auth.user.id },
            async (session) => {
                const series = await this.repository.lockSeries(session, organizationId, seriesId);
                if (series === null) {
                    throw new NotFoundError("The competition series was not found.");
                }
                const editionCount = await this.repository.countEditionsForSeries(
                    session.db,
                    organizationId,
                    seriesId,
                );
                CompetitionRules.assertSeriesIsDeletable(editionCount);
                await this.repository.deleteSeries(session, organizationId, seriesId);
                await this.audit.record(session, {
                    organizationId,
                    actorUserId: auth.user.id,
                    action: "competition.series.deleted",
                    entityType: "competition_series",
                    entityId: seriesId,
                    metadata: { slug: series.slug },
                    ip,
                });
            },
        );
    }

    /**
     * Removes an edition. The edition row is locked inside the transaction so
     * the delete waits for in-flight child inserts instead of racing them, but
     * a row committed after the caller's emptiness check is still cascaded.
     * Emptiness is the caller's guard.
     */
    async deleteEdition(organizationId: string, editionId: string): Promise<boolean> {
        return this.database.transaction({ organizationId }, async (session) => {
            const current = await this.repository.lockEdition(session, organizationId, editionId);
            if (current === null) {
                return false;
            }
            return this.repository.deleteEdition(session, organizationId, editionId);
        });
    }

    async organizerEditions(
        organizationId: string,
        options: EditionPageOptions,
    ): Promise<EditionPage> {
        return this.editionPage(organizationId, options, false);
    }

    async seriesEditions(
        organizationId: string,
        seriesId: string,
        options: Omit<EditionPageOptions, "seriesId">,
    ): Promise<EditionPage> {
        return this.editionPage(organizationId, { ...options, seriesId }, true);
    }

    async createEdition(
        auth: AuthContext,
        organizationId: string,
        seriesId: string,
        input: CreateEditionRequest,
        ip: string | null,
    ): Promise<CompetitionEdition> {
        if (input.copyFromEditionId !== null && input.isBlankStart) {
            throw new ValidationError("A blank shell cannot copy from another edition.", {
                copyFromEditionId: ["A blank shell cannot copy from another edition."],
            });
        }
        try {
            const row = await this.database.transaction(
                { organizationId, userId: auth.user.id },
                async (session) => {
                    const series = await this.repository.findSeriesById(
                        session.db,
                        organizationId,
                        seriesId,
                    );
                    if (series === null) {
                        throw new NotFoundError("The competition series was not found.");
                    }
                    const source =
                        input.copyFromEditionId === null
                            ? null
                            : await this.repository.findEdition(
                                  session.db,
                                  organizationId,
                                  input.copyFromEditionId,
                              );
                    if (input.copyFromEditionId !== null && source?.seriesId !== seriesId) {
                        throw new NotFoundError("The source edition was not found in this series.");
                    }
                    const schedule: EditionSchedule =
                        source === null
                            ? {
                                  teamMinSize: input.teamMinSize,
                                  teamMaxSize: input.teamMaxSize,
                                  registrationOpensAt: parseNullable(input.registrationOpensAt),
                                  registrationClosesAt: parseNullable(input.registrationClosesAt),
                                  startsAt: parseNullable(input.startsAt),
                                  endsAt: parseNullable(input.endsAt),
                              }
                            : {
                                  teamMinSize: source.teamMinSize,
                                  teamMaxSize: source.teamMaxSize,
                                  registrationOpensAt: source.registrationOpensAt,
                                  registrationClosesAt: source.registrationClosesAt,
                                  startsAt: source.startsAt,
                                  endsAt: source.endsAt,
                              };
                    CompetitionRules.assertEditionIsValid(schedule);

                    const edition = await this.repository.insertEdition(session, {
                        organizationId,
                        seriesId,
                        name: input.name,
                        slug: input.slug,
                        description: input.description,
                        themeName: source === null ? input.themeName : source.themeName,
                        themeDescription:
                            source === null ? input.themeDescription : source.themeDescription,
                        contactEmail: source === null ? input.contactEmail : source.contactEmail,
                        contactUrl: source === null ? input.contactUrl : source.contactUrl,
                        showScores: input.showScores,
                        showRanking: input.showRanking,
                        timezone: source === null ? input.timezone : source.timezone,
                        registrationOpensAt: schedule.registrationOpensAt,
                        registrationClosesAt: schedule.registrationClosesAt,
                        startsAt: schedule.startsAt,
                        endsAt: schedule.endsAt,
                        teamMinSize: schedule.teamMinSize,
                        teamMaxSize: schedule.teamMaxSize,
                        maxParticipants: input.maxParticipants,
                        rulesMarkdown: source === null ? input.rulesMarkdown : source.rulesMarkdown,
                        resultsOpenAt:
                            source === null
                                ? parseNullable(input.resultsOpenAt)
                                : source.resultsOpenAt,
                        requiresBoardApproval: input.isBlankStart || input.requiresBoardApproval,
                        isBlankStart: input.isBlankStart,
                        boardApprovedAt: null,
                        boardApprovedByUserId: null,
                    });
                    if (source !== null) {
                        const [sourceDivisions, sourceMilestones] = await Promise.all([
                            this.repository.listDivisions(session.db, organizationId, source.id),
                            this.repository.listMilestones(session.db, organizationId, source.id),
                        ]);
                        for (const division of sourceDivisions) {
                            await this.repository.insertDivision(session, {
                                organizationId,
                                editionId: edition.id,
                                name: division.name,
                                slug: division.slug,
                                description: division.description,
                                minTeamSize: division.minTeamSize,
                                maxTeamSize: division.maxTeamSize,
                            });
                        }
                        for (const milestone of sourceMilestones) {
                            await this.repository.insertMilestone(session, {
                                organizationId,
                                editionId: edition.id,
                                title: milestone.title,
                                description: milestone.description,
                                kind: milestone.kind,
                                occursAt: milestone.occursAt,
                            });
                        }
                    }
                    await this.audit.record(session, {
                        organizationId,
                        actorUserId: auth.user.id,
                        action: "competition.edition.created",
                        entityType: "competition_edition",
                        entityId: edition.id,
                        metadata: {
                            seriesId,
                            slug: edition.slug,
                            copyFromEditionId: input.copyFromEditionId,
                            isBlankStart: input.isBlankStart,
                        },
                        ip,
                    });
                    return edition;
                },
            );
            return toEdition(row);
        } catch (error) {
            throw this.rethrowUnique(error, "That competition edition slug is already in use.");
        }
    }

    async detail(organizationId: string, editionId: string): Promise<CompetitionEditionDetail> {
        const result = await this.database.transaction({ organizationId }, async (session) => {
            const [edition, divisions, milestones, registrationCount, teamCount, submissionCount] =
                await Promise.all([
                    this.repository.findEdition(session.db, organizationId, editionId),
                    this.repository.listDivisions(session.db, organizationId, editionId),
                    this.repository.listMilestones(session.db, organizationId, editionId),
                    this.repository.countRegistrations(session.db, organizationId, editionId),
                    this.repository.countTeams(session.db, organizationId, editionId),
                    this.repository.countSubmissions(session.db, organizationId, editionId),
                ]);
            return {
                edition,
                divisions,
                milestones,
                registrationCount,
                teamCount,
                submissionCount,
            };
        });
        if (result.edition === null) {
            throw new NotFoundError("The competition edition was not found.");
        }
        const organization = await this.requireOrganization(organizationId);
        return {
            ...toEdition(result.edition),
            seriesName: result.edition.seriesName,
            organizationName: organization.name,
            organizationSlug: organization.slug,
            divisions: result.divisions.map(toDivision),
            milestones: result.milestones.map(toMilestone),
            registrationCount: result.registrationCount,
            teamCount: result.teamCount,
            submissionCount: result.submissionCount,
        };
    }

    async update(
        auth: AuthContext,
        organizationId: string,
        editionId: string,
        input: UpdateEditionRequest,
        ip: string | null,
    ): Promise<CompetitionEdition> {
        const now = this.clock.now();
        const updated = await this.database.transaction(
            { organizationId, userId: auth.user.id },
            async (session) => {
                const current = await this.repository.findEdition(
                    session.db,
                    organizationId,
                    editionId,
                );
                if (current === null) {
                    throw new NotFoundError("The competition edition was not found.");
                }
                CompetitionRules.assertEditionIsValid({
                    teamMinSize: input.teamMinSize ?? current.teamMinSize,
                    teamMaxSize: input.teamMaxSize ?? current.teamMaxSize,
                    registrationOpensAt:
                        input.registrationOpensAt === undefined
                            ? current.registrationOpensAt
                            : parseNullable(input.registrationOpensAt),
                    registrationClosesAt:
                        input.registrationClosesAt === undefined
                            ? current.registrationClosesAt
                            : parseNullable(input.registrationClosesAt),
                    startsAt:
                        input.startsAt === undefined
                            ? current.startsAt
                            : parseNullable(input.startsAt),
                    endsAt:
                        input.endsAt === undefined ? current.endsAt : parseNullable(input.endsAt),
                    resultsOpenAt:
                        input.resultsOpenAt === undefined
                            ? current.resultsOpenAt
                            : parseNullable(input.resultsOpenAt),
                });

                const values: MutableEditionUpdate = { updatedAt: now };
                if (input.name !== undefined) {
                    values.name = input.name;
                }
                if (input.description !== undefined) {
                    values.description = input.description;
                }
                if (input.themeName !== undefined) {
                    values.themeName = input.themeName;
                }
                if (input.themeDescription !== undefined) {
                    values.themeDescription = input.themeDescription;
                }
                if (input.contactEmail !== undefined) {
                    values.contactEmail = input.contactEmail;
                }
                if (input.contactUrl !== undefined) {
                    values.contactUrl = input.contactUrl;
                }
                if (input.showScores !== undefined) {
                    values.showScores = input.showScores;
                }
                if (input.showRanking !== undefined) {
                    values.showRanking = input.showRanking;
                }
                if (input.requiresBoardApproval !== undefined) {
                    values.requiresBoardApproval = input.requiresBoardApproval;
                }
                if (input.timezone !== undefined) {
                    values.timezone = input.timezone;
                }
                if (input.teamMinSize !== undefined) {
                    values.teamMinSize = input.teamMinSize;
                }
                if (input.teamMaxSize !== undefined) {
                    values.teamMaxSize = input.teamMaxSize;
                }
                if (input.maxParticipants !== undefined) {
                    values.maxParticipants = input.maxParticipants;
                }
                if (input.rulesMarkdown !== undefined) {
                    values.rulesMarkdown = input.rulesMarkdown;
                }
                if (input.resultsOpenAt !== undefined) {
                    values.resultsOpenAt = parseNullable(input.resultsOpenAt);
                }
                if (input.registrationOpensAt !== undefined) {
                    values.registrationOpensAt = parseNullable(input.registrationOpensAt);
                }
                if (input.registrationClosesAt !== undefined) {
                    values.registrationClosesAt = parseNullable(input.registrationClosesAt);
                }
                if (input.startsAt !== undefined) {
                    values.startsAt = parseNullable(input.startsAt);
                }
                if (input.endsAt !== undefined) {
                    values.endsAt = parseNullable(input.endsAt);
                }
                if (input.status !== undefined) {
                    CompetitionRules.assertTransition(current.status, input.status);
                    if (input.status === "published") {
                        CompetitionRules.assertActivationReady(
                            {
                                isBlankStart: current.isBlankStart,
                                requiresBoardApproval:
                                    input.requiresBoardApproval ?? current.requiresBoardApproval,
                                themeName:
                                    input.themeName === undefined
                                        ? current.themeName
                                        : input.themeName,
                                startsAt:
                                    input.startsAt === undefined
                                        ? current.startsAt
                                        : parseNullable(input.startsAt),
                                endsAt:
                                    input.endsAt === undefined
                                        ? current.endsAt
                                        : parseNullable(input.endsAt),
                                boardApprovedAt: current.boardApprovedAt,
                            },
                            await this.readinessBlockers(
                                session.db,
                                organizationId,
                                editionId,
                                current.isBlankStart,
                            ),
                        );
                        values.publishedAt = now;
                    }
                    values.status = input.status;
                }

                const row = await this.repository.updateEdition(
                    session,
                    organizationId,
                    editionId,
                    values,
                );
                if (row === null) {
                    throw new NotFoundError("The competition edition was not found.");
                }
                await this.audit.record(session, {
                    organizationId,
                    actorUserId: auth.user.id,
                    action: "competition.edition.updated",
                    entityType: "competition_edition",
                    entityId: editionId,
                    metadata: {
                        fields: Object.keys(input),
                        before: editionAuditSnapshot(current),
                        after: editionAuditSnapshot(row),
                    },
                    ip,
                });
                if (input.status === "published") {
                    await this.publishEvent(session, organizationId, auth.user.id, row);
                }
                return (
                    (await this.repository.findEdition(session.db, organizationId, editionId)) ??
                    row
                );
            },
        );
        return toEdition(updated);
    }

    /**
     * Results publication freeze: one direct status write to `completed`,
     * bypassing the normal transition table because publication is the
     * organizer's explicit freeze action. Returns the status to restore on
     * unpublish.
     */
    async freezeForResults(
        session: DatabaseSession,
        organizationId: string,
        editionId: string,
    ): Promise<CompetitionEditionStatus> {
        const current = await this.repository.findEdition(session.db, organizationId, editionId);
        if (current === null) {
            throw new NotFoundError("The competition edition was not found.");
        }
        if (current.status === "completed") {
            return current.status;
        }
        const row = await this.repository.updateEdition(session, organizationId, editionId, {
            status: "completed",
            updatedAt: this.clock.now(),
        });
        if (row === null) {
            throw new NotFoundError("The competition edition was not found.");
        }
        return current.status;
    }

    async restoreEditionStatus(
        session: DatabaseSession,
        organizationId: string,
        editionId: string,
        status: CompetitionEditionStatus,
    ): Promise<void> {
        const row = await this.repository.updateEdition(session, organizationId, editionId, {
            status,
            updatedAt: this.clock.now(),
        });
        if (row === null) {
            throw new NotFoundError("The competition edition was not found.");
        }
    }

    async setBoardApproval(
        auth: AuthContext,
        organizationId: string,
        editionId: string,
        input: UpdateEditionApprovalRequest,
        ip: string | null,
    ): Promise<CompetitionEdition> {
        const now = this.clock.now();
        const updated = await this.database.transaction(
            { organizationId, userId: auth.user.id },
            async (session) => {
                const current = await this.repository.lockEdition(
                    session,
                    organizationId,
                    editionId,
                );
                if (current === null) {
                    throw new NotFoundError("The competition edition was not found.");
                }
                if (!input.approved) {
                    CompetitionRules.assertBoardApprovalRevocable(current.status);
                }
                await this.repository.updateEdition(session, organizationId, editionId, {
                    boardApprovedAt: input.approved ? now : null,
                    boardApprovedByUserId: input.approved ? auth.user.id : null,
                    updatedAt: now,
                });
                await this.audit.record(session, {
                    organizationId,
                    actorUserId: auth.user.id,
                    action: input.approved
                        ? "competition.edition.approved"
                        : "competition.edition.approval_revoked",
                    entityType: "competition_edition",
                    entityId: editionId,
                    metadata: {
                        approved: input.approved,
                        before: { approved: current.boardApprovedAt !== null },
                        after: { approved: input.approved },
                    },
                    ip,
                });
                const row = await this.repository.findEdition(
                    session.db,
                    organizationId,
                    editionId,
                );
                if (row === null) {
                    throw new NotFoundError("The competition edition was not found.");
                }
                return row;
            },
        );
        return toEdition(updated);
    }

    async publish(
        auth: AuthContext,
        organizationId: string,
        editionId: string,
        ip: string | null,
    ): Promise<CompetitionEdition> {
        const now = this.clock.now();
        const published = await this.database.transaction(
            { organizationId, userId: auth.user.id },
            async (session) => {
                const current = await this.repository.lockEdition(
                    session,
                    organizationId,
                    editionId,
                );
                if (current === null) {
                    throw new NotFoundError("The competition edition was not found.");
                }
                CompetitionRules.assertPublishable(current.status);
                CompetitionRules.assertActivationReady(
                    current,
                    await this.readinessBlockers(
                        session.db,
                        organizationId,
                        editionId,
                        current.isBlankStart,
                    ),
                );
                const row = await this.repository.updateEdition(
                    session,
                    organizationId,
                    editionId,
                    {
                        status: "published",
                        publishedAt: now,
                        updatedAt: now,
                    },
                );
                if (row === null) {
                    throw new NotFoundError("The competition edition was not found.");
                }
                await this.audit.record(session, {
                    organizationId,
                    actorUserId: auth.user.id,
                    action: "competition.edition.published",
                    entityType: "competition_edition",
                    entityId: editionId,
                    metadata: { slug: row.slug },
                    ip,
                });
                await this.publishEvent(session, organizationId, auth.user.id, row);
                return (
                    (await this.repository.findEdition(session.db, organizationId, editionId)) ??
                    row
                );
            },
        );
        return toEdition(published);
    }

    async lifecycle(
        auth: AuthContext,
        organizationId: string,
        editionId: string,
        input: EditionLifecycleRequest,
        ip: string | null,
    ): Promise<CompetitionEdition> {
        if (input.action === "reset" && input.confirm !== true) {
            throw new ValidationError("Resetting an edition requires explicit confirmation.", {
                confirm: ["Resetting an edition requires explicit confirmation."],
            });
        }
        const now = this.clock.now();
        const updated = await this.database.transaction(
            { organizationId, userId: auth.user.id },
            async (session) => {
                const current = await this.repository.findEdition(
                    session.db,
                    organizationId,
                    editionId,
                );
                if (current === null) {
                    throw new NotFoundError("The competition edition was not found.");
                }
                const transition = CompetitionRules.resolveLifecycle(
                    input.action,
                    current.status,
                    current.statusBeforePause,
                );
                const row = await this.repository.updateEdition(
                    session,
                    organizationId,
                    editionId,
                    {
                        status: transition.status,
                        statusBeforePause: transition.statusBeforePause,
                        updatedAt: now,
                    },
                );
                if (row === null) {
                    throw new NotFoundError("The competition edition was not found.");
                }
                await this.audit.record(session, {
                    organizationId,
                    actorUserId: auth.user.id,
                    action: "competition.edition.lifecycle",
                    entityType: "competition_edition",
                    entityId: editionId,
                    metadata: {
                        action: input.action,
                        previousStatus: current.status,
                        nextStatus: transition.status,
                        before: {
                            status: current.status,
                            statusBeforePause: current.statusBeforePause,
                        },
                        after: {
                            status: transition.status,
                            statusBeforePause: transition.statusBeforePause,
                        },
                    },
                    ip,
                });
                return row;
            },
        );
        return toEdition(updated);
    }

    async divisions(organizationId: string, editionId: string): Promise<readonly Division[]> {
        const rows = await this.database.transaction({ organizationId }, async (session) => {
            const edition = await this.repository.findEdition(
                session.db,
                organizationId,
                editionId,
            );
            if (edition === null) {
                throw new NotFoundError("The competition edition was not found.");
            }
            return this.repository.listDivisions(session.db, organizationId, editionId);
        });
        return rows.map(toDivision);
    }

    async createDivision(
        auth: AuthContext,
        organizationId: string,
        editionId: string,
        input: CreateDivisionRequest,
        ip: string | null,
    ): Promise<Division> {
        CompetitionRules.assertDivisionTeamSizes(input.minTeamSize, input.maxTeamSize);
        try {
            const row = await this.database.transaction(
                { organizationId, userId: auth.user.id },
                async (session) => {
                    const edition = await this.repository.findEdition(
                        session.db,
                        organizationId,
                        editionId,
                    );
                    if (edition === null) {
                        throw new NotFoundError("The competition edition was not found.");
                    }
                    const division = await this.repository.insertDivision(session, {
                        organizationId,
                        editionId,
                        name: input.name,
                        slug: input.slug,
                        description: input.description,
                        minTeamSize: input.minTeamSize,
                        maxTeamSize: input.maxTeamSize,
                    });
                    await this.audit.record(session, {
                        organizationId,
                        actorUserId: auth.user.id,
                        action: "competition.division.created",
                        entityType: "division",
                        entityId: division.id,
                        metadata: { editionId, slug: division.slug },
                        ip,
                    });
                    return division;
                },
            );
            return toDivision(row);
        } catch (error) {
            throw this.rethrowUnique(
                error,
                "That division slug is already in use for this edition.",
            );
        }
    }

    async updateDivision(
        auth: AuthContext,
        organizationId: string,
        editionId: string,
        divisionId: string,
        input: UpdateDivisionRequest,
        ip: string | null,
    ): Promise<Division> {
        const row = await this.database.transaction(
            { organizationId, userId: auth.user.id },
            async (session) => {
                const edition = await this.repository.findEdition(
                    session.db,
                    organizationId,
                    editionId,
                );
                if (edition === null) {
                    throw new NotFoundError("The competition edition was not found.");
                }
                const current = await this.repository.findDivisionForEdition(
                    session.db,
                    organizationId,
                    editionId,
                    divisionId,
                );
                if (current === null) {
                    throw new NotFoundError("The division was not found.");
                }
                CompetitionRules.assertDivisionTeamSizes(
                    input.minTeamSize === undefined ? current.minTeamSize : input.minTeamSize,
                    input.maxTeamSize === undefined ? current.maxTeamSize : input.maxTeamSize,
                );
                const updated = await this.repository.updateDivision(
                    session,
                    organizationId,
                    editionId,
                    divisionId,
                    {
                        ...(input.name === undefined ? {} : { name: input.name }),
                        ...(input.description === undefined
                            ? {}
                            : { description: input.description }),
                        ...(input.minTeamSize === undefined
                            ? {}
                            : { minTeamSize: input.minTeamSize }),
                        ...(input.maxTeamSize === undefined
                            ? {}
                            : { maxTeamSize: input.maxTeamSize }),
                    },
                );
                if (updated === null) {
                    throw new NotFoundError("The division was not found.");
                }
                await this.audit.record(session, {
                    organizationId,
                    actorUserId: auth.user.id,
                    action: "competition.division.updated",
                    entityType: "division",
                    entityId: divisionId,
                    metadata: { editionId, fields: Object.keys(input) },
                    ip,
                });
                return updated;
            },
        );
        return toDivision(row);
    }

    async deleteDivision(
        auth: AuthContext,
        organizationId: string,
        editionId: string,
        divisionId: string,
        ip: string | null,
    ): Promise<void> {
        await this.database.transaction(
            { organizationId, userId: auth.user.id },
            async (session) => {
                const edition = await this.repository.findEdition(
                    session.db,
                    organizationId,
                    editionId,
                );
                if (edition === null) {
                    throw new NotFoundError("The competition edition was not found.");
                }
                const division = await this.repository.lockDivisionForEdition(
                    session,
                    organizationId,
                    editionId,
                    divisionId,
                );
                if (division === null) {
                    throw new NotFoundError("The division was not found.");
                }
                const [registrationCount, teamCount] = await Promise.all([
                    this.repository.countDivisionRegistrations(
                        session.db,
                        organizationId,
                        divisionId,
                    ),
                    this.repository.countDivisionTeams(session.db, organizationId, divisionId),
                ]);
                CompetitionRules.assertDivisionIsDeletable(registrationCount, teamCount);
                await this.repository.deleteDivision(
                    session,
                    organizationId,
                    editionId,
                    divisionId,
                );
                await this.audit.record(session, {
                    organizationId,
                    actorUserId: auth.user.id,
                    action: "competition.division.deleted",
                    entityType: "division",
                    entityId: divisionId,
                    metadata: { editionId, slug: division.slug },
                    ip,
                });
            },
        );
    }

    async milestones(organizationId: string, editionId: string): Promise<readonly Milestone[]> {
        const rows = await this.database.transaction({ organizationId }, async (session) => {
            const edition = await this.repository.findEdition(
                session.db,
                organizationId,
                editionId,
            );
            if (edition === null) {
                throw new NotFoundError("The competition edition was not found.");
            }
            return this.repository.listMilestones(session.db, organizationId, editionId);
        });
        return rows.map(toMilestone);
    }

    async createMilestone(
        auth: AuthContext,
        organizationId: string,
        editionId: string,
        input: CreateMilestoneRequest,
        ip: string | null,
    ): Promise<Milestone> {
        const row = await this.database.transaction(
            { organizationId, userId: auth.user.id },
            async (session) => {
                const edition = await this.repository.findEdition(
                    session.db,
                    organizationId,
                    editionId,
                );
                if (edition === null) {
                    throw new NotFoundError("The competition edition was not found.");
                }
                const milestone = await this.repository.insertMilestone(session, {
                    organizationId,
                    editionId,
                    title: input.title,
                    description: input.description,
                    kind: input.kind,
                    occursAt: new Date(input.occursAt),
                });
                await this.audit.record(session, {
                    organizationId,
                    actorUserId: auth.user.id,
                    action: "competition.milestone.created",
                    entityType: "milestone",
                    entityId: milestone.id,
                    metadata: { editionId, kind: milestone.kind },
                    ip,
                });
                return milestone;
            },
        );
        return toMilestone(row);
    }

    async updateMilestone(
        auth: AuthContext,
        organizationId: string,
        editionId: string,
        milestoneId: string,
        input: UpdateMilestoneRequest,
        ip: string | null,
    ): Promise<Milestone> {
        const row = await this.database.transaction(
            { organizationId, userId: auth.user.id },
            async (session) => {
                const edition = await this.repository.findEdition(
                    session.db,
                    organizationId,
                    editionId,
                );
                if (edition === null) {
                    throw new NotFoundError("The competition edition was not found.");
                }
                const updated = await this.repository.updateMilestone(
                    session,
                    organizationId,
                    editionId,
                    milestoneId,
                    {
                        ...(input.title === undefined ? {} : { title: input.title }),
                        ...(input.description === undefined
                            ? {}
                            : { description: input.description }),
                        ...(input.kind === undefined ? {} : { kind: input.kind }),
                        ...(input.occursAt === undefined
                            ? {}
                            : { occursAt: new Date(input.occursAt) }),
                    },
                );
                if (updated === null) {
                    throw new NotFoundError("The milestone was not found.");
                }
                await this.audit.record(session, {
                    organizationId,
                    actorUserId: auth.user.id,
                    action: "competition.milestone.updated",
                    entityType: "milestone",
                    entityId: milestoneId,
                    metadata: { editionId, fields: Object.keys(input) },
                    ip,
                });
                return updated;
            },
        );
        return toMilestone(row);
    }

    async deleteMilestone(
        auth: AuthContext,
        organizationId: string,
        editionId: string,
        milestoneId: string,
        ip: string | null,
    ): Promise<void> {
        await this.database.transaction(
            { organizationId, userId: auth.user.id },
            async (session) => {
                const edition = await this.repository.findEdition(
                    session.db,
                    organizationId,
                    editionId,
                );
                if (edition === null) {
                    throw new NotFoundError("The competition edition was not found.");
                }
                const milestone = await this.repository.findMilestone(
                    session.db,
                    organizationId,
                    editionId,
                    milestoneId,
                );
                if (milestone === null) {
                    throw new NotFoundError("The milestone was not found.");
                }
                await this.repository.deleteMilestone(
                    session,
                    organizationId,
                    editionId,
                    milestoneId,
                );
                await this.audit.record(session, {
                    organizationId,
                    actorUserId: auth.user.id,
                    action: "competition.milestone.deleted",
                    entityType: "milestone",
                    entityId: milestoneId,
                    metadata: { editionId, title: milestone.title },
                    ip,
                });
            },
        );
    }

    async publicCompetitions(limit: number): Promise<readonly PublicCompetition[]> {
        const rows = await this.repository.listPublicEditions(this.database.db, {
            limit,
            organizationId: null,
        });
        const organizations = await this.organizationSummaries(
            rows.map((row) => row.organizationId),
        );
        const counts = await this.repository.countPublishedProjectsByEdition(
            this.database.db,
            rows.filter((row) => isProjectShowcasePublished(row.status)).map((row) => row.id),
        );
        return rows.flatMap((row) => {
            const organization = organizations.get(row.organizationId);
            return organization === undefined
                ? []
                : [toPublicCompetition(row, organization, counts.get(row.id) ?? 0)];
        });
    }

    async publicCompetitionDetail(slug: string): Promise<PublicCompetitionDetail> {
        const row = await this.repository.findPublicEditionBySlug(this.database.db, slug);
        if (row === null) {
            throw new NotFoundError("The competition was not found.");
        }
        const organization = await this.requireOrganization(row.organizationId);
        const projectsPublished = isProjectShowcasePublished(row.status);
        const [divisionRows, milestoneRows, projectRows, counts] = await Promise.all([
            this.repository.listDivisions(this.database.db, row.organizationId, row.id),
            this.repository.listMilestones(this.database.db, row.organizationId, row.id),
            projectsPublished
                ? this.repository.listPublicProjects(this.database.db, row.id)
                : Promise.resolve<readonly PublicProjectRow[]>([]),
            projectsPublished
                ? this.repository.countPublishedProjectsByEdition(this.database.db, [row.id])
                : Promise.resolve(new Map<string, number>()),
        ]);
        return {
            ...toPublicCompetition(row, organization, counts.get(row.id) ?? 0),
            rulesMarkdown: row.rulesMarkdown,
            divisions: divisionRows.map((division) => ({
                id: division.id,
                name: division.name,
                slug: division.slug,
                description: division.description,
            })),
            milestones: milestoneRows.map((milestone) => ({
                id: milestone.id,
                title: milestone.title,
                description: milestone.description,
                kind: milestone.kind,
                occursAt: milestone.occursAt.toISOString(),
            })),
            projects: projectRows.map((project) => ({
                id: project.id,
                title: project.title,
                slug: project.slug,
                summary: project.summary,
                teamName: project.teamName,
                publishedAt: nullableIso(project.publishedAt),
            })),
        };
    }

    async publicOrganization(slug: string): Promise<PublicOrganization> {
        const organization = await this.repository.findOrganizationBySlug(this.database.db, slug);
        if (organization === null) {
            throw new NotFoundError("The organization was not found.");
        }
        const [summary, showcaseEnabled] = await Promise.all([
            this.organizations.getSummary(organization.id),
            this.organizations.isPublicShowcaseEnabled(organization.id),
        ]);
        if (summary === null || !showcaseEnabled) {
            throw new NotFoundError("The organization was not found.");
        }
        const rows = await this.repository.listPublicEditions(this.database.db, {
            limit: PUBLIC_EDITION_LIMIT,
            organizationId: organization.id,
        });
        const counts = await this.repository.countPublishedProjectsByEdition(
            this.database.db,
            rows.filter((row) => isProjectShowcasePublished(row.status)).map((row) => row.id),
        );
        return {
            id: summary.id,
            name: summary.name,
            slug: summary.slug,
            description: summary.description,
            websiteUrl: summary.websiteUrl,
            competitions: rows.map((row) =>
                toPublicCompetition(row, summary, counts.get(row.id) ?? 0),
            ),
        };
    }

    private async editionPage(
        organizationId: string,
        options: EditionPageOptions,
        verifySeries: boolean,
    ): Promise<EditionPage> {
        const result = await this.database.transaction({ organizationId }, async (session) => {
            if (verifySeries && options.seriesId !== null) {
                const series = await this.repository.findSeriesById(
                    session.db,
                    organizationId,
                    options.seriesId,
                );
                if (series === null) {
                    throw new NotFoundError("The competition series was not found.");
                }
            }
            const rows = await this.repository.listEditionsPage(session.db, organizationId, {
                limit: options.limit + 1,
                seriesId: options.seriesId,
                before: options.before,
                beforeId: options.beforeId,
            });
            const visible = rows.slice(0, options.limit);
            const editionIds = visible.map((row) => row.id);
            const [registrationCounts, teamCounts] = await Promise.all([
                this.repository.countRegistrationsByEdition(session.db, organizationId, editionIds),
                this.repository.countTeamsByEdition(session.db, organizationId, editionIds),
            ]);
            return {
                visible,
                hasMore: rows.length > options.limit,
                registrationCounts,
                teamCounts,
            };
        });
        return {
            items: result.visible.map((row) =>
                toOrganizerEdition(
                    row,
                    result.registrationCounts.get(row.id) ?? 0,
                    result.teamCounts.get(row.id) ?? 0,
                ),
            ),
            hasMore: result.hasMore,
        };
    }

    /**
     * Blank-start editions must prove every activation prerequisite, including
     * the judging rubric owned by another capability. The composition root
     * injects that check so competitions never imports judging.
     */
    private async readinessBlockers(
        db: DatabaseExecutor,
        organizationId: string,
        editionId: string,
        isBlankStart: boolean,
    ): Promise<readonly string[]> {
        if (!isBlankStart || this.publishReadiness === null) {
            return [];
        }
        return this.publishReadiness(db, organizationId, editionId);
    }

    private async publishEvent(
        session: DatabaseSession,
        organizationId: string,
        actorUserId: string,
        edition: EditionRow,
    ): Promise<void> {
        await this.events.publish(session, {
            type: domainEvents.competitionPublished,
            organizationId,
            aggregateType: "competition_edition",
            aggregateId: edition.id,
            payload: {
                editionId: edition.id,
                organizationId,
                actorUserId,
                name: edition.name,
                slug: edition.slug,
                publishedAt: (edition.publishedAt ?? this.clock.now()).toISOString(),
            },
        });
    }

    private async organizationSummaries(
        organizationIds: readonly string[],
    ): Promise<Map<string, OrganizationSummary>> {
        const unique = [...new Set(organizationIds)];
        const summaries = new Map<string, OrganizationSummary>();
        await Promise.all(
            unique.map(async (organizationId) => {
                const summary = await this.organizations.getSummary(organizationId);
                if (summary !== null) {
                    summaries.set(organizationId, summary);
                }
            }),
        );
        return summaries;
    }

    private async requireOrganization(organizationId: string): Promise<OrganizationSummary> {
        const organization = await this.organizations.getSummary(organizationId);
        if (organization === null) {
            throw new NotFoundError("The organization was not found.");
        }
        return organization;
    }

    private rethrowUnique(error: unknown, message: string): unknown {
        return isUniqueViolation(error) ? new ConflictError(message) : error;
    }
}

function editionAuditSnapshot(row: EditionRow): Record<string, unknown> {
    return {
        name: row.name,
        showScores: row.showScores,
        showRanking: row.showRanking,
        requiresBoardApproval: row.requiresBoardApproval,
        teamMinSize: row.teamMinSize,
        teamMaxSize: row.teamMaxSize,
        maxParticipants: row.maxParticipants,
        status: row.status,
    };
}

function toSeries(row: SeriesRow): CompetitionSeries {
    return {
        id: row.id,
        organizationId: row.organizationId,
        name: row.name,
        slug: row.slug,
        description: row.description,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
    };
}

function toEdition(
    row: EditionWithSeriesRow | OrganizerEditionRow | EditionRow,
): CompetitionEdition {
    return {
        id: row.id,
        organizationId: row.organizationId,
        seriesId: row.seriesId,
        name: row.name,
        slug: row.slug,
        description: row.description,
        themeName: row.themeName,
        themeDescription: row.themeDescription,
        contactEmail: row.contactEmail,
        contactUrl: row.contactUrl,
        showScores: row.showScores,
        showRanking: row.showRanking,
        requiresBoardApproval: row.requiresBoardApproval,
        isBlankStart: row.isBlankStart,
        boardApprovedAt: nullableIso(row.boardApprovedAt),
        boardApprovedByName:
            "boardApprovedByName" in row ? (row.boardApprovedByName ?? null) : null,
        status: row.status,
        statusBeforePause: row.statusBeforePause,
        timezone: row.timezone,
        registrationOpensAt: nullableIso(row.registrationOpensAt),
        registrationClosesAt: nullableIso(row.registrationClosesAt),
        startsAt: nullableIso(row.startsAt),
        endsAt: nullableIso(row.endsAt),
        teamMinSize: row.teamMinSize,
        teamMaxSize: row.teamMaxSize,
        maxParticipants: row.maxParticipants,
        rulesMarkdown: row.rulesMarkdown,
        resultsOpenAt: nullableIso(row.resultsOpenAt),
        publishedAt: nullableIso(row.publishedAt),
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
    };
}

function toOrganizerEdition(
    row: EditionWithSeriesRow,
    registrationCount: number,
    teamCount: number,
): OrganizerEdition {
    return {
        ...toEdition(row),
        seriesName: row.seriesName,
        registrationCount,
        teamCount,
    };
}

function toDivision(row: DivisionRow): Division {
    return {
        id: row.id,
        organizationId: row.organizationId,
        editionId: row.editionId,
        name: row.name,
        slug: row.slug,
        description: row.description,
        minTeamSize: row.minTeamSize,
        maxTeamSize: row.maxTeamSize,
        createdAt: row.createdAt.toISOString(),
    };
}

function toMilestone(row: MilestoneRow): Milestone {
    return {
        id: row.id,
        organizationId: row.organizationId,
        editionId: row.editionId,
        title: row.title,
        description: row.description,
        kind: row.kind,
        occursAt: row.occursAt.toISOString(),
        createdAt: row.createdAt.toISOString(),
    };
}

function toPublicCompetition(
    row: PublicEditionRow,
    organization: OrganizationSummary,
    publishedProjectCount: number,
): PublicCompetition {
    const themeIsPublished = isThemePublished(row.status);
    return {
        editionId: row.id,
        name: row.name,
        slug: row.slug,
        description: row.description,
        themeName: themeIsPublished ? row.themeName : null,
        themeDescription: themeIsPublished ? row.themeDescription : null,
        contactEmail: row.contactEmail,
        contactUrl: row.contactUrl,
        showScores: row.showScores,
        showRanking: row.showRanking,
        status: row.status,
        organizationName: organization.name,
        organizationSlug: organization.slug,
        seriesName: row.seriesName,
        startsAt: nullableIso(row.startsAt),
        endsAt: nullableIso(row.endsAt),
        registrationClosesAt: nullableIso(row.registrationClosesAt),
        resultsOpenAt: nullableIso(row.resultsOpenAt),
        teamMinSize: row.teamMinSize,
        teamMaxSize: row.teamMaxSize,
        publishedProjectCount: isProjectShowcasePublished(row.status) ? publishedProjectCount : 0,
    };
}

function parseNullable(value: string | null): Date | null {
    return value === null ? null : new Date(value);
}

function nullableIso(value: Date | null): string | null {
    return value === null ? null : value.toISOString();
}
