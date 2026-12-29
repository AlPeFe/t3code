import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { RepositoryIdentity } from "@t3tools/contracts/environment";
import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import type {
  OrchestrationV2DetectedProject,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { isWindowsAbsolutePath } from "@t3tools/shared/path";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import { isWithinRoot } from "../workspace/KnownWorkspaces.ts";
import { discoverFolders } from "../workspace/WorkspaceFolders.ts";
import { scratchFolderRoot } from "./ManagedProjectFolders.ts";
import * as RepositoryIdentityResolver from "./RepositoryIdentityResolver.ts";

const RECENT_RUNS_LIMIT = 32;
const RECENT_TURN_ITEMS_LIMIT = 500;
const FILE_SEARCH_RESULTS_LIMIT = 10;
const MAX_ACTIVITY_DIRECTORIES = 64;
const MAX_CANDIDATE_DIRECTORIES = 48;
const MAX_DETECTED_PROJECTS = 8;
const MAX_GIT_ROOT_ASCENT_DEPTH = 6;
const RESOLVE_CONCURRENCY = 4;
const BACKFILL_STARTUP_DELAY = Duration.millis(1_500);
const BACKFILL_MAX_THREADS = 60;
const BACKFILL_CONCURRENCY = 2;

const ACTIVE_CWD_SCORE = 60;
const CHECKPOINT_SCOPE_BASE_SCORE = 60;
const CHECKPOINT_SCOPE_INCREMENT = 10;
const ASSIGNED_PROJECT_SCORE = 45;
const NESTED_REPO_SCORE = 25;
const TRACKED_FOLDER_SCORE = 15;
const ACTIVITY_TOUCH_MULTIPLIER = 5;
const ACTIVITY_SCORE_CAP = 140;
const GITHUB_PROVIDER_BONUS = 15;
const REGISTERED_PROJECT_BONUS = 10;

const IGNORED_SYSTEM_ROOTS = [
  "/var",
  "/usr",
  "/etc",
  "/proc",
  "/sys",
  "/dev",
  "/opt",
  "/run",
  "/bin",
  "/sbin",
  "/lib",
  "/lib64",
] as const;

const DYNAMIC_TOOL_PATH_KEYS = [
  "Path",
  "path",
  "filePath",
  "file_path",
  "TargetFile",
  "targetFile",
  "DirectoryPath",
  "directoryPath",
  "SearchPath",
  "searchPath",
  "cwd",
  "Cwd",
  "workingDirectory",
  "workspaceRoot",
  "repoPath",
  "root",
] as const;

export class SessionProjectDetectorError extends Schema.TaggedError<SessionProjectDetectorError>()(
  "SessionProjectDetectorError",
  {
    threadId: ThreadId,
    operation: Schema.Literals(["detect", "sync"]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to ${this.operation} projects for thread ${this.threadId}.`;
  }
}

const isSessionProjectDetectorError = Schema.is(SessionProjectDetectorError);

export interface DetectSessionProjectsInput {
  readonly threadId: ThreadId;
  readonly cwd?: string | null | undefined;
  readonly refresh?: boolean | undefined;
}

export class SessionProjectDetector extends Context.Service<
  SessionProjectDetector,
  {
    readonly detectForThread: (
      input: DetectSessionProjectsInput,
    ) => Effect.Effect<ReadonlyArray<OrchestrationV2DetectedProject>, SessionProjectDetectorError>;
    readonly syncForThread: (
      input: DetectSessionProjectsInput,
    ) => Effect.Effect<ReadonlyArray<OrchestrationV2DetectedProject>, SessionProjectDetectorError>;
    readonly backfillActiveThreads: () => Effect.Effect<void>;
  }
>()("t3/project/SessionProjectDetector") {}

export interface DetectedProjectCandidate {
  readonly key: string;
  readonly name: string;
  readonly owner?: string | undefined;
  readonly fullName?: string | undefined;
  readonly url?: string | undefined;
  readonly path: string;
  readonly projectId?: ProjectId | undefined;
  readonly provider: string;
  readonly score: number;
}

function normalizePathKey(target: string): string {
  const trimmed = target.trim().replace(/[\\/]+$/, "");
  const normalized = trimmed.length === 0 ? target.trim() : trimmed;
  return isWindowsAbsolutePath(normalized) ? normalized.toLowerCase() : normalized;
}

function normalizeCanonicalKey(key: string): string {
  return key.trim().toLowerCase();
}

export function resolveRepositoryWebUrl(identity: RepositoryIdentity): string | undefined {
  const canonicalKey = identity.canonicalKey.trim();
  const displayName = identity.displayName?.trim();
  const provider = identity.provider?.toLowerCase();

  if (provider === "github" || canonicalKey.toLowerCase().startsWith("github.com/")) {
    const repoPath =
      displayName && displayName.includes("/")
        ? displayName
        : canonicalKey.replace(/^github\.com\//i, "");
    if (repoPath.length > 0 && repoPath.includes("/")) {
      return `https://github.com/${repoPath}`;
    }
  }

  const remoteUrl = identity.locator.remoteUrl.trim();
  if (/^https?:\/\//i.test(remoteUrl)) {
    return remoteUrl.replace(/\.git$/i, "").replace(/\/+$/, "");
  }

  if (canonicalKey.includes("/") && /^[a-z0-9.-]+\.[a-z]{2,}\//i.test(canonicalKey)) {
    const [host = ""] = canonicalKey.split("/");
    if (host.length > 0 && displayName && displayName.length > 0) {
      return `https://${host}/${displayName}`;
    }
    return `https://${canonicalKey}`;
  }

  return undefined;
}

const COMMAND_CD_PATTERN = /(?:^|[;&|]\s*|\s)(?:cd|pushd)\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))/g;
const COMMAND_GIT_C_PATTERN = /\bgit\s+-C\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))/g;
const COMMAND_ABS_PATH_PATTERN =
  /(?:^|[\s=("'])((?:\/|~\/)[A-Za-z0-9._/@~+-]+(?:\/[A-Za-z0-9._@~+-]+)+)/g;

function sanitizeExtractedPath(raw: string): string | null {
  const trimmed = raw.trim().replace(/[),.;:]+$/, "");
  if (
    trimmed.length === 0 ||
    trimmed.startsWith("-") ||
    trimmed.includes("://") ||
    trimmed.includes("*") ||
    trimmed.includes("?") ||
    trimmed.includes("$") ||
    trimmed === "/" ||
    trimmed === "~" ||
    trimmed === "." ||
    trimmed === ".."
  ) {
    return null;
  }
  return trimmed;
}

function looksLikeFilePath(candidate: string): boolean {
  const base = candidate.slice(candidate.lastIndexOf("/") + 1);
  return base.includes(".") && !base.startsWith(".");
}

function isIgnoredActivityDirectory(resolved: string, homeDir: string): boolean {
  if (resolved === "/" || resolved === homeDir) return true;
  for (const sysRoot of IGNORED_SYSTEM_ROOTS) {
    if (resolved === sysRoot || resolved.startsWith(`${sysRoot}/`)) {
      return true;
    }
  }
  const normalizedHome = homeDir.replace(/[\\/]+$/, "");
  if (normalizedHome.length > 0 && resolved.startsWith(`${normalizedHome}/.`)) {
    return true;
  }
  return false;
}

export function extractActivityDirectoryPaths(input: {
  readonly items: ReadonlyArray<OrchestrationV2TurnItem>;
  readonly baseCwd: string | null;
  readonly homeDir: string;
  readonly path: Pick<Path.Path, "dirname" | "isAbsolute" | "resolve">;
}): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  const recent = input.items.slice(-RECENT_TURN_ITEMS_LIMIT);

  const recordDir = (dirPath: string, weight = 1) => {
    const resolved =
      input.path.isAbsolute(dirPath) || dirPath.startsWith("~/")
        ? input.path.resolve(expandHomePath(dirPath, input.homeDir))
        : input.baseCwd
          ? input.path.resolve(input.baseCwd, dirPath)
          : null;
    if (!resolved || isIgnoredActivityDirectory(resolved, input.homeDir)) return;
    counts.set(resolved, (counts.get(resolved) ?? 0) + weight);
  };

  const recordFile = (filePath: string, weight = 1) => {
    const cleaned = sanitizeExtractedPath(filePath);
    if (!cleaned) return;
    const resolved =
      input.path.isAbsolute(cleaned) || cleaned.startsWith("~/")
        ? input.path.resolve(expandHomePath(cleaned, input.homeDir))
        : input.baseCwd
          ? input.path.resolve(input.baseCwd, cleaned)
          : null;
    if (!resolved) return;
    recordDir(input.path.dirname(resolved), weight);
  };

  const recordPathLike = (raw: string, weight = 1) => {
    const target = sanitizeExtractedPath(raw);
    if (!target) return;
    if (looksLikeFilePath(target)) recordFile(target, weight);
    else recordDir(target, weight);
  };

  const scanTextForAbsolutePaths = (text: string, weight = 1) => {
    const snippet = text.slice(0, 2_000);
    COMMAND_ABS_PATH_PATTERN.lastIndex = 0;
    let absMatch = COMMAND_ABS_PATH_PATTERN.exec(snippet);
    while (absMatch !== null) {
      recordPathLike(absMatch[1] ?? "", weight);
      absMatch = COMMAND_ABS_PATH_PATTERN.exec(snippet);
    }
  };

  for (const item of recent) {
    if (item.type === "file_change") {
      recordFile(item.fileName, 2);
      for (const change of item.changes ?? []) {
        recordFile(change.path, 2);
        if (change.oldPath) recordFile(change.oldPath, 1);
      }
      continue;
    }

    if (item.type === "file_search") {
      for (const result of (item.results ?? []).slice(0, FILE_SEARCH_RESULTS_LIMIT)) {
        recordFile(result.fileName, 1);
      }
      continue;
    }

    if (item.type === "dynamic_tool") {
      if (item.input && typeof item.input === "object" && !Array.isArray(item.input)) {
        const record = item.input as Record<string, unknown>;
        for (const key of DYNAMIC_TOOL_PATH_KEYS) {
          const value = record[key];
          if (typeof value === "string") {
            recordPathLike(value, 1);
          }
        }
      } else if (typeof item.input === "string") {
        scanTextForAbsolutePaths(item.input, 1);
      }
      if (typeof item.title === "string" && item.title.includes("/")) {
        scanTextForAbsolutePaths(item.title, 1);
      }
      continue;
    }

    if (item.type === "command_execution" && item.input.length > 0) {
      const command = item.input.slice(0, 2_000);
      for (const pattern of [COMMAND_CD_PATTERN, COMMAND_GIT_C_PATTERN]) {
        pattern.lastIndex = 0;
        let match = pattern.exec(command);
        while (match !== null) {
          const target = sanitizeExtractedPath(match[1] ?? match[2] ?? match[3] ?? "");
          if (target) recordDir(target, 2);
          match = pattern.exec(command);
        }
      }
      scanTextForAbsolutePaths(command, 1);
    }
  }

  const sorted = [...counts.entries()]
    .toSorted((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .slice(0, MAX_ACTIVITY_DIRECTORIES);
  return new Map(sorted);
}

function isGitHubProvider(
  candidate: Pick<DetectedProjectCandidate, "provider" | "key" | "url">,
): boolean {
  return (
    candidate.provider.toLowerCase() === "github" ||
    candidate.key.toLowerCase().startsWith("github.com/") ||
    (candidate.url?.toLowerCase().startsWith("https://github.com/") ?? false)
  );
}

function mergeCandidates(
  existing: DetectedProjectCandidate,
  incoming: DetectedProjectCandidate,
): DetectedProjectCandidate {
  const preferIncoming =
    (!existing.projectId && Boolean(incoming.projectId)) ||
    (!isGitHubProvider(existing) && isGitHubProvider(incoming)) ||
    (existing.url === undefined && incoming.url !== undefined);
  const primary = preferIncoming ? incoming : existing;
  const secondary = preferIncoming ? existing : incoming;
  return {
    key: primary.key,
    name: primary.name,
    owner: primary.owner ?? secondary.owner,
    fullName: primary.fullName ?? secondary.fullName,
    url: primary.url ?? secondary.url,
    path: primary.path,
    projectId: primary.projectId ?? secondary.projectId,
    provider: primary.provider,
    score: existing.score + incoming.score,
  };
}

export function rankDetectedProjects(
  candidates: ReadonlyArray<DetectedProjectCandidate>,
): ReadonlyArray<OrchestrationV2DetectedProject> {
  if (candidates.length === 0) return [];

  const byKey = new Map<string, DetectedProjectCandidate>();
  const pathToKey = new Map<string, string>();

  for (const candidate of candidates) {
    const canonical = normalizeCanonicalKey(candidate.key);
    const pathKey = normalizePathKey(candidate.path);
    const existingKey = byKey.has(canonical) ? canonical : pathToKey.get(pathKey);
    if (existingKey !== undefined) {
      const merged = mergeCandidates(byKey.get(existingKey)!, candidate);
      const nextCanonical = normalizeCanonicalKey(merged.key);
      if (nextCanonical !== existingKey) {
        byKey.delete(existingKey);
      }
      byKey.set(nextCanonical, merged);
      pathToKey.set(pathKey, nextCanonical);
      pathToKey.set(normalizePathKey(merged.path), nextCanonical);
    } else {
      byKey.set(canonical, candidate);
      pathToKey.set(pathKey, canonical);
    }
  }

  const ranked = [...byKey.values()]
    .map((candidate) => ({
      candidate,
      totalScore:
        candidate.score +
        (isGitHubProvider(candidate) ? GITHUB_PROVIDER_BONUS : 0) +
        (candidate.projectId !== undefined ? REGISTERED_PROJECT_BONUS : 0),
    }))
    .toSorted((left, right) => {
      if (right.totalScore !== left.totalScore) return right.totalScore - left.totalScore;
      const leftGitHub = isGitHubProvider(left.candidate) ? 1 : 0;
      const rightGitHub = isGitHubProvider(right.candidate) ? 1 : 0;
      if (rightGitHub !== leftGitHub) return rightGitHub - leftGitHub;
      const leftRegistered = left.candidate.projectId !== undefined ? 1 : 0;
      const rightRegistered = right.candidate.projectId !== undefined ? 1 : 0;
      if (rightRegistered !== leftRegistered) return rightRegistered - leftRegistered;
      return left.candidate.name.localeCompare(right.candidate.name);
    })
    .slice(0, MAX_DETECTED_PROJECTS);

  return ranked.map(({ candidate }, index) => ({
    key: normalizeCanonicalKey(candidate.key),
    name: candidate.name,
    ...(candidate.owner ? { owner: candidate.owner } : {}),
    ...(candidate.fullName ? { fullName: candidate.fullName } : {}),
    ...(candidate.url ? { url: candidate.url } : {}),
    path: candidate.path,
    ...(candidate.projectId ? { projectId: candidate.projectId } : {}),
    provider: candidate.provider,
    ...(index === 0 ? { isPrimary: true } : {}),
  }));
}

function detectedProjectsEqual(
  left: ReadonlyArray<OrchestrationV2DetectedProject> | undefined,
  right: ReadonlyArray<OrchestrationV2DetectedProject> | undefined,
): boolean {
  const a = left ?? [];
  const b = right ?? [];
  if (a.length !== b.length) return false;
  return a.every((item, index) => {
    const other = b[index]!;
    return (
      item.key === other.key &&
      item.name === other.name &&
      item.owner === other.owner &&
      item.fullName === other.fullName &&
      item.url === other.url &&
      item.path === other.path &&
      item.projectId === other.projectId &&
      item.provider === other.provider &&
      (item.isPrimary ?? false) === (other.isPrimary ?? false)
    );
  });
}

function candidateFromIdentity(input: {
  readonly identity: RepositoryIdentity;
  readonly matchedProject: OrchestrationProjectShell | undefined;
  readonly fallbackPath: string;
  readonly score: number;
  readonly path: Pick<Path.Path, "basename">;
}): DetectedProjectCandidate {
  const owner = input.identity.owner?.trim() || undefined;
  const resolvedPath = input.identity.rootPath ?? input.fallbackPath;
  const repoName =
    input.identity.name?.trim() ||
    input.matchedProject?.title.trim() ||
    input.path.basename(resolvedPath) ||
    input.identity.canonicalKey;
  const fullName =
    input.identity.displayName?.trim() || (owner && repoName ? `${owner}/${repoName}` : undefined);
  const url = resolveRepositoryWebUrl(input.identity);
  const provider =
    input.identity.provider ??
    (input.identity.canonicalKey.toLowerCase().startsWith("github.com/") ? "github" : "git");

  return {
    key: normalizeCanonicalKey(input.identity.canonicalKey),
    name: repoName,
    owner,
    fullName,
    url,
    path: input.matchedProject?.workspaceRoot ?? resolvedPath,
    projectId: input.matchedProject?.id,
    provider,
    score: input.score,
  };
}

function candidateFromRegisteredProject(input: {
  readonly project: OrchestrationProjectShell;
  readonly score: number;
  readonly path: Pick<Path.Path, "basename">;
}): DetectedProjectCandidate {
  if (input.project.repositoryIdentity) {
    return candidateFromIdentity({
      identity: input.project.repositoryIdentity,
      matchedProject: input.project,
      fallbackPath: input.project.workspaceRoot,
      score: input.score,
      path: input.path,
    });
  }
  const normalizedPath = normalizePathKey(input.project.workspaceRoot);
  return {
    key: normalizedPath,
    name: input.project.title.trim() || input.path.basename(input.project.workspaceRoot),
    path: input.project.workspaceRoot,
    projectId: input.project.id,
    provider: "local",
    score: input.score,
  };
}

const make = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const projectStore = yield* ProjectStore.ProjectStoreV2;
  const repositoryIdentities = yield* RepositoryIdentityResolver.RepositoryIdentityResolver;
  const eventSink = yield* EventSink.EventSinkV2;
  const ids = yield* IdAllocator.IdAllocatorV2;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const homeDir = yield* HostProcess.HomeDirectory;
  const scratchRoot = scratchFolderRoot(config.baseDir, path);

  const isScratchWorkspace = (workspaceRoot: string) =>
    normalizePathKey(path.resolve(workspaceRoot)) === normalizePathKey(scratchRoot);

  const detectForThread: SessionProjectDetector["Service"]["detectForThread"] = Effect.fn(
    "SessionProjectDetector.detectForThread",
  )(
    function* (input) {
      const record = yield* projections.getThreadRecords(
        input.threadId,
        ["runs", "checkpointScopes"],
        { latestRunLimit: RECENT_RUNS_LIMIT },
      );
      const thread = record.thread;
      const recentRunIds = record.runs.map((run) => run.id);
      const turnItems =
        recentRunIds.length === 0
          ? []
          : (yield* projections.getThreadRecords(input.threadId, ["turnItems"], {
              turnItemRunIds: recentRunIds,
              turnItemTypes: ["file_change", "command_execution", "file_search", "dynamic_tool"],
            })).turnItems;

      const allProjects = yield* projectStore.listShells();
      const nonScratchProjects = allProjects.filter(
        (project) => !isScratchWorkspace(project.workspaceRoot),
      );
      const assignedProject = allProjects.find((project) => project.id === thread.projectId);
      const assignedIsScratch =
        assignedProject !== undefined && isScratchWorkspace(assignedProject.workspaceRoot);

      const projectByCanonicalKey = new Map<string, OrchestrationProjectShell>();
      const projectByRoot = new Map<string, OrchestrationProjectShell>();
      const enrichedProjects = yield* Effect.forEach(
        nonScratchProjects,
        (project) =>
          project.repositoryIdentity !== null
            ? Effect.succeed(project)
            : repositoryIdentities.resolve(project.workspaceRoot, { refresh: false }).pipe(
                Effect.map((repositoryIdentity) => ({ ...project, repositoryIdentity })),
                Effect.orElseSucceed(() => project),
              ),
        { concurrency: RESOLVE_CONCURRENCY },
      );
      for (const project of enrichedProjects) {
        projectByRoot.set(normalizePathKey(path.resolve(project.workspaceRoot)), project);
        if (project.repositoryIdentity) {
          projectByCanonicalKey.set(
            normalizeCanonicalKey(project.repositoryIdentity.canonicalKey),
            project,
          );
        }
      }

      const matchRegisteredProject = (
        identity: RepositoryIdentity,
      ): OrchestrationProjectShell | undefined =>
        projectByCanonicalKey.get(normalizeCanonicalKey(identity.canonicalKey)) ??
        (identity.rootPath !== undefined
          ? projectByRoot.get(normalizePathKey(path.resolve(identity.rootPath)))
          : undefined);

      const findContainingProject = (dir: string): OrchestrationProjectShell | undefined => {
        const resolved = path.resolve(dir);
        let best: OrchestrationProjectShell | undefined;
        for (const project of enrichedProjects) {
          const root = path.resolve(project.workspaceRoot);
          if (
            isWithinRoot(path, resolved, root) &&
            (best === undefined || root.length > best.workspaceRoot.length)
          ) {
            best = project;
          }
        }
        return best;
      };

      const candidateDirs = new Map<string, { score: number; isLocalGitRepo: boolean }>();
      const addCandidateDir = (
        dir: string | null | undefined,
        score: number,
        isLocalGitRepo = false,
      ) => {
        if (!dir || dir.trim().length === 0) return;
        const resolved = path.resolve(expandHomePath(dir.trim(), homeDir));
        const existing = candidateDirs.get(resolved);
        if (existing) {
          existing.score += score;
          existing.isLocalGitRepo = existing.isLocalGitRepo || isLocalGitRepo;
        } else {
          candidateDirs.set(resolved, { score, isLocalGitRepo });
        }
      };

      addCandidateDir(input.cwd, ACTIVE_CWD_SCORE);
      if (thread.worktreePath && thread.worktreePath !== input.cwd) {
        addCandidateDir(thread.worktreePath, ACTIVE_CWD_SCORE);
      }

      for (const scope of record.checkpointScopes) {
        addCandidateDir(scope.repositoryPath ?? scope.cwd, CHECKPOINT_SCOPE_BASE_SCORE, true);
        if (scope.repositoryPath && scope.cwd !== scope.repositoryPath) {
          addCandidateDir(scope.cwd, CHECKPOINT_SCOPE_INCREMENT, true);
        }
      }

      if (assignedProject && !assignedIsScratch) {
        addCandidateDir(assignedProject.workspaceRoot, ASSIGNED_PROJECT_SCORE);
        for (const folder of assignedProject.trackedFolders ?? []) {
          addCandidateDir(folder.path, TRACKED_FOLDER_SCORE);
        }
      }

      const scanRoots = new Set<string>();
      if (thread.worktreePath) scanRoots.add(path.resolve(thread.worktreePath));
      if (input.cwd) scanRoots.add(path.resolve(input.cwd));
      if (assignedProject && !assignedIsScratch) {
        scanRoots.add(path.resolve(assignedProject.workspaceRoot));
      }

      for (const scanRoot of scanRoots) {
        if (isScratchWorkspace(scanRoot)) continue;
        const discovered = yield* discoverFolders(scanRoot).pipe(
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
          Effect.orElseSucceed(() => []),
        );
        for (const folder of discovered) {
          addCandidateDir(folder.path, NESTED_REPO_SCORE, true);
        }
      }

      const baseCwd =
        input.cwd ??
        thread.worktreePath ??
        (assignedProject && !assignedIsScratch ? assignedProject.workspaceRoot : null);
      const activityDirs = extractActivityDirectoryPaths({
        items: turnItems,
        baseCwd,
        homeDir,
        path,
      });

      // Collapse nested activity directories to their enclosing git repo or registered project root
      // before bounding candidates so many subdirs in one repo cannot crowd out other repos.
      const gitRootCache = new Map<string, string | null>();
      const resolveEnclosingGitRoot = Effect.fn("SessionProjectDetector.resolveEnclosingGitRoot")(
        function* (startDir: string) {
          let current = path.resolve(startDir);
          const visited: string[] = [];
          for (let depth = 0; depth <= MAX_GIT_ROOT_ASCENT_DEPTH; depth++) {
            if (gitRootCache.has(current)) {
              const cached = gitRootCache.get(current) ?? null;
              for (const entry of visited) gitRootCache.set(entry, cached);
              return cached;
            }
            visited.push(current);
            if (
              isScratchWorkspace(current) ||
              current === homeDir ||
              current === path.dirname(current)
            ) {
              break;
            }
            const hasGit = yield* fileSystem
              .exists(path.join(current, ".git"))
              .pipe(Effect.orElseSucceed(() => false));
            if (hasGit) {
              for (const entry of visited) gitRootCache.set(entry, current);
              return current;
            }
            const parent = path.dirname(current);
            if (parent === current) break;
            current = parent;
          }
          for (const entry of visited) gitRootCache.set(entry, null);
          return null;
        },
      );

      const collapsedActivityTouches = new Map<string, { touches: number; isGit: boolean }>();
      for (const [dir, touches] of activityDirs) {
        const containingProject = findContainingProject(dir);
        const gitRoot =
          containingProject !== undefined ? null : yield* resolveEnclosingGitRoot(dir);
        const targetDir = containingProject?.workspaceRoot ?? gitRoot ?? dir;
        const existing = collapsedActivityTouches.get(targetDir);
        if (existing) {
          existing.touches += touches;
          existing.isGit = existing.isGit || gitRoot !== null;
        } else {
          collapsedActivityTouches.set(targetDir, { touches, isGit: gitRoot !== null });
        }
      }
      for (const [dir, meta] of collapsedActivityTouches) {
        addCandidateDir(
          dir,
          Math.min(ACTIVITY_SCORE_CAP, meta.touches * ACTIVITY_TOUCH_MULTIPLIER),
          meta.isGit,
        );
      }

      const boundedDirs = [...candidateDirs.entries()]
        .filter(([dir]) => !isScratchWorkspace(dir))
        .toSorted((left, right) => right[1].score - left[1].score)
        .slice(0, MAX_CANDIDATE_DIRECTORIES);

      const resolvedCandidates = yield* Effect.forEach(
        boundedDirs,
        ([dir, meta]) =>
          Effect.gen(function* () {
            const exists = yield* fileSystem.stat(dir).pipe(
              Effect.map((info) => info.type === "Directory"),
              Effect.orElseSucceed(() => false),
            );
            if (!exists) return null;

            const identity = yield* repositoryIdentities
              .resolve(dir, { refresh: input.refresh ?? false })
              .pipe(Effect.orElseSucceed(() => null));
            if (identity !== null) {
              return candidateFromIdentity({
                identity,
                matchedProject: matchRegisteredProject(identity),
                fallbackPath: dir,
                score: meta.score,
                path,
              });
            }

            const containingProject = findContainingProject(dir);
            if (containingProject !== undefined) {
              return candidateFromRegisteredProject({
                project: containingProject,
                score: meta.score,
                path,
              });
            }

            const isLocalGit =
              meta.isLocalGitRepo ||
              (yield* fileSystem
                .exists(path.join(dir, ".git"))
                .pipe(Effect.orElseSucceed(() => false)));
            if (isLocalGit) {
              return {
                key: normalizePathKey(dir),
                name: path.basename(dir) || dir,
                path: dir,
                provider: "git",
                score: meta.score,
              } satisfies DetectedProjectCandidate;
            }

            return null;
          }),
        { concurrency: RESOLVE_CONCURRENCY },
      );

      return rankDetectedProjects(
        resolvedCandidates.filter(
          (candidate): candidate is DetectedProjectCandidate => candidate !== null,
        ),
      );
    },
    (effect, input) =>
      effect.pipe(
        Effect.mapError(
          (cause) =>
            new SessionProjectDetectorError({
              threadId: input.threadId,
              operation: "detect",
              cause,
            }),
        ),
      ),
  );

  const syncForThread: SessionProjectDetector["Service"]["syncForThread"] = Effect.fn(
    "SessionProjectDetector.syncForThread",
  )(
    function* (input) {
      const detected = yield* detectForThread(input);
      const thread = yield* projections.findThread(input.threadId);
      if (thread === null) return detected;
      if (detectedProjectsEqual(thread.detectedProjects, detected)) {
        return detected;
      }
      const now = yield* DateTime.now;
      const eventId = yield* ids.allocate.event({ threadId: thread.id });
      yield* eventSink.write({
        events: [
          {
            id: eventId,
            type: "thread.detected-projects-synced",
            threadId: thread.id,
            providerInstanceId: thread.providerInstanceId,
            occurredAt: now,
            payload: {
              ...thread,
              detectedProjects: [...detected],
            },
          },
        ],
      });
      return detected;
    },
    (effect, input) =>
      effect.pipe(
        Effect.mapError((cause) =>
          isSessionProjectDetectorError(cause)
            ? cause
            : new SessionProjectDetectorError({
                threadId: input.threadId,
                operation: "sync",
                cause,
              }),
        ),
      ),
  );

  const backfillActiveThreads: SessionProjectDetector["Service"]["backfillActiveThreads"] =
    Effect.fn("SessionProjectDetector.backfillActiveThreads")(function* () {
      const entries = yield* projections.listActiveThreads().pipe(Effect.orElseSucceed(() => []));
      const candidates = entries
        .filter(
          (entry) =>
            entry.lineage.parentThreadId === null &&
            !entry.lineage.sideChat &&
            !entry.lineage.workflowStep &&
            entry.settledAt === null &&
            entry.settledOverride !== "settled",
        )
        .toSorted(
          (left, right) =>
            DateTime.toEpochMillis(right.updatedAt) - DateTime.toEpochMillis(left.updatedAt),
        )
        .slice(0, BACKFILL_MAX_THREADS);

      yield* Effect.forEach(
        candidates,
        (entry) => syncForThread({ threadId: entry.id }).pipe(Effect.ignore),
        { concurrency: BACKFILL_CONCURRENCY, discard: true },
      );
    });

  return SessionProjectDetector.of({ detectForThread, syncForThread, backfillActiveThreads });
});

export const layer = Layer.effect(SessionProjectDetector, make);

export const layerWithStartupBackfill = Layer.effect(
  SessionProjectDetector,
  Effect.gen(function* () {
    const detector = yield* make;
    yield* Effect.sleep(BACKFILL_STARTUP_DELAY).pipe(
      Effect.andThen(detector.backfillActiveThreads()),
      Effect.ignore,
      Effect.forkScoped,
    );
    return detector;
  }),
);
