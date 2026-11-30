import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import {
    teamStatusSchema,
    type AdministrationTeam,
    type AdministrationTeamSubmission,
    type TeamStatus,
} from "@nethack/contracts";
import {
    Alert,
    AlertDialog,
    Badge,
    Button,
    Card,
    Checkbox,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    EmptyState,
    Field,
    LoadingBlock,
    PageHeader,
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
    Textarea,
    useToast,
} from "@nethack/ui";
import { useActiveMembership } from "../application/session.js";
import { formatDateTime } from "../lib/format.js";
import { useOrganizerEditions } from "../capabilities/competitions/hooks.js";
import {
    useAdministrationTeams,
    useDeleteAdministrationTeam,
    useDeleteAdministrationTeams,
    useReopenAdministrationSubmission,
    useUpdateAdministrationTeamStatus,
} from "../capabilities/administration/hooks.js";
import { EditionSelect } from "../capabilities/shared/edition-select.js";
import { describeError } from "../capabilities/shared/errors.js";
import { RequestError } from "../capabilities/shared/states.jsx";
import { humanizeToken } from "../capabilities/shared/format.js";
import {
    TEAM_STATUS_OPTIONS,
    isInactiveTeamStatus,
    teamStatusLabel,
} from "../capabilities/teams/status.js";

interface PendingReopen {
    readonly team: AdministrationTeam;
    readonly submission: AdministrationTeamSubmission;
}

interface PendingStatus {
    readonly team: AdministrationTeam;
    readonly status: TeamStatus;
}

export function AdminTeamsPage(): ReactNode {
    const { session, membership } = useActiveMembership();
    const organizationId = membership?.organizationId ?? null;
    const canManage = membership?.role === "owner" || membership?.role === "organizer";
    const { toast } = useToast();

    const organizerEditions = useOrganizerEditions(organizationId, canManage);
    const [selectedEditionId, setSelectedEditionId] = useState("");
    const editionId =
        selectedEditionId === "" ? (organizerEditions.editions[0]?.id ?? "") : selectedEditionId;

    const teams = useAdministrationTeams(organizationId, editionId, canManage);
    const updateStatus = useUpdateAdministrationTeamStatus(organizationId, editionId);
    const deleteTeam = useDeleteAdministrationTeam(organizationId, editionId);
    const deleteTeams = useDeleteAdministrationTeams(organizationId, editionId);
    const reopenSubmission = useReopenAdministrationSubmission(organizationId, editionId);

    const [pendingDelete, setPendingDelete] = useState<AdministrationTeam | null>(null);
    const [pendingBulkDelete, setPendingBulkDelete] = useState<readonly string[] | null>(null);
    const [selectedTeamIds, setSelectedTeamIds] = useState<readonly string[]>([]);
    const [pendingReopen, setPendingReopen] = useState<PendingReopen | null>(null);
    const [pendingStatus, setPendingStatus] = useState<PendingStatus | null>(null);
    const [reasonDraft, setReasonDraft] = useState("");
    const [reasonError, setReasonError] = useState<string | null>(null);

    if (session.isPending) {
        return <LoadingBlock rows={4} label="Loading teams" />;
    }
    if (session.isError) {
        return <RequestError error={session.error} onRetry={() => void session.refetch()} />;
    }
    if (organizationId === null) {
        return (
            <div className="flex flex-col gap-6">
                <PageHeader
                    title="Teams"
                    description="Edition teams, membership, status, and submissions."
                />
                <EmptyState
                    title="No active organization"
                    description="Select an organization to administer its teams."
                />
            </div>
        );
    }
    if (!canManage) {
        return (
            <div className="flex flex-col gap-6">
                <PageHeader
                    title="Teams"
                    description="Edition teams, membership, status, and submissions."
                />
                <Alert tone="warning" title="Organizer access required">
                    Only an owner or organizer of{" "}
                    {membership?.organizationName ?? "this organization"} can administer teams.
                </Alert>
            </div>
        );
    }

    const items = teams.data?.items ?? [];

    const changeStatus = (team: AdministrationTeam, value: string): void => {
        const parsed = teamStatusSchema.safeParse(value);
        if (!parsed.success) {
            return;
        }
        if (isInactiveTeamStatus(parsed.data)) {
            setReasonDraft("");
            setReasonError(null);
            setPendingStatus({ team, status: parsed.data });
            return;
        }
        updateStatus.mutate(
            { teamId: team.id, status: parsed.data, reason: "" },
            {
                onSuccess: () =>
                    toast({
                        title: "Team status updated",
                        description: `${team.name} is now ${teamStatusLabel(parsed.data)}.`,
                        tone: "success",
                    }),
                onError: (error) =>
                    toast({
                        title: "Could not update the team status",
                        description: describeError(error),
                        tone: "critical",
                    }),
            },
        );
    };

    const applyPendingStatus = async (): Promise<void> => {
        if (pendingStatus === null) {
            return;
        }
        const reason = reasonDraft.trim();
        if (reason.length < 5) {
            setReasonError("Enter a reason of at least 5 characters.");
            return;
        }
        if (reason.length > 500) {
            setReasonError("Keep the reason under 500 characters.");
            return;
        }
        try {
            await updateStatus.mutateAsync({
                teamId: pendingStatus.team.id,
                status: pendingStatus.status,
                reason,
            });
            toast({
                title: "Team status updated",
                description: `${pendingStatus.team.name} is now ${teamStatusLabel(pendingStatus.status)}.`,
                tone: "success",
            });
            setPendingStatus(null);
            setReasonDraft("");
            setReasonError(null);
        } catch (error) {
            setReasonError(describeError(error));
        }
    };

    const onDelete = async (): Promise<void> => {
        if (pendingDelete === null) {
            return;
        }
        try {
            await deleteTeam.mutateAsync(pendingDelete.id);
            toast({ title: "Team deleted", description: pendingDelete.name, tone: "success" });
            setPendingDelete(null);
        } catch (error) {
            toast({
                title: "Could not delete the team",
                description: describeError(error),
                tone: "critical",
            });
        }
    };

    const onBulkDelete = async (): Promise<void> => {
        if (pendingBulkDelete === null) {
            return;
        }
        try {
            await deleteTeams.mutateAsync(pendingBulkDelete);
            toast({
                title: "Teams deleted",
                description: `${String(pendingBulkDelete.length)} teams removed.`,
                tone: "success",
            });
            setPendingBulkDelete(null);
            setSelectedTeamIds([]);
        } catch (error) {
            toast({
                title: "Could not delete the teams",
                description: describeError(error),
                tone: "critical",
            });
        }
    };

    const onReopen = async (): Promise<void> => {
        if (pendingReopen === null) {
            return;
        }
        try {
            await reopenSubmission.mutateAsync({
                submissionId: pendingReopen.submission.id,
                body: { status: "draft" },
            });
            toast({
                title: "Submission reopened",
                description: `${pendingReopen.team.name} can edit and resubmit.`,
                tone: "success",
            });
            setPendingReopen(null);
        } catch (error) {
            toast({
                title: "Could not reopen the submission",
                description: describeError(error),
                tone: "critical",
            });
        }
    };

    return (
        <div className="flex flex-col gap-6">
            <PageHeader
                title="Teams"
                description={`Teams in ${membership.organizationName}, with track, status, score, project, and submissions.`}
                actions={
                    <Button asChild variant="outline" size="sm">
                        <Link to="/admin">Back to administration</Link>
                    </Button>
                }
            />

            {organizerEditions.query.isPending ? (
                <LoadingBlock rows={2} label="Loading editions" />
            ) : organizerEditions.query.isError ? (
                <RequestError
                    error={organizerEditions.query.error}
                    onRetry={() => void organizerEditions.query.refetch()}
                />
            ) : organizerEditions.editions.length === 0 ? (
                <EmptyState
                    title="No editions"
                    description="Create a competition edition before administering teams."
                />
            ) : (
                <>
                    <Card className="max-w-md">
                        <div className="p-4">
                            <EditionSelect
                                editions={organizerEditions.editions}
                                value={editionId}
                                onValueChange={setSelectedEditionId}
                            />
                        </div>
                    </Card>
                    <p className="text-xs text-ink-muted">
                        Status overrides are audited. A disbanded team is final; other statuses can
                        be corrected by an organizer.
                    </p>

                    {editionId === "" ? (
                        <EmptyState
                            title="No edition selected"
                            description="Choose a competition edition to list its teams."
                        />
                    ) : teams.isPending ? (
                        <LoadingBlock rows={5} label="Loading teams" />
                    ) : teams.isError ? (
                        <RequestError error={teams.error} onRetry={() => void teams.refetch()} />
                    ) : items.length === 0 ? (
                        <EmptyState
                            title="No teams"
                            description="Teams appear here when participants create them in this edition."
                        />
                    ) : (
                        <Card>
                            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line p-3">
                                <p className="text-xs text-ink-muted">
                                    {selectedTeamIds.length === 0
                                        ? "Select teams to delete several at once."
                                        : `${String(selectedTeamIds.length)} selected`}
                                </p>
                                <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    disabled={selectedTeamIds.length === 0 || deleteTeams.isPending}
                                    onClick={() => setPendingBulkDelete([...selectedTeamIds])}
                                >
                                    Delete selected
                                </Button>
                            </div>
                            <Table>
                                <TableHeader>
                                    <TableRow>
                                        <TableHead className="w-10">
                                            <Checkbox
                                                aria-label="Select all teams"
                                                checked={
                                                    selectedTeamIds.length === items.length
                                                        ? true
                                                        : selectedTeamIds.length > 0
                                                          ? "indeterminate"
                                                          : false
                                                }
                                                onCheckedChange={(checked) =>
                                                    setSelectedTeamIds(
                                                        checked === true
                                                            ? items.map((team) => team.id)
                                                            : [],
                                                    )
                                                }
                                            />
                                        </TableHead>
                                        <TableHead>Team</TableHead>
                                        <TableHead>Track</TableHead>
                                        <TableHead>Status</TableHead>
                                        <TableHead>Score</TableHead>
                                        <TableHead>Rank</TableHead>
                                        <TableHead>Project</TableHead>
                                        <TableHead>Submitted</TableHead>
                                        <TableHead className="text-right">Actions</TableHead>
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {items.map((team) => {
                                        const latestSubmission = team.submissions[0];
                                        const selected = selectedTeamIds.includes(team.id);
                                        return (
                                            <TableRow key={team.id}>
                                                <TableCell>
                                                    <Checkbox
                                                        aria-label={`Select team ${team.name}`}
                                                        checked={selected}
                                                        onCheckedChange={(checked) =>
                                                            setSelectedTeamIds((current) =>
                                                                checked === true
                                                                    ? [...current, team.id]
                                                                    : current.filter(
                                                                          (id) => id !== team.id,
                                                                      ),
                                                            )
                                                        }
                                                    />
                                                </TableCell>
                                                <TableCell>
                                                    <span className="font-medium">{team.name}</span>
                                                    <span className="block text-xs text-ink-subtle">
                                                        {team.memberCount} of {team.maxMembers}{" "}
                                                        members
                                                    </span>
                                                    {team.members.length === 0 ? (
                                                        <span className="mt-1 block text-xs text-ink-subtle">
                                                            No members
                                                        </span>
                                                    ) : (
                                                        <span className="mt-1 flex flex-col gap-0.5 text-xs text-ink-muted">
                                                            {team.members.map((member) => (
                                                                <span key={member.userId}>
                                                                    {member.displayName}
                                                                    {member.role === "captain"
                                                                        ? " (captain)"
                                                                        : ""}
                                                                    {member.email === null
                                                                        ? ""
                                                                        : ` · ${member.email}`}
                                                                </span>
                                                            ))}
                                                        </span>
                                                    )}
                                                </TableCell>
                                                <TableCell>
                                                    {team.divisionName === null ? (
                                                        <span className="text-ink-subtle">
                                                            No track
                                                        </span>
                                                    ) : (
                                                        <span className="text-xs text-ink-muted">
                                                            {team.divisionName}
                                                        </span>
                                                    )}
                                                </TableCell>
                                                <TableCell>
                                                    <label
                                                        className="sr-only"
                                                        htmlFor={`status-${team.id}`}
                                                    >
                                                        Status for {team.name}
                                                    </label>
                                                    <select
                                                        id={`status-${team.id}`}
                                                        className="h-9 w-36 rounded-md border border-line bg-app px-2 text-xs text-ink focus-visible:border-primary focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-primary/25"
                                                        value={team.status}
                                                        disabled={updateStatus.isPending}
                                                        aria-describedby={
                                                            team.statusReason === ""
                                                                ? undefined
                                                                : `status-reason-${team.id}`
                                                        }
                                                        onChange={(event) =>
                                                            changeStatus(team, event.target.value)
                                                        }
                                                    >
                                                        {TEAM_STATUS_OPTIONS.map((option) => (
                                                            <option
                                                                key={option.value}
                                                                value={option.value}
                                                            >
                                                                {option.label}
                                                            </option>
                                                        ))}
                                                    </select>
                                                    {team.statusReason === "" ? null : (
                                                        <span
                                                            id={`status-reason-${team.id}`}
                                                            className="mt-1 block max-w-48 text-xs text-ink-subtle"
                                                        >
                                                            {team.statusReason}
                                                        </span>
                                                    )}
                                                </TableCell>
                                                <TableCell>
                                                    <span className="text-xs tabular-nums text-ink-muted">
                                                        {team.score === null
                                                            ? "—"
                                                            : team.score.toFixed(1)}
                                                    </span>
                                                </TableCell>
                                                <TableCell>
                                                    <span className="text-xs tabular-nums text-ink-muted">
                                                        {team.rank ?? "—"}
                                                    </span>
                                                </TableCell>
                                                <TableCell>
                                                    {team.projectTitle === null ? (
                                                        <span className="text-xs text-ink-subtle">
                                                            No project
                                                        </span>
                                                    ) : (
                                                        <span className="flex flex-col gap-1">
                                                            <span className="text-xs text-ink-muted">
                                                                {team.projectTitle}
                                                            </span>
                                                            {latestSubmission ===
                                                            undefined ? null : (
                                                                <Badge
                                                                    tone={
                                                                        latestSubmission.status ===
                                                                        "submitted"
                                                                            ? "primary"
                                                                            : "neutral"
                                                                    }
                                                                >
                                                                    {humanizeToken(
                                                                        latestSubmission.status,
                                                                    )}
                                                                </Badge>
                                                            )}
                                                        </span>
                                                    )}
                                                </TableCell>
                                                <TableCell>
                                                    {team.submittedAt === null ? (
                                                        <span className="text-xs text-ink-subtle">
                                                            Not submitted
                                                        </span>
                                                    ) : (
                                                        <span className="text-xs text-ink-muted">
                                                            {formatDateTime(team.submittedAt)}
                                                        </span>
                                                    )}
                                                </TableCell>
                                                <TableCell className="text-right">
                                                    <div className="flex flex-wrap justify-end gap-1">
                                                        {team.submissions
                                                            .filter(
                                                                (submission) =>
                                                                    submission.status ===
                                                                    "submitted",
                                                            )
                                                            .map((submission) => (
                                                                <Button
                                                                    key={submission.id}
                                                                    type="button"
                                                                    variant="ghost"
                                                                    size="sm"
                                                                    aria-label={`Reopen submission for ${team.name}`}
                                                                    onClick={() =>
                                                                        setPendingReopen({
                                                                            team,
                                                                            submission,
                                                                        })
                                                                    }
                                                                >
                                                                    Reopen
                                                                </Button>
                                                            ))}
                                                        <Button
                                                            type="button"
                                                            variant="ghost"
                                                            size="sm"
                                                            aria-label={`Delete team ${team.name}`}
                                                            disabled={deleteTeam.isPending}
                                                            title="Delete this team, its memberships, and its submissions"
                                                            onClick={() => setPendingDelete(team)}
                                                        >
                                                            Delete
                                                        </Button>
                                                    </div>
                                                </TableCell>
                                            </TableRow>
                                        );
                                    })}
                                </TableBody>
                            </Table>
                        </Card>
                    )}
                </>
            )}

            <Dialog
                open={pendingStatus !== null}
                onOpenChange={(open) => {
                    if (!open && !updateStatus.isPending) {
                        setPendingStatus(null);
                        setReasonError(null);
                    }
                }}
            >
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>Change team status</DialogTitle>
                        <DialogDescription>
                            Set{" "}
                            {pendingStatus === null
                                ? "this team"
                                : `${pendingStatus.team.name} to ${teamStatusLabel(pendingStatus.status)}`}
                            . A reason is required for a final status and is shown next to the
                            status.
                        </DialogDescription>
                    </DialogHeader>
                    <Field
                        label="Reason"
                        required
                        description="Between 5 and 500 characters."
                        {...(reasonError === null ? {} : { error: reasonError })}
                    >
                        {(props) => (
                            <Textarea
                                {...props}
                                value={reasonDraft}
                                maxLength={500}
                                onChange={(event) => {
                                    setReasonDraft(event.target.value);
                                    if (reasonError !== null) {
                                        setReasonError(null);
                                    }
                                }}
                            />
                        )}
                    </Field>
                    <DialogFooter>
                        <Button
                            type="button"
                            variant="outline"
                            disabled={updateStatus.isPending}
                            onClick={() => {
                                setPendingStatus(null);
                                setReasonError(null);
                            }}
                        >
                            Cancel
                        </Button>
                        <Button
                            type="button"
                            loading={updateStatus.isPending}
                            onClick={() => void applyPendingStatus()}
                        >
                            Apply status
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            <AlertDialog
                open={pendingDelete !== null}
                onOpenChange={(open) => {
                    if (!open) {
                        setPendingDelete(null);
                    }
                }}
                title="Delete team"
                description={`Delete ${pendingDelete?.name ?? "this team"}, its memberships, and its submissions? Votes and evaluations attached to the team are removed too. This cannot be undone.`}
                confirmLabel="Delete team"
                tone="destructive"
                loading={deleteTeam.isPending}
                onConfirm={onDelete}
            />

            <AlertDialog
                open={pendingBulkDelete !== null}
                onOpenChange={(open) => {
                    if (!open) {
                        setPendingBulkDelete(null);
                    }
                }}
                title="Delete teams"
                description={`Delete ${String(pendingBulkDelete?.length ?? 0)} selected teams with their memberships and submissions? This cannot be undone.`}
                confirmLabel="Delete teams"
                tone="destructive"
                loading={deleteTeams.isPending}
                onConfirm={onBulkDelete}
            />

            <AlertDialog
                open={pendingReopen !== null}
                onOpenChange={(open) => {
                    if (!open) {
                        setPendingReopen(null);
                    }
                }}
                title="Reopen submission"
                description={`Move ${pendingReopen?.submission.projectTitle ?? "this submission"} back to draft so the team can edit and resubmit? This is only allowed while no evaluation has been submitted.`}
                confirmLabel="Reopen submission"
                loading={reopenSubmission.isPending}
                onConfirm={onReopen}
            />
        </div>
    );
}
