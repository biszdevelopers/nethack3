import type { ReactNode } from "react";
import Link from "next/link";
import { ArrowRight, Award, FolderGit2, GitBranch, Sparkles } from "lucide-react";
import {
    Badge,
    Button,
    Card,
    CardContent,
    CardHeader,
    CardTitle,
    EmptyState,
} from "@nethack/ui/static";
import { Reveal, StaggerReveal, Tilt } from "@nethack/ui/motion";
import { getCompetitions, getAllProjects } from "../../lib/public-api";
import { getPublicResults } from "../../lib/recognition-api";
import { safeExternalUrl } from "./project-links";

export const metadata = {
    title: "Showcase",
    description: "Browse published nethack projects.",
};

export default async function ProjectsPage({
    searchParams,
}: {
    readonly searchParams: Promise<{
        competition?: string;
        q?: string;
        division?: string;
    }>;
}): Promise<ReactNode> {
    const { competition, q = "", division = "" } = await searchParams;
    let projects: Awaited<ReturnType<typeof getAllProjects>> = [];
    let competitions: Awaited<ReturnType<typeof getCompetitions>> = {
        items: [],
        nextCursor: null,
    };
    let unavailable = false;
    try {
        [projects, competitions] = await Promise.all([
            getAllProjects(competition),
            getCompetitions(),
        ]);
    } catch {
        unavailable = true;
    }

    const query = q.trim().toLowerCase();
    const competitionSlugs = [...new Set(projects.map((project) => project.competitionSlug))];
    const publishedResults = await Promise.all(
        competitionSlugs.map((slug) => getPublicResults(slug).catch(() => null)),
    );
    const rankByProjectId = new Map<string, number>();
    const awardsByProjectId = new Map<string, { id: string; name: string }[]>();
    for (const results of publishedResults) {
        if (results === null) {
            continue;
        }
        for (const entry of results.judgingEntries) {
            if (entry.rank !== null) {
                rankByProjectId.set(entry.projectId, entry.rank);
            }
            if (entry.awards.length > 0) {
                awardsByProjectId.set(
                    entry.projectId,
                    entry.awards.map((award) => ({ id: award.id, name: award.name })),
                );
            }
        }
    }
    const divisions = [
        ...new Set(
            projects.flatMap((project) =>
                project.divisionName === null ? [] : [project.divisionName],
            ),
        ),
    ].sort((left, right) => left.localeCompare(right));
    const visibleProjects = projects
        .filter((project) => {
            if (division.length > 0 && project.divisionName !== division) {
                return false;
            }
            if (query.length === 0) {
                return true;
            }
            return [
                project.title,
                project.summary,
                project.teamName ?? "",
                project.descriptionMarkdown,
                ...project.tags,
            ].some((value) => value.toLowerCase().includes(query));
        })
        .toSorted(
            (left, right) =>
                (rankByProjectId.get(left.id) ?? Number.MAX_SAFE_INTEGER) -
                (rankByProjectId.get(right.id) ?? Number.MAX_SAFE_INTEGER),
        );

    return (
        <div className="mx-auto flex w-full max-w-[1280px] flex-col gap-8 px-4 py-10 sm:px-6 md:py-14 lg:px-8">
            <Reveal className="flex flex-col gap-3">
                <span className="inline-flex items-center gap-1.5 text-xs text-primary">
                    <Sparkles className="size-3.5" aria-hidden="true" />
                    showcase
                </span>
                <h1 className="text-3xl font-extrabold tracking-tight sm:text-4xl">
                    Published projects
                </h1>
                <p className="max-w-3xl text-base text-ink-muted">
                    Work that teams chose to publish after organizer review. Every project is tied
                    to a real competition edition and team.
                </p>
            </Reveal>

            <Reveal>
                <form
                    method="get"
                    className="flex flex-wrap items-end gap-3 rounded-lg border border-line bg-panel/60 p-4"
                >
                    <div className="flex min-w-56 flex-1 flex-col gap-1.5">
                        <label htmlFor="project-search" className="text-xs text-ink-subtle">
                            Search
                        </label>
                        <input
                            id="project-search"
                            name="q"
                            type="search"
                            defaultValue={q}
                            placeholder="Project, team, description, or tag"
                            className="h-10 rounded-md border border-line bg-app px-3 text-sm text-ink placeholder:text-ink-subtle transition-colors hover:border-line-strong focus-visible:border-primary focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-primary/25"
                        />
                    </div>
                    <div className="flex min-w-56 flex-col gap-1.5">
                        <label htmlFor="competition-filter" className="text-xs text-ink-subtle">
                            Competition
                        </label>
                        <select
                            id="competition-filter"
                            name="competition"
                            defaultValue={competition ?? ""}
                            className="h-10 rounded-md border border-line bg-app px-3 text-sm text-ink transition-colors hover:border-line-strong focus-visible:border-primary focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-primary/25"
                        >
                            <option value="">All competitions</option>
                            {competitions.items.map((item) => (
                                <option key={item.editionId} value={item.slug}>
                                    {item.name}
                                </option>
                            ))}
                        </select>
                    </div>
                    {divisions.length === 0 ? null : (
                        <div className="flex min-w-44 flex-col gap-1.5">
                            <label htmlFor="division-filter" className="text-xs text-ink-subtle">
                                Track
                            </label>
                            <select
                                id="division-filter"
                                name="division"
                                defaultValue={division}
                                className="h-10 rounded-md border border-line bg-app px-3 text-sm text-ink transition-colors hover:border-line-strong focus-visible:border-primary focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-primary/25"
                            >
                                <option value="">All tracks</option>
                                {divisions.map((name) => (
                                    <option key={name} value={name}>
                                        {name}
                                    </option>
                                ))}
                            </select>
                        </div>
                    )}
                    <Button type="submit" variant="outline" color="neutral">
                        Apply filters
                    </Button>
                </form>
            </Reveal>

            {unavailable ? (
                <EmptyState
                    title="The project directory is unavailable"
                    description="The public API could not be reached. Try again shortly."
                />
            ) : visibleProjects.length === 0 ? (
                <EmptyState
                    title="No published projects"
                    description={
                        projects.length === 0
                            ? "Projects appear here after organizers approve them for the public showcase."
                            : "No project matches these filters. Clear the search or choose another track."
                    }
                    action={
                        <Button asChild variant="outline" color="neutral">
                            <Link href="/competitions">Browse competitions</Link>
                        </Button>
                    }
                />
            ) : (
                <>
                    <p className="text-xs text-ink-subtle">
                        {String(visibleProjects.length)}{" "}
                        {visibleProjects.length === 1 ? "project" : "projects"}
                    </p>
                    <StaggerReveal className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
                        {visibleProjects.map((project) => {
                            const videoUrl = safeExternalUrl(project.videoUrl);
                            const rank = rankByProjectId.get(project.id) ?? null;
                            const awards = awardsByProjectId.get(project.id) ?? [];
                            return (
                                <Tilt key={project.id}>
                                    <Card hoverable className="h-full bg-panel/80">
                                        <CardHeader>
                                            <div className="flex items-center gap-2 text-xs text-ink-subtle">
                                                <FolderGit2
                                                    className="size-3.5 text-primary"
                                                    aria-hidden="true"
                                                />
                                                <span className="truncate">
                                                    {project.competitionName}
                                                </span>
                                            </div>
                                            <div className="flex flex-wrap items-center gap-2">
                                                <CardTitle className="text-lg">
                                                    {project.title}
                                                </CardTitle>
                                                {rank === null ? null : (
                                                    <Badge variant="soft" color="primary" size="sm">
                                                        Rank #{String(rank)}
                                                    </Badge>
                                                )}
                                            </div>
                                        </CardHeader>
                                        <CardContent className="flex flex-col gap-3">
                                            <p className="line-clamp-3 text-sm text-ink-muted">
                                                {project.summary}
                                            </p>
                                            <div className="flex flex-wrap gap-1.5">
                                                {project.tags.slice(0, 4).map((tag) => (
                                                    <Badge key={tag} variant="outline" size="sm">
                                                        {tag}
                                                    </Badge>
                                                ))}
                                            </div>
                                            {awards.length === 0 ? null : (
                                                <div className="flex flex-wrap gap-1.5">
                                                    {awards.map((award) => (
                                                        <Badge
                                                            key={award.id}
                                                            variant="soft"
                                                            color="primary"
                                                            size="sm"
                                                        >
                                                            <Award
                                                                className="mr-1 size-3"
                                                                aria-hidden="true"
                                                            />
                                                            {award.name}
                                                        </Badge>
                                                    ))}
                                                </div>
                                            )}
                                            {project.aiDisclosure.trim().length === 0 ? null : (
                                                <p className="line-clamp-2 text-xs text-ink-subtle">
                                                    <span className="text-ink-muted">AI use:</span>{" "}
                                                    {project.aiDisclosure}
                                                </p>
                                            )}
                                            <div className="flex items-center justify-between gap-2 pt-1">
                                                <span className="inline-flex items-center gap-1 text-xs text-ink-subtle">
                                                    <GitBranch
                                                        className="size-3"
                                                        aria-hidden="true"
                                                    />
                                                    {project.teamName ?? "Independent project"}
                                                </span>
                                                <span className="inline-flex items-center gap-3">
                                                    {videoUrl === null ? null : (
                                                        <a
                                                            href={videoUrl}
                                                            target="_blank"
                                                            rel="noopener noreferrer"
                                                            aria-label={`Demonstration video for ${project.title}`}
                                                            className="inline-flex items-center gap-1 text-sm text-primary transition-colors hover:text-primary-hover"
                                                        >
                                                            Video
                                                        </a>
                                                    )}
                                                    <Link
                                                        href={`/projects/${project.slug}`}
                                                        className="inline-flex items-center gap-1 text-sm text-primary transition-colors hover:text-primary-hover"
                                                    >
                                                        Open
                                                        <ArrowRight
                                                            className="size-3.5"
                                                            aria-hidden="true"
                                                        />
                                                    </Link>
                                                </span>
                                            </div>
                                        </CardContent>
                                    </Card>
                                </Tilt>
                            );
                        })}
                    </StaggerReveal>
                </>
            )}
        </div>
    );
}
