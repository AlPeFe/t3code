import { MessageId, RunId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";
import { deriveMessagesTimelineRows, liveWorkEntryLabel } from "./MessagesTimeline.logic";

describe("long active tool groups", () => {
  it.each([false, true])(
    "preserves chronological order and the latest activity, expanded=%s",
    (expanded) => {
      const runId = RunId.make("long-active-run");
      const createdAt = "2026-10-12T00:00:00Z";
      const timelineEntries = Array.from({ length: 1_000 }, (_, index) => ({
        id: `work-entry-${index}`,
        kind: "work" as const,
        createdAt,
        entry: {
          id: `work-${index}`,
          createdAt,
          runId,
          label: `Tool ${index}`,
          tone: index % 2 === 0 ? ("thinking" as const) : ("tool" as const),
          itemType: index % 2 === 0 ? ("reasoning" as const) : ("command_execution" as const),
          ...(index % 2 === 0 ? { detail: `Thought ${index}` } : {}),
          toolLifecycleStatus: index === 999 ? ("inProgress" as const) : ("completed" as const),
        },
      }));
      const rows = deriveMessagesTimelineRows({
        timelineEntries,
        isWorking: true,
        runningRunId: runId,
        activeTurnStartedAt: createdAt,
        turnDiffSummaries: [],
        supportsConversationRollback: false,
        expandedWorkGroupIds: new Set(expanded ? ["work-group:work-entry-0"] : []),
      });
      const live = rows.find((row) => row.kind === "work-live");
      expect(live?.entry.id).toBe("work-999");
      expect(live && liveWorkEntryLabel(live.entry, undefined, live.active)).toContain("999");
      expect(live?.thought?.id).toBe("work-998");
      expect(live?.groupedEntries.map(({ id }) => id)).toEqual(
        timelineEntries.map(({ entry }) => entry.id),
      );
      expect(live?.groupId).toBe("work-group:work-entry-0");
      const details = rows.filter((row) => row.kind === "work");
      expect(details).toHaveLength(expanded ? 1 : 0);
      if (expanded) {
        expect(details[0]?.groupedEntries).toEqual(live?.groupedEntries);
      }
    },
  );
});

it.each([
  { status: "inProgress", label: "Running pwd" },
  { status: "completed", label: "Ran pwd" },
] as const)("labels a $status command in an active turn as $label", ({ status, label }) => {
  const runId = RunId.make("active-run");
  const createdAt = "2026-10-12T00:00:00Z";
  const rows = deriveMessagesTimelineRows({
    timelineEntries: [
      {
        id: "command",
        kind: "work",
        createdAt,
        entry: {
          id: "command",
          createdAt,
          runId,
          label: "Command",
          tone: "tool",
          itemType: "command_execution",
          command: "pwd",
          toolLifecycleStatus: status,
        },
      },
    ],
    isWorking: true,
    runningRunId: runId,
    activeTurnStartedAt: createdAt,
    turnDiffSummaries: [],
    supportsConversationRollback: false,
  });

  const row = rows.find((row) => row.kind === "work-live");
  expect(row?.active).toBe(true);
  expect(row && liveWorkEntryLabel(row.entry, undefined, row.active)).toBe(label);
});

describe("turn skill usage indicators", () => {
  const createdAt = "2026-10-12T00:00:00Z";
  const knownSkills = [
    {
      name: "ui-unslop",
      displayName: "UI Unslop",
      path: "/home/polaper/.gemini/config/skills/ui-unslop/SKILL.md",
    },
    {
      name: "research",
      displayName: "Research",
      path: "/home/polaper/.gemini/config/skills/research/SKILL.md",
    },
  ];

  it("surfaces active skills on the working row and labels SKILL.md reads cleanly", () => {
    const runId = RunId.make("skill-active-run");
    const rows = deriveMessagesTimelineRows({
      skills: knownSkills,
      timelineEntries: [
        {
          id: "user-1",
          kind: "message",
          createdAt,
          message: {
            id: MessageId.make("user-1"),
            runId: null,
            role: "user",
            text: "Aplica /research a esto",
            createdAt,
            updatedAt: createdAt,
            streaming: false,
          },
        },
        {
          id: "read-skill",
          kind: "work",
          createdAt,
          entry: {
            id: "read-skill",
            createdAt,
            runId,
            label: "Read /home/polaper/.gemini/config/skills/ui-unslop/SKILL.md",
            tone: "tool",
            itemType: "dynamic_tool",
            toolLifecycleStatus: "inProgress",
            toolData: {
              toolName: "Read",
              input: { Path: "/home/polaper/.gemini/config/skills/ui-unslop/SKILL.md" },
            },
            structuredPayload: {
              id: "item-1" as never,
              threadId: "thread-1" as never,
              runId,
              nodeId: "node-1" as never,
              providerThreadId: null,
              providerTurnId: null,
              parentItemId: null,
              ordinal: 1,
              type: "dynamic_tool",
              status: "running",
              toolName: "Read",
              title: "Read /home/polaper/.gemini/config/skills/ui-unslop/SKILL.md",
              input: { Path: "/home/polaper/.gemini/config/skills/ui-unslop/SKILL.md" },
              nativeItemRef: null,
              startedAt: DateTime.makeUnsafe(createdAt),
              completedAt: null,
              updatedAt: DateTime.makeUnsafe(createdAt),
            },
          },
        },
      ],
      isWorking: true,
      runningRunId: runId,
      activeTurnStartedAt: createdAt,
      turnDiffSummaries: [],
      supportsConversationRollback: false,
    });

    const working = rows.find((row) => row.kind === "working");
    expect(working?.usedSkills).toEqual([
      {
        name: "ui-unslop",
        displayName: "UI Unslop",
        path: "/home/polaper/.gemini/config/skills/ui-unslop/SKILL.md",
        active: true,
        source: "tool",
      },
      {
        name: "research",
        displayName: "Research",
        path: "/home/polaper/.gemini/config/skills/research/SKILL.md",
        active: true,
        source: "mention",
      },
    ]);

    const live = rows.find((row) => row.kind === "work-live");
    expect(live && liveWorkEntryLabel(live.entry, undefined, live.active)).toBe(
      "Using skill ui-unslop",
    );
  });

  it("ignores file_change edits on SKILL.md so authoring a skill does not show as using it", () => {
    const runId = RunId.make("skill-edit-run");
    const rows = deriveMessagesTimelineRows({
      skills: knownSkills,
      timelineEntries: [
        {
          id: "edit-skill",
          kind: "work",
          createdAt,
          entry: {
            id: "edit-skill",
            createdAt,
            runId,
            label: "Edited SKILL.md",
            tone: "tool",
            itemType: "file_change",
            changedFiles: ["/home/polaper/.gemini/config/skills/ui-unslop/SKILL.md"],
            toolLifecycleStatus: "completed",
          },
        },
      ],
      isWorking: true,
      runningRunId: runId,
      activeTurnStartedAt: createdAt,
      turnDiffSummaries: [],
      supportsConversationRollback: false,
    });

    const working = rows.find((row) => row.kind === "working");
    expect(working?.usedSkills).toBeUndefined();
  });
});
