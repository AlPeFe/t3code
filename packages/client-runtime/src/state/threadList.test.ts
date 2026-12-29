import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import type { EnvironmentThreadShell } from "./models.ts";
import { partitionThreadList } from "./threadList.ts";

function shell(
  id: string,
  snoozedUntil: string | null,
  overrides: Partial<EnvironmentThreadShell> = {},
): EnvironmentThreadShell {
  const thread: Partial<EnvironmentThreadShell> = {
    id: ThreadId.make(id),
    environmentId: EnvironmentId.make("env-a"),
    projectId: ProjectId.make("project-a"),
    title: id,
    createdAt: "2026-04-10T00:00:00.000Z",
    updatedAt: "2026-04-10T00:00:00.000Z",
    archivedAt: null,
    pinnedAt: null,
    settledOverride: null,
    latestUserMessageAt: null,
    latestRun: null,
    runtime: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: ThreadId.make(id) },
    snoozedUntil,
    ...overrides,
  };
  return thread as EnvironmentThreadShell;
}

describe("partitionThreadList", () => {
  it("orders snoozed threads by wake time, missing or invalid wakes first, ties in input order", () => {
    const partition = partitionThreadList({
      threads: [
        shell("late", "2026-04-12T09:00:00.000Z"),
        shell("tie-a", "2026-04-11T09:00:00.000Z"),
        shell("invalid", "not a date"),
        shell("early", "2026-04-10T13:00:00.000Z"),
        shell("tie-b", "2026-04-11T09:00:00.000Z"),
        shell("missing", null),
      ],
      now: "2026-04-10T12:00:00.000Z",
      overrideThread: (thread) => ({ section: "snoozed", thread }),
    });

    expect(partition.snoozedThreads.map((thread) => thread.id)).toEqual([
      "invalid",
      "missing",
      "early",
      "tie-a",
      "tie-b",
      "late",
    ]);
  });

  it("orders active threads according to activeSortOrder (lastUsed, manual, newest)", () => {
    const oldestMostActive = shell("oldest-most-active", null, {
      createdAt: "2026-04-01T08:00:00.000Z",
      updatedAt: "2026-04-01T08:00:00.000Z",
      activeOrderKey: "z",
      latestRun: {
        runId: RunId.make("run-1"),
        status: "completed",
        assistantMessageId: null,
        requestedAt: "2026-04-10T11:00:00.000Z",
        startedAt: "2026-04-10T11:00:00.000Z",
        completedAt: "2026-04-10T11:55:00.000Z",
      },
    });
    const manuallyFirst = shell("manual-first", null, {
      createdAt: "2026-04-05T08:00:00.000Z",
      updatedAt: "2026-04-05T08:00:00.000Z",
      activeOrderKey: "a",
    });
    const newestIdle = shell("newest-idle", null, {
      createdAt: "2026-04-10T10:00:00.000Z",
      updatedAt: "2026-04-10T10:00:00.000Z",
      activeOrderKey: "m",
    });
    const threads = [manuallyFirst, oldestMostActive, newestIdle];
    const now = "2026-04-10T12:00:00.000Z";

    expect(
      partitionThreadList({ threads, now, activeSortOrder: "lastUsed" }).activeThreads.map(
        (t) => t.id,
      ),
    ).toEqual(["oldest-most-active", "newest-idle", "manual-first"]);

    expect(
      partitionThreadList({ threads, now, activeSortOrder: "manual" }).activeThreads.map(
        (t) => t.id,
      ),
    ).toEqual(["manual-first", "newest-idle", "oldest-most-active"]);

    expect(
      partitionThreadList({ threads, now, activeSortOrder: "newest" }).activeThreads.map(
        (t) => t.id,
      ),
    ).toEqual(["newest-idle", "manual-first", "oldest-most-active"]);
  });
});
