import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { sameThreadGroup } from "@t3tools/contracts/orchestrationV2";
import { describe, expect, it } from "vite-plus/test";

import {
  createListedThreadGroupsCache,
  createThreadGroupDestinationsCache,
  filterProjectMatchingGroups,
  sortThreadGroupsForProject,
  resolveThreadProjectGroupIdentity,
  stripThreadGroupTag,
  threadGroupDestinations,
  threadGroupTag,
} from "./threadGroups.ts";

describe("threadGroupDestinations", () => {
  it("offers a new thread only where one can start, and names machines when they differ", () => {
    const local = EnvironmentId.make("local");
    const remote = EnvironmentId.make("remote");
    const offline = EnvironmentId.make("offline");
    const web = ProjectId.make("web");
    const destinations = (members: ReadonlyArray<readonly [EnvironmentId, string]>) =>
      threadGroupDestinations({
        members: members.map(([environmentId, projectId]) => ({
          environmentId,
          projectId: ProjectId.make(projectId),
        })),
        // The offline machine and the archived project take no new thread.
        projectLabel: ({ environmentId, projectId }) =>
          environmentId === offline || projectId === "archived" ? null : `Project ${projectId}`,
        environmentLabel: (environmentId) => `Machine ${environmentId}`,
      });

    // One place to start: the menu item opens its draft with no submenu.
    expect(
      destinations([
        [local, "web"],
        [local, "web"],
        [offline, "web"],
        [local, "archived"],
      ]),
    ).toEqual([
      {
        projectRef: { environmentId: local, projectId: web },
        projectLabel: "Project web",
        environmentLabel: null,
      },
    ]);
    expect(
      destinations([
        [local, "web"],
        [remote, "web"],
      ]).map((destination) => `${destination.projectLabel} on ${destination.environmentLabel}`),
    ).toEqual(["Project web on Machine local", "Project web on Machine remote"]);
  });

  it("keeps a group's destinations while they stay the same", () => {
    const local = EnvironmentId.make("local");
    const member = (groupId: string, projectId: string, archivedAt: string | null = null) => ({
      group: { id: groupId, name: groupId },
      archivedAt,
      environmentId: local,
      projectId: ProjectId.make(projectId),
    });
    const read = createThreadGroupDestinationsCache();
    const options = {
      projectLabel: ({ projectId }: { projectId: string }) => `Project ${projectId}`,
      environmentLabel: () => null,
    };
    const first = read({ ...options, threads: [member("A", "web"), member("B", "api")] });
    // A new member in an existing project, and a change to another group, keep A's array.
    const second = read({
      ...options,
      threads: [member("A", "web"), member("A", "web"), member("B", "docs")],
    });
    expect(second("A")).toBe(first("A"));
    expect(second("B").map((destination) => destination.projectLabel)).toEqual(["Project docs"]);
    // Archived members offer no destination.
    expect(read({ ...options, threads: [member("A", "web", "2026-01-01")] })("A")).toEqual([]);
  });
});

describe("project-scoped thread groups and per-thread tags", () => {
  it("normalizes and strips per-thread tags when listing or sharing groups", () => {
    expect(threadGroupTag("  Backend  API \n")).toBe("Backend API");
    expect(threadGroupTag("   ")).toBeNull();
    expect(threadGroupTag("a".repeat(40))).toHaveLength(32);

    const stripped = stripThreadGroupTag({
      id: "grp-1",
      name: "limes",
      projectKey: "github.com/alpefe/limes",
      tag: "Backend",
    });
    expect(stripped).toEqual({
      id: "grp-1",
      name: "limes",
      projectKey: "github.com/alpefe/limes",
    });

    const readListed = createListedThreadGroupsCache();
    const listed = readListed([
      {
        group: { id: "grp-1", name: "limes", projectKey: "github.com/alpefe/limes", tag: "UI" },
        archivedAt: null,
        settledOverride: null,
      },
    ]);
    expect(listed).toEqual([{ id: "grp-1", name: "limes", projectKey: "github.com/alpefe/limes" }]);
  });

  it("resolves project grouping identity and filters existing groups to the matching project", () => {
    const local = EnvironmentId.make("local");
    const projectId = ProjectId.make("proj-limes");
    const identity = resolveThreadProjectGroupIdentity({
      thread: {
        environmentId: local,
        projectId,
        title: "Sprint 26",
        detectedProjects: [
          {
            key: "github.com/alpefe/limes",
            name: "limes",
            path: "/repos/limes",
            provider: "github",
            isPrimary: true,
          },
        ],
      },
      project: null,
    });
    expect(identity).toEqual({
      projectKey: "github.com/alpefe/limes",
      projectName: "limes",
    });

    const matched = filterProjectMatchingGroups(
      [
        { id: "g-1", name: "limes", projectKey: "github.com/alpefe/limes" },
        { id: "g-2", name: "limes" },
        { id: "g-3", name: "t3code", projectKey: "github.com/alpefe/t3code" },
      ],
      identity,
    );
    expect(matched.map((g) => g.id)).toEqual(["g-1", "g-2"]);

    const sorted = sortThreadGroupsForProject(
      [
        { id: "g-3", name: "t3code", projectKey: "github.com/alpefe/t3code" },
        { id: "g-1", name: "limes", projectKey: "github.com/alpefe/limes" },
        { id: "g-2", name: "limes" },
      ],
      identity,
    );
    expect(sorted.map((g) => g.id)).toEqual(["g-1", "g-2", "g-3"]);

    expect(
      stripThreadGroupTag({
        id: "g-1",
        name: "limes",
        projectKey: "github.com/alpefe/limes",
        tag: "UI",
        tagIcon: { kind: "lucide", name: "sparkles", color: "violet" },
      }),
    ).toEqual({
      id: "g-1",
      name: "limes",
      projectKey: "github.com/alpefe/limes",
    });

    expect(
      sameThreadGroup(
        {
          id: "g-1",
          name: "limes",
          tag: "UI",
          tagIcon: { kind: "lucide", name: "sparkles", color: "violet" },
        },
        {
          id: "g-1",
          name: "limes",
          tag: "UI",
          tagIcon: { kind: "lucide", name: "bug", color: "rose" },
        },
      ),
    ).toBe(false);
  });
});
