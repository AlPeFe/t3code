import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { RepositoryIdentity } from "@t3tools/contracts/environment";
import type { OrchestrationV2DetectedProject } from "@t3tools/contracts/orchestrationV2";

import type { EnvironmentProject } from "./models.ts";
import { SCRATCH_PROJECT_TITLE } from "./scratchProjectTitle.ts";

export interface ThreadProjectDisplayItem {
  readonly key: string;
  readonly name: string;
  readonly owner?: string | undefined;
  readonly fullName?: string | undefined;
  readonly url?: string | undefined;
  readonly path?: string | undefined;
  readonly projectId?: ProjectId | undefined;
  readonly provider: string;
  readonly isGitHub: boolean;
  readonly isPrimary: boolean;
  readonly isAutoDetected: boolean;
}

export type ThreadProjectDisplay =
  | {
      readonly kind: "project";
      readonly primary: ThreadProjectDisplayItem;
      readonly extraProjects: ReadonlyArray<ThreadProjectDisplayItem>;
      readonly allProjects: ReadonlyArray<ThreadProjectDisplayItem>;
    }
  | {
      readonly kind: "micro-summary";
      readonly summary: string;
      readonly primary: null;
      readonly extraProjects: readonly [];
      readonly allProjects: readonly [];
    }
  | {
      readonly kind: "none";
      readonly primary: null;
      readonly extraProjects: readonly [];
      readonly allProjects: readonly [];
    };

export interface SessionMicroSummarySource {
  readonly title?: string | null | undefined;
  readonly latestVisibleMessage?: { readonly text?: string | null | undefined } | null | undefined;
  readonly goal?:
    | {
        readonly objective?: string | null | undefined;
        readonly title?: string | null | undefined;
      }
    | null
    | undefined;
}

export interface ResolveThreadProjectDisplayInput {
  readonly thread?:
    | (SessionMicroSummarySource & {
        readonly detectedProjects?: ReadonlyArray<OrchestrationV2DetectedProject> | undefined;
      })
    | null
    | undefined;
  readonly project?:
    | Pick<
        EnvironmentProject,
        "id" | "title" | "workspaceRoot" | "isScratch" | "hasCustomTitle" | "repositoryIdentity"
      >
    | null
    | undefined;
  readonly projectDisplayName?: string | null | undefined;
  readonly isScratchProject?: boolean | undefined;
  readonly projectsById?:
    | ReadonlyMap<ProjectId, Pick<EnvironmentProject, "id" | "title" | "repositoryIdentity">>
    | undefined;
}

const PLACEHOLDER_TITLES = new Set([
  "new thread",
  "untitled",
  "untitled thread",
  "scratch",
  "no project",
  "sin proyecto",
  "nuevo hilo",
]);

const LEADING_CONVERSATIONAL_PATTERNS: ReadonlyArray<RegExp> = [
  /^(?:please|pls)\s+/iu,
  /^(?:can|could|would)\s+you\s+(?:please\s+)?/iu,
  /^(?:help\s+me\s+(?:to\s+)?)/iu,
  /^(?:i\s+(?:want|need)\s+to\s+)/iu,
  /^(?:let'?s\s+)/iu,
  /^(?:how\s+(?:do\s+i|to)\s+)/iu,
  /^(?:por\s+favor[,\s]+)/iu,
  /^(?:puedes\s+|podr[ií]as\s+)/iu,
  /^(?:ay[uú]dame\s+a\s+)/iu,
  /^(?:quiero\s+que\s+|necesito\s+(?:que\s+)?)/iu,
];

const LEADING_VERB_FILLER =
  /^(?:fix|debug|create|build|make|add|write|explain|check|review|investigate|implement|update|refactor|improve|solve|arreglar|corregir|crear|explicar|revisar|mejorar)\s+(?:the|a|an|my|this|our|el|la|los|las|un|una|mi)\s+/iu;

const LEADING_ARTICLE = /^(?:the|a|an|this|that|el|la|los|las|un|una)\s+/iu;

const TRAILING_STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "as",
  "at",
  "by",
  "for",
  "from",
  "in",
  "into",
  "of",
  "on",
  "or",
  "the",
  "to",
  "with",
  "con",
  "de",
  "del",
  "el",
  "en",
  "la",
  "las",
  "los",
  "para",
  "por",
  "un",
  "una",
  "y",
]);

const MICRO_SUMMARY_MAX_WORDS = 4;
const MICRO_SUMMARY_MAX_CHARS = 32;

function normalizeKey(value: string): string {
  return value.trim().toLowerCase();
}

function normalizePath(value: string): string {
  const trimmed = value.trim().replace(/[\\/]+$/, "");
  return trimmed.length === 0 ? value.trim() : trimmed;
}

function isGitHubIdentity(input: {
  readonly provider?: string | undefined;
  readonly key?: string | undefined;
  readonly url?: string | undefined;
}): boolean {
  return (
    input.provider?.toLowerCase() === "github" ||
    (input.key?.toLowerCase().startsWith("github.com/") ?? false) ||
    (input.url?.toLowerCase().startsWith("https://github.com/") ?? false)
  );
}

function webUrlFromRepositoryIdentity(identity: RepositoryIdentity): string | undefined {
  const canonical = identity.canonicalKey.trim();
  const displayName = identity.displayName?.trim();
  if (
    identity.provider?.toLowerCase() === "github" ||
    canonical.toLowerCase().startsWith("github.com/")
  ) {
    const repoPath =
      displayName && displayName.includes("/")
        ? displayName
        : canonical.replace(/^github\.com\//i, "");
    if (repoPath.includes("/")) return `https://github.com/${repoPath}`;
  }
  const remoteUrl = identity.locator.remoteUrl.trim();
  if (/^https?:\/\//i.test(remoteUrl)) {
    return remoteUrl.replace(/\.git$/i, "").replace(/\/+$/, "");
  }
  return undefined;
}

function stripNoiseForMicroSummary(raw: string): string {
  let text = raw
    .replace(/\r?\n+/g, " ")
    // Replace markdown links `[label](url)` with their visible label.
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    // Drop bare URLs.
    .replace(/https?:\/\/\S+/gi, " ")
    // Strip markdown heading/quote/list prefixes and wrapping quotes/backticks.
    .replace(/^[#>*\-\s`"'“”‘’]+/, "")
    .replace(/[`"'“”‘’]/g, "")
    // Strip bracketed tags like `[WIP]` or conventional prefixes like `feat(ui):`.
    .replace(/^(?:\[[^\]]+\]\s*)+/, "")
    .replace(/^(?:feat|fix|chore|refactor|docs|test|perf|ci|build)(?:\([^)]+\))?:\s*/i, "")
    .replace(/\s+/g, " ")
    .trim();

  for (let pass = 0; pass < 2; pass++) {
    for (const pattern of LEADING_CONVERSATIONAL_PATTERNS) {
      text = text.replace(pattern, "");
    }
  }
  text = text.replace(LEADING_VERB_FILLER, "");
  text = text.replace(LEADING_ARTICLE, "");
  return text.replace(/[.?!,:;—–-]+$/g, "").trim();
}

function capitalizeLeadingCharacter(text: string): string {
  if (text.length === 0) return text;
  const firstWord = text.split(/\s+/)[0] ?? "";
  // Keep intentional camelCase/technical identifiers like `t3code` or `iOS` untouched.
  if (/[A-Z]/.test(firstWord.slice(1)) || /[0-9]/.test(firstWord)) {
    return text;
  }
  const firstChar = Array.from(text)[0] ?? "";
  return firstChar.toUpperCase() + text.slice(firstChar.length);
}

/**
 * Produces a concise 2–4 word topic label for a scratch session that has no
 * linked project and no detected git/GitHub repository, replacing "No project".
 */
export function deriveSessionMicroSummary(
  thread: SessionMicroSummarySource | null | undefined,
): string | null {
  if (!thread) return null;

  const candidates = [
    thread.title,
    thread.goal?.objective,
    thread.goal?.title,
    thread.latestVisibleMessage?.text,
  ];

  for (const raw of candidates) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (trimmed.length === 0) continue;
    if (PLACEHOLDER_TITLES.has(trimmed.toLowerCase())) continue;

    const cleaned = stripNoiseForMicroSummary(trimmed);
    if (cleaned.length === 0) continue;
    if (PLACEHOLDER_TITLES.has(cleaned.toLowerCase())) continue;

    const rawWords = cleaned
      .split(/\s+/)
      .map((word) => word.replace(/^[,;:()[\]{}]+|[,;:()[\]{}.?!]+$/g, ""))
      .filter((word) => word.length > 0 && !/^[—–\-/|]+$/.test(word));
    if (rawWords.length === 0) continue;

    const selected: Array<string> = [];
    for (const word of rawWords) {
      if (selected.length >= MICRO_SUMMARY_MAX_WORDS) break;
      const nextLength =
        selected.length === 0 ? word.length : selected.join(" ").length + 1 + word.length;
      if (selected.length >= 2 && nextLength > MICRO_SUMMARY_MAX_CHARS) break;
      selected.push(word);
    }

    while (
      selected.length > 1 &&
      TRAILING_STOP_WORDS.has(selected[selected.length - 1]!.toLowerCase())
    ) {
      selected.pop();
    }

    if (selected.length === 0) continue;
    let summary = selected.join(" ");
    if (summary.length > MICRO_SUMMARY_MAX_CHARS) {
      summary = `${summary.slice(0, MICRO_SUMMARY_MAX_CHARS - 1).trimEnd()}…`;
    }
    return capitalizeLeadingCharacter(summary);
  }

  return null;
}

function itemFromDetectedProject(
  detected: OrchestrationV2DetectedProject,
  isAutoDetected: boolean,
  projectsById?: ReadonlyMap<
    ProjectId,
    Pick<EnvironmentProject, "id" | "title" | "repositoryIdentity">
  >,
): ThreadProjectDisplayItem {
  const matched = detected.projectId ? projectsById?.get(detected.projectId) : undefined;
  const isGitHub = isGitHubIdentity({
    provider: detected.provider,
    key: detected.key,
    url: detected.url,
  });
  return {
    key: normalizeKey(detected.key),
    name: detected.name,
    ...(detected.owner ? { owner: detected.owner } : {}),
    ...(detected.fullName ? { fullName: detected.fullName } : {}),
    ...(detected.url ? { url: detected.url } : {}),
    path: detected.path,
    ...(detected.projectId ? { projectId: detected.projectId } : {}),
    provider: detected.provider,
    isGitHub,
    isPrimary: detected.isPrimary === true,
    isAutoDetected: isAutoDetected && matched === undefined ? true : isAutoDetected,
  };
}

function itemFromAssignedProject(
  project: NonNullable<ResolveThreadProjectDisplayInput["project"]>,
  projectDisplayName: string | null | undefined,
): ThreadProjectDisplayItem {
  const identity = project.repositoryIdentity ?? undefined;
  const provider =
    identity?.provider ??
    (identity?.canonicalKey.toLowerCase().startsWith("github.com/") ? "github" : "local");
  const key = identity ? normalizeKey(identity.canonicalKey) : normalizePath(project.workspaceRoot);
  const url = identity ? webUrlFromRepositoryIdentity(identity) : undefined;
  const owner = identity?.owner?.trim() || undefined;
  const fullName =
    identity?.displayName?.trim() ||
    (owner && identity?.name ? `${owner}/${identity.name}` : undefined);
  const name = projectDisplayName?.trim() || project.title.trim();

  return {
    key,
    name,
    ...(owner ? { owner } : {}),
    ...(fullName ? { fullName } : {}),
    ...(url ? { url } : {}),
    path: project.workspaceRoot,
    projectId: project.id,
    provider,
    isGitHub: isGitHubIdentity({ provider, key, url }),
    isPrimary: true,
    isAutoDetected: false,
  };
}

function sameDisplayProject(
  left: Pick<ThreadProjectDisplayItem, "key" | "path" | "projectId">,
  right: Pick<ThreadProjectDisplayItem, "key" | "path" | "projectId">,
): boolean {
  if (left.projectId !== undefined && right.projectId !== undefined) {
    if (left.projectId === right.projectId) return true;
  }
  if (normalizeKey(left.key) === normalizeKey(right.key)) return true;
  if (left.path && right.path && normalizePath(left.path) === normalizePath(right.path)) {
    return true;
  }
  return false;
}

function finalizeProjectList(items: ReadonlyArray<ThreadProjectDisplayItem>): ThreadProjectDisplay {
  const deduped: Array<ThreadProjectDisplayItem> = [];
  for (const item of items) {
    if (!deduped.some((existing) => sameDisplayProject(existing, item))) {
      deduped.push(item);
    }
  }
  if (deduped.length === 0) {
    return { kind: "none", primary: null, extraProjects: [], allProjects: [] };
  }
  const normalized = deduped.map((item, index) => ({
    ...item,
    isPrimary: index === 0,
  }));
  const [primary, ...extraProjects] = normalized;
  return {
    kind: "project",
    primary: primary!,
    extraProjects,
    allProjects: normalized,
  };
}

/**
 * Resolves the structured project badge display for a thread across single-project,
 * multi-project (`+N`), auto-detected GitHub repo, and scratch micro-summary states.
 */
export function resolveThreadProjectDisplay(
  input: ResolveThreadProjectDisplayInput,
): ThreadProjectDisplay {
  const project = input.project ?? null;
  const isScratch = input.isScratchProject ?? project?.isScratch === true;
  const hasRealAssignedProject =
    project !== null &&
    (!isScratch ||
      (project.hasCustomTitle === true && project.title.trim() !== SCRATCH_PROJECT_TITLE));

  const detectedRaw = input.thread?.detectedProjects ?? [];
  const detectedItems = detectedRaw.map((entry) =>
    itemFromDetectedProject(
      entry,
      !hasRealAssignedProject || entry.projectId !== project?.id,
      input.projectsById,
    ),
  );

  if (hasRealAssignedProject) {
    const assigned = itemFromAssignedProject(project, input.projectDisplayName);
    if (detectedItems.length === 0) {
      return finalizeProjectList([assigned]);
    }
    const matchIndex = detectedItems.findIndex((item) => sameDisplayProject(item, assigned));
    if (matchIndex >= 0) {
      const merged = detectedItems.map((item, index) =>
        index === matchIndex
          ? {
              ...item,
              name: assigned.name,
              projectId: assigned.projectId,
              owner: item.owner ?? assigned.owner,
              fullName: item.fullName ?? assigned.fullName,
              url: item.url ?? assigned.url,
              path: item.path ?? assigned.path,
              isGitHub: item.isGitHub || assigned.isGitHub,
              isAutoDetected: false,
            }
          : item,
      );
      return finalizeProjectList(merged);
    }
    return finalizeProjectList([assigned, ...detectedItems]);
  }

  if (detectedItems.length > 0) {
    return finalizeProjectList(detectedItems);
  }

  const fallbackDisplayName = input.projectDisplayName?.trim();
  if (
    project === null &&
    !isScratch &&
    fallbackDisplayName &&
    fallbackDisplayName.toLowerCase() !== SCRATCH_PROJECT_TITLE.toLowerCase()
  ) {
    return finalizeProjectList([
      {
        key: normalizeKey(fallbackDisplayName),
        name: fallbackDisplayName,
        provider: "local",
        isGitHub: false,
        isPrimary: true,
        isAutoDetected: false,
      },
    ]);
  }

  const summary = deriveSessionMicroSummary(input.thread);
  if (summary !== null) {
    return {
      kind: "micro-summary",
      summary,
      primary: null,
      extraProjects: [],
      allProjects: [],
    };
  }

  return {
    kind: "none",
    primary: null,
    extraProjects: [],
    allProjects: [],
  };
}
