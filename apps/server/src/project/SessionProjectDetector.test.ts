import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as NodePath from "@effect/platform-node/NodePath";
import { assert, describe, expect, it } from "@effect/vitest";
import {
  EventId,
  NodeId,
  ProjectId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type { RepositoryIdentity } from "@t3tools/contracts/environment";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as RepositoryIdentityResolver from "./RepositoryIdentityResolver.ts";
import * as SessionProjectDetector from "./SessionProjectDetector.ts";

function makeIdentity(input: {
  readonly canonicalKey: string;
  readonly rootPath: string;
  readonly remoteUrl: string;
  readonly displayName?: string;
  readonly owner?: string;
  readonly name?: string;
  readonly provider?: string;
}): RepositoryIdentity {
  return {
    canonicalKey: input.canonicalKey,
    locator: {
      source: "git-remote",
      remoteName: "origin",
      remoteUrl: input.remoteUrl,
    },
    rootPath: input.rootPath,
    ...(input.displayName ? { displayName: input.displayName } : {}),
    ...(input.owner ? { owner: input.owner } : {}),
    ...(input.name ? { name: input.name } : {}),
    ...(input.provider ? { provider: input.provider as never } : {}),
  };
}

describe("SessionProjectDetector pure helpers", () => {
  it("resolves GitHub and HTTPS web URLs from repository identities", () => {
    expect(
      SessionProjectDetector.resolveRepositoryWebUrl(
        makeIdentity({
          canonicalKey: "github.com/alpefe/t3code",
          rootPath: "/repos/t3code",
          remoteUrl: "git@github.com:AlPeFe/t3code.git",
          displayName: "AlPeFe/t3code",
          owner: "AlPeFe",
          name: "t3code",
          provider: "github",
        }),
      ),
    ).toBe("https://github.com/AlPeFe/t3code");

    expect(
      SessionProjectDetector.resolveRepositoryWebUrl(
        makeIdentity({
          canonicalKey: "gitlab.com/acme/platform",
          rootPath: "/repos/platform",
          remoteUrl: "https://gitlab.com/acme/platform.git",
          displayName: "acme/platform",
          provider: "gitlab",
        }),
      ),
    ).toBe("https://gitlab.com/acme/platform");
  });

  it("extracts bounded directory paths from file changes, searches, and shell commands", () => {
    const now = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");
    const baseItem = {
      threadId: ThreadId.make("thread-1"),
      runId: RunId.make("run-1"),
      nodeId: NodeId.make("node-1"),
      providerThreadId: ProviderThreadId.make("pt-1"),
      providerTurnId: ProviderTurnId.make("pturn-1"),
      nativeItemRef: null,
      parentItemId: null,
      status: "completed" as const,
      title: null,
      startedAt: now,
      completedAt: now,
      updatedAt: now,
    };
    const items: ReadonlyArray<OrchestrationV2TurnItem> = [
      {
        ...baseItem,
        id: TurnItemId.make("item-1"),
        ordinal: 1,
        type: "file_change",
        fileName: "src/app.ts",
        changes: [{ operation: "edit", path: "/repos/hermes/src/index.ts" }],
      },
      {
        ...baseItem,
        id: TurnItemId.make("item-2"),
        ordinal: 2,
        type: "command_execution",
        input: "cd /repos/shared-ui && git -C /repos/t3code status",
      },
      {
        ...baseItem,
        id: TurnItemId.make("item-3"),
        ordinal: 3,
        type: "file_search",
        results: [{ fileName: "/repos/hermes/package.json" }],
      },
      {
        ...baseItem,
        id: TurnItemId.make("item-4"),
        ordinal: 4,
        type: "dynamic_tool",
        toolName: "Read",
        title: "Read /repos/limes/src/Core/App.cs",
        input: { Path: "/repos/limes/src/Core/App.cs" },
      },
      {
        ...baseItem,
        id: TurnItemId.make("item-5"),
        ordinal: 5,
        type: "dynamic_tool",
        toolName: "Read",
        input: { Path: "/home/tester/.t3/userdata/skills/foo.md" },
      },
    ];

    const dirs = SessionProjectDetector.extractActivityDirectoryPaths({
      items,
      baseCwd: "/repos/t3code",
      homeDir: "/home/tester",
      path: {
        dirname: (value) => value.slice(0, value.lastIndexOf("/")) || "/",
        isAbsolute: (value) => value.startsWith("/"),
        resolve: (...parts) => {
          const joined = parts.reduce((acc, part) =>
            part.startsWith("/") ? part : `${acc.replace(/\/$/, "")}/${part}`,
          );
          return joined.replace(/\/+/g, "/");
        },
      },
    });

    expect(dirs.has("/repos/t3code/src")).toBe(true);
    expect(dirs.has("/repos/hermes/src")).toBe(true);
    expect(dirs.has("/repos/hermes")).toBe(true);
    expect(dirs.has("/repos/shared-ui")).toBe(true);
    expect(dirs.has("/repos/t3code")).toBe(true);
    expect(dirs.has("/repos/limes/src/Core")).toBe(true);
    expect(dirs.has("/home/tester/.t3/userdata/skills")).toBe(false);
  });

  it("ranks primary project first, merges duplicates, and preserves +N extra projects", () => {
    const ranked = SessionProjectDetector.rankDetectedProjects([
      {
        key: "github.com/alpefe/hermes",
        name: "hermes",
        owner: "AlPeFe",
        fullName: "AlPeFe/hermes",
        url: "https://github.com/AlPeFe/hermes",
        path: "/repos/hermes",
        provider: "github",
        score: 30,
      },
      {
        key: "github.com/AlPeFe/t3code",
        name: "t3code",
        owner: "AlPeFe",
        fullName: "AlPeFe/t3code",
        url: "https://github.com/AlPeFe/t3code",
        path: "/repos/t3code",
        provider: "github",
        score: 100,
      },
      {
        key: "github.com/alpefe/t3code",
        name: "t3code",
        path: "/repos/t3code",
        projectId: ProjectId.make("project-t3"),
        provider: "github",
        score: 40,
      },
      {
        key: "/repos/local-scripts",
        name: "local-scripts",
        path: "/repos/local-scripts",
        provider: "git",
        score: 20,
      },
    ]);

    expect(ranked).toHaveLength(3);
    expect(ranked[0]).toMatchObject({
      key: "github.com/alpefe/t3code",
      name: "t3code",
      fullName: "AlPeFe/t3code",
      url: "https://github.com/AlPeFe/t3code",
      projectId: ProjectId.make("project-t3"),
      isPrimary: true,
    });
    expect(ranked[1]?.name).toBe("hermes");
    expect(ranked[1]?.isPrimary).toBeUndefined();
    expect(ranked[2]?.name).toBe("local-scripts");
    expect(ranked[2]?.isPrimary).toBeUndefined();
  });
});

describe("SessionProjectDetector service", () => {
  const makeTestLayer = (
    baseDir: string,
    identitiesByPrefix: ReadonlyMap<string, RepositoryIdentity>,
  ) => {
    const db = SqlitePersistence.layerMemory;
    const cryptoAndFs = Layer.mergeAll(NodeCrypto.layer, NodeFileSystem.layer, NodePath.layer);
    const config = ServerConfig.layerTest(baseDir, baseDir);
    const stores = Layer.mergeAll(EventStore.layer, ProjectionStore.layer, ProjectStore.layer).pipe(
      Layer.provide(Layer.merge(db, cryptoAndFs)),
    );
    const sink = EventSink.layer.pipe(Layer.provide(Layer.merge(stores, db)));
    const ids = IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layer));
    const resolver = Layer.succeed(RepositoryIdentityResolver.RepositoryIdentityResolver, {
      resolve: (cwd) =>
        Effect.sync(() => {
          for (const [prefix, identity] of identitiesByPrefix) {
            if (cwd === prefix || cwd.startsWith(`${prefix}/`)) {
              return identity;
            }
          }
          return null;
        }),
    });
    const baseDeps = Layer.mergeAll(stores, sink, ids, resolver, config).pipe(
      Layer.provideMerge(cryptoAndFs),
    );
    const detector = SessionProjectDetector.layer.pipe(Layer.provide(baseDeps));
    return Layer.mergeAll(baseDeps, detector);
  };

  it.effect(
    "detects GitHub repos in a scratch worktree + activity, matches registered projects, and syncs without bumping updatedAt",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-autodetect-" });
          const scratchRoot = path.join(baseDir, "scratch");
          const scratchWorktree = path.join(scratchRoot, "session-worktree");
          const nestedRepo = path.join(scratchWorktree, "t3code");
          const registeredRepo = path.join(baseDir, "projects", "t3code");
          const secondRepo = path.join(baseDir, "projects", "hermes-agent");

          yield* fs.makeDirectory(path.join(nestedRepo, ".git"), { recursive: true });
          yield* fs.makeDirectory(registeredRepo, { recursive: true });
          yield* fs.makeDirectory(path.join(secondRepo, "src"), { recursive: true });

          const t3Identity = makeIdentity({
            canonicalKey: "github.com/alpefe/t3code",
            rootPath: nestedRepo,
            remoteUrl: "git@github.com:AlPeFe/t3code.git",
            displayName: "AlPeFe/t3code",
            owner: "AlPeFe",
            name: "t3code",
            provider: "github",
          });
          const hermesIdentity = makeIdentity({
            canonicalKey: "github.com/alpefe/hermes-agent",
            rootPath: secondRepo,
            remoteUrl: "https://github.com/AlPeFe/hermes-agent.git",
            displayName: "AlPeFe/hermes-agent",
            owner: "AlPeFe",
            name: "hermes-agent",
            provider: "github",
          });

          const identities = new Map<string, RepositoryIdentity>([
            [nestedRepo, t3Identity],
            [registeredRepo, { ...t3Identity, rootPath: registeredRepo }],
            [secondRepo, hermesIdentity],
          ]);

          yield* Effect.gen(function* () {
            const projects = yield* ProjectStore.ProjectStoreV2;
            const sink = yield* EventSink.EventSinkV2;
            const projections = yield* ProjectionStore.ProjectionStoreV2;
            const detector = yield* SessionProjectDetector.SessionProjectDetector;

            const createdAt = DateTime.makeUnsafe("2026-01-01T10:00:00.000Z");
            const createdAtIso = DateTime.formatIso(createdAt);
            const scratchProjectId = ProjectId.make("project:scratch");
            const registeredProjectId = ProjectId.make("project:t3code");
            const threadId = ThreadId.make("thread:scratch-multi");
            const runId = RunId.make("run:1");

            yield* projects.apply({
              sequence: 1,
              eventId: EventId.make("evt:proj-scratch"),
              aggregateKind: "project",
              aggregateId: scratchProjectId,
              occurredAt: createdAtIso,
              commandId: null,
              causationEventId: null,
              correlationId: null,
              metadata: {},
              type: "project.created",
              payload: {
                projectId: scratchProjectId,
                title: "No project",
                workspaceRoot: scratchRoot,
                defaultModelSelection: null,
                scripts: [],
                createdAt: createdAtIso,
                updatedAt: createdAtIso,
              },
            });
            yield* projects.apply({
              sequence: 2,
              eventId: EventId.make("evt:proj-t3code"),
              aggregateKind: "project",
              aggregateId: registeredProjectId,
              occurredAt: createdAtIso,
              commandId: null,
              causationEventId: null,
              correlationId: null,
              metadata: {},
              type: "project.created",
              payload: {
                projectId: registeredProjectId,
                title: "t3code",
                workspaceRoot: registeredRepo,
                defaultModelSelection: null,
                scripts: [],
                createdAt: createdAtIso,
                updatedAt: createdAtIso,
              },
            });

            yield* sink.write({
              events: [
                {
                  id: EventId.make("evt:thread-created"),
                  type: "thread.created",
                  threadId,
                  occurredAt: createdAt,
                  payload: {
                    id: threadId,
                    projectId: scratchProjectId,
                    title: "Fix multi-repo sync",
                    providerInstanceId: ProviderInstanceId.make("codex"),
                    modelSelection: {
                      instanceId: ProviderInstanceId.make("codex"),
                      model: "gpt-5.4",
                    },
                    runtimeMode: "full-access",
                    interactionMode: "default",
                    branch: null,
                    worktreePath: scratchWorktree,
                    activeProviderThreadId: null,
                    lineage: {
                      parentThreadId: null,
                      relationshipToParent: null,
                      rootThreadId: threadId,
                    },
                    forkedFrom: null,
                    createdBy: "user",
                    creationSource: "web",
                    createdAt,
                    updatedAt: createdAt,
                    archivedAt: null,
                    settledOverride: null,
                    settledAt: null,
                    lastVisitedAt: null,
                    deletedAt: null,
                  },
                },
                {
                  id: EventId.make("evt:run-created"),
                  type: "run.created",
                  threadId,
                  runId,
                  occurredAt: createdAt,
                  payload: {
                    id: runId,
                    threadId,
                    ordinal: 1,
                    providerInstanceId: ProviderInstanceId.make("codex"),
                    modelSelection: {
                      instanceId: ProviderInstanceId.make("codex"),
                      model: "gpt-5.4",
                    },
                    providerThreadId: null,
                    userMessageId: "msg:1" as never,
                    rootNodeId: null,
                    activeAttemptId: null,
                    status: "completed",
                    requestedAt: createdAt,
                    startedAt: createdAt,
                    completedAt: createdAt,
                    checkpointId: null,
                    contextHandoffId: null,
                  },
                },
                {
                  id: EventId.make("evt:item-edit"),
                  type: "turn-item.updated",
                  threadId,
                  runId,
                  occurredAt: createdAt,
                  payload: {
                    id: TurnItemId.make("item:1"),
                    threadId,
                    runId,
                    nodeId: NodeId.make("node:1"),
                    providerThreadId: ProviderThreadId.make("pt:1"),
                    providerTurnId: ProviderTurnId.make("pturn:1"),
                    nativeItemRef: null,
                    parentItemId: null,
                    ordinal: 1,
                    status: "completed",
                    title: null,
                    type: "file_change",
                    fileName: path.join(secondRepo, "src", "main.ts"),
                    startedAt: createdAt,
                    completedAt: createdAt,
                    updatedAt: createdAt,
                  },
                },
              ],
            });

            const detected = yield* detector.syncForThread({ threadId, cwd: nestedRepo });
            expect(detected).toHaveLength(2);
            expect(detected[0]).toMatchObject({
              key: "github.com/alpefe/t3code",
              name: "t3code",
              fullName: "AlPeFe/t3code",
              url: "https://github.com/AlPeFe/t3code",
              projectId: registeredProjectId,
              provider: "github",
              isPrimary: true,
            });
            expect(detected[1]).toMatchObject({
              key: "github.com/alpefe/hermes-agent",
              name: "hermes-agent",
              fullName: "AlPeFe/hermes-agent",
              url: "https://github.com/AlPeFe/hermes-agent",
              provider: "github",
            });

            const shell = yield* projections.getThreadShell(threadId);
            assert.isNotNull(shell);
            expect(shell.detectedProjects).toEqual(detected);
            // Syncing detected projects must preserve thread activity timestamp.
            expect(DateTime.formatIso(shell.updatedAt)).toBe(DateTime.formatIso(createdAt));

            // Re-running sync with identical state is a no-op.
            const events = yield* EventStore.EventStoreV2;
            const seqBefore = yield* events.latestSequence({ threadId });
            yield* detector.syncForThread({ threadId, cwd: nestedRepo });
            const seqAfter = yield* events.latestSequence({ threadId });
            expect(seqAfter).toBe(seqBefore);
          }).pipe(Effect.provide(makeTestLayer(baseDir, identities)));
        }).pipe(Effect.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer))),
      ),
  );

  it.effect("returns empty detectedProjects for a plain scratch session with no git repos", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-scratch-empty-" });
        const scratchRoot = path.join(baseDir, "scratch");
        const scratchWorktree = path.join(scratchRoot, "brainstorm-notes");
        yield* fs.makeDirectory(scratchWorktree, { recursive: true });

        yield* Effect.gen(function* () {
          const projects = yield* ProjectStore.ProjectStoreV2;
          const sink = yield* EventSink.EventSinkV2;
          const detector = yield* SessionProjectDetector.SessionProjectDetector;

          const createdAt = DateTime.makeUnsafe("2026-01-01T10:00:00.000Z");
          const createdAtIso = DateTime.formatIso(createdAt);
          const scratchProjectId = ProjectId.make("project:scratch");
          const threadId = ThreadId.make("thread:scratch-plain");

          yield* projects.apply({
            sequence: 1,
            eventId: EventId.make("evt:plain-proj-scratch"),
            aggregateKind: "project",
            aggregateId: scratchProjectId,
            occurredAt: createdAtIso,
            commandId: null,
            causationEventId: null,
            correlationId: null,
            metadata: {},
            type: "project.created",
            payload: {
              projectId: scratchProjectId,
              title: "No project",
              workspaceRoot: scratchRoot,
              defaultModelSelection: null,
              scripts: [],
              createdAt: createdAtIso,
              updatedAt: createdAtIso,
            },
          });

          yield* sink.write({
            events: [
              {
                id: EventId.make("evt:plain-created"),
                type: "thread.created",
                threadId,
                occurredAt: createdAt,
                payload: {
                  id: threadId,
                  projectId: scratchProjectId,
                  title: "Explain Rust async pinning",
                  providerInstanceId: ProviderInstanceId.make("codex"),
                  modelSelection: {
                    instanceId: ProviderInstanceId.make("codex"),
                    model: "gpt-5.4",
                  },
                  runtimeMode: "full-access",
                  interactionMode: "default",
                  branch: null,
                  worktreePath: scratchWorktree,
                  activeProviderThreadId: null,
                  lineage: {
                    parentThreadId: null,
                    relationshipToParent: null,
                    rootThreadId: threadId,
                  },
                  forkedFrom: null,
                  createdBy: "user",
                  creationSource: "web",
                  createdAt,
                  updatedAt: createdAt,
                  archivedAt: null,
                  settledOverride: null,
                  settledAt: null,
                  lastVisitedAt: null,
                  deletedAt: null,
                },
              },
            ],
          });

          const detected = yield* detector.detectForThread({ threadId, cwd: scratchWorktree });
          expect(detected).toEqual([]);
        }).pipe(Effect.provide(makeTestLayer(baseDir, new Map())));
      }).pipe(Effect.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer))),
    ),
  );
});
