import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2DetectedProject } from "@t3tools/contracts/orchestrationV2";
import { describe, expect, it } from "vite-plus/test";

import type { EnvironmentProject } from "./models.ts";
import { deriveSessionMicroSummary, resolveThreadProjectDisplay } from "./sessionProjectDisplay.ts";

function makeProject(overrides: Partial<EnvironmentProject> = {}): EnvironmentProject {
  return {
    environmentId: "env-local" as EnvironmentProject["environmentId"],
    id: ProjectId.make("project-1"),
    title: "t3code",
    workspaceRoot: "/workspace/t3code",
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-01-01T00:00:00.000Z" as unknown as EnvironmentProject["createdAt"],
    updatedAt: "2026-01-01T00:00:00.000Z" as unknown as EnvironmentProject["updatedAt"],
    ...overrides,
  };
}

describe("deriveSessionMicroSummary", () => {
  it("derives a concise 2-4 word topic from thread titles", () => {
    expect(deriveSessionMicroSummary({ title: "Fix the OAuth token refresh flow in server" })).toBe(
      "OAuth token refresh flow",
    );
    expect(
      deriveSessionMicroSummary({ title: "Can you help me debug SQLite WAL lock contention?" }),
    ).toBe("Debug SQLite WAL lock");
    expect(
      deriveSessionMicroSummary({ title: "feat(web): add dark mode palette for sidebar" }),
    ).toBe("Add dark mode palette");
  });

  it("handles Spanish conversational prompts cleanly", () => {
    expect(
      deriveSessionMicroSummary({
        title: "Por favor puedes ayudarme a revisar la configuracion de nginx en produccion",
      }),
    ).toBe("Ayudarme a revisar");
    expect(
      deriveSessionMicroSummary({
        title: "Puedes arreglar el build de Docker Compose",
      }),
    ).toBe("Build de Docker Compose");
  });

  it("falls back to goal or latest visible message when title is a placeholder", () => {
    expect(
      deriveSessionMicroSummary({
        title: "New thread",
        goal: { title: "Migrate Redis cache keys" },
      }),
    ).toBe("Migrate Redis cache keys");

    expect(
      deriveSessionMicroSummary({
        title: "Untitled thread",
        latestVisibleMessage: {
          text: "Please explain Rust borrow checker lifetimes for beginners",
        },
      }),
    ).toBe("Explain Rust borrow checker");
  });

  it("returns null for empty or placeholder-only threads", () => {
    expect(deriveSessionMicroSummary({ title: "New thread" })).toBeNull();
    expect(deriveSessionMicroSummary({ title: "No project" })).toBeNull();
    expect(deriveSessionMicroSummary({ title: "   " })).toBeNull();
    expect(deriveSessionMicroSummary(null)).toBeNull();
  });

  it("preserves technical casing and strips trailing stop words", () => {
    expect(deriveSessionMicroSummary({ title: "t3code iOS sync with" })).toBe("t3code iOS sync");
    expect(deriveSessionMicroSummary({ title: "Dockerfile" })).toBe("Dockerfile");
  });
});

describe("resolveThreadProjectDisplay", () => {
  it("resolves a single assigned GitHub project", () => {
    const project = makeProject({
      repositoryIdentity: {
        canonicalKey: "github.com/alpefe/t3code",
        locator: {
          source: "git-remote",
          remoteName: "origin",
          remoteUrl: "git@github.com:AlPeFe/t3code.git",
        },
        rootPath: "/workspace/t3code",
        displayName: "AlPeFe/t3code",
        provider: "github" as never,
        owner: "AlPeFe",
        name: "t3code",
      },
    });

    const display = resolveThreadProjectDisplay({
      thread: { title: "Improve sidebar layout" },
      project,
      projectDisplayName: "t3code",
    });

    expect(display.kind).toBe("project");
    if (display.kind !== "project") return;
    expect(display.primary).toMatchObject({
      name: "t3code",
      owner: "AlPeFe",
      fullName: "AlPeFe/t3code",
      url: "https://github.com/AlPeFe/t3code",
      isGitHub: true,
      isPrimary: true,
      isAutoDetected: false,
    });
    expect(display.extraProjects).toEqual([]);
  });

  it("replaces 'No project' with auto-detected GitHub repos and supports +N multi-project", () => {
    const scratchProject = makeProject({
      id: ProjectId.make("project-scratch"),
      title: "No project",
      workspaceRoot: "/home/user/.t3/userdata/scratch",
      isScratch: true,
    });
    const detectedProjects: ReadonlyArray<OrchestrationV2DetectedProject> = [
      {
        key: "github.com/alpefe/t3code",
        name: "t3code",
        owner: "AlPeFe",
        fullName: "AlPeFe/t3code",
        url: "https://github.com/AlPeFe/t3code",
        path: "/workspace/t3code",
        provider: "github",
        isPrimary: true,
      },
      {
        key: "github.com/alpefe/hermes-agent",
        name: "hermes-agent",
        owner: "AlPeFe",
        fullName: "AlPeFe/hermes-agent",
        url: "https://github.com/AlPeFe/hermes-agent",
        path: "/workspace/hermes-agent",
        provider: "github",
      },
      {
        key: "/workspace/local-tools",
        name: "local-tools",
        path: "/workspace/local-tools",
        provider: "git",
      },
    ];

    const display = resolveThreadProjectDisplay({
      thread: { title: "Wire auto-detect across repos", detectedProjects },
      project: scratchProject,
      projectDisplayName: "No project",
    });

    expect(display.kind).toBe("project");
    if (display.kind !== "project") return;
    expect(display.primary.name).toBe("t3code");
    expect(display.primary.isGitHub).toBe(true);
    expect(display.primary.isAutoDetected).toBe(true);
    expect(display.primary.isPrimary).toBe(true);
    expect(display.extraProjects).toHaveLength(2);
    expect(display.extraProjects.map((p) => p.name)).toEqual(["hermes-agent", "local-tools"]);
    expect(display.extraProjects.every((p) => p.isPrimary === false)).toBe(true);
  });

  it("merges assigned project with extra detected projects without duplicating", () => {
    const project = makeProject({
      id: ProjectId.make("project-t3"),
      title: "t3code",
      workspaceRoot: "/workspace/t3code",
    });
    const detectedProjects: ReadonlyArray<OrchestrationV2DetectedProject> = [
      {
        key: "github.com/alpefe/t3code",
        name: "t3code",
        owner: "AlPeFe",
        fullName: "AlPeFe/t3code",
        url: "https://github.com/AlPeFe/t3code",
        path: "/workspace/t3code",
        projectId: ProjectId.make("project-t3"),
        provider: "github",
        isPrimary: true,
      },
      {
        key: "github.com/alpefe/shared-ui",
        name: "shared-ui",
        owner: "AlPeFe",
        fullName: "AlPeFe/shared-ui",
        url: "https://github.com/AlPeFe/shared-ui",
        path: "/workspace/shared-ui",
        provider: "github",
      },
    ];

    const display = resolveThreadProjectDisplay({
      thread: { title: "Sync UI tokens", detectedProjects },
      project,
      projectDisplayName: "t3code",
    });

    expect(display.kind).toBe("project");
    if (display.kind !== "project") return;
    expect(display.primary.isAutoDetected).toBe(false);
    expect(display.primary.fullName).toBe("AlPeFe/t3code");
    expect(display.extraProjects).toHaveLength(1);
    expect(display.extraProjects[0]?.name).toBe("shared-ui");
    expect(display.extraProjects[0]?.isAutoDetected).toBe(true);
  });

  it("returns micro-summary instead of 'No project' for scratch threads without repos", () => {
    const scratchProject = makeProject({
      id: ProjectId.make("project-scratch"),
      title: "No project",
      workspaceRoot: "/home/user/.t3/userdata/scratch",
      isScratch: true,
    });

    const display = resolveThreadProjectDisplay({
      thread: { title: "Compare Postgres indexing strategies" },
      project: scratchProject,
      projectDisplayName: "No project",
    });

    expect(display).toEqual({
      kind: "micro-summary",
      summary: "Compare Postgres indexing",
      primary: null,
      extraProjects: [],
      allProjects: [],
    });
  });

  it("returns none for brand-new empty scratch threads with placeholder title", () => {
    const scratchProject = makeProject({
      id: ProjectId.make("project-scratch"),
      title: "No project",
      workspaceRoot: "/home/user/.t3/userdata/scratch",
      isScratch: true,
    });

    const display = resolveThreadProjectDisplay({
      thread: { title: "New thread" },
      project: scratchProject,
      projectDisplayName: "No project",
    });

    expect(display.kind).toBe("none");
  });

  it("preserves custom user title on a renamed scratch project", () => {
    const renamedScratch = makeProject({
      id: ProjectId.make("project-scratch"),
      title: "Playground",
      hasCustomTitle: true,
      isScratch: true,
    });

    const display = resolveThreadProjectDisplay({
      thread: { title: "Quick test" },
      project: renamedScratch,
      projectDisplayName: "Playground",
    });

    expect(display.kind).toBe("project");
    if (display.kind !== "project") return;
    expect(display.primary.name).toBe("Playground");
    expect(display.primary.isAutoDetected).toBe(false);
  });
});
