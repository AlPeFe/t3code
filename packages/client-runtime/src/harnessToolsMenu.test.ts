import type {
  AgentMcpServer,
  AgentToolsList,
  ThreadToolOverrides,
} from "@t3tools/contracts/agentTools";
import { McpServerName } from "@t3tools/contracts/agentTools";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";

import {
  buildHarnessToolsCatalog,
  filterHarnessTools,
  toggleThreadToolOverride,
} from "./harnessToolsMenu.ts";
import type { McpServerFailure } from "./toolsSettings.ts";

const claude = ProviderInstanceId.make("claudeAgent");
const codex = ProviderInstanceId.make("codex");
const claudeDriver = ProviderDriverKind.make("claudeAgent");
const codexDriver = ProviderDriverKind.make("codex");

const settings: Pick<
  ServerSettings,
  "mcpServers" | "disabledAgentMcpServers" | "projectSettingsOverrides"
> = {
  ...DEFAULT_SERVER_SETTINGS,
  mcpServers: {
    github: {
      enabled: true,
      transport: { type: "http", url: "https://api.github.com/mcp", headers: [] },
    },
    docs: {
      enabled: false,
      transport: { type: "stdio", command: "npx", args: ["docs-mcp"], env: [] },
    },
  },
  disabledAgentMcpServers: ["disabled-agent-mcp"],
};

const toolsList: AgentToolsList = {
  mcpServers: [
    {
      name: McpServerName.make("github"),
      summary: "https://api.github.com/mcp",
      definedBy: "settings",
      settingsEnabled: true,
      enabled: true,
    },
    {
      name: McpServerName.make("docs"),
      summary: "npx docs-mcp",
      definedBy: "project",
      settingsEnabled: false,
      enabled: false,
    },
  ],
  skills: [
    {
      name: "research",
      description: "Practical external web and GitHub research with citations.",
      providers: [claude, codex],
      settingsEnabled: true,
      enabled: true,
    },
    {
      name: "codex-only",
      description: "Codex-specific refactoring checklist.",
      providers: [codex],
      settingsEnabled: true,
      enabled: true,
    },
    {
      name: "security-audit",
      description: "AppSec hardening and diff review.",
      providers: [claude],
      settingsEnabled: false,
      enabled: false,
    },
  ],
};

const agentMcpServers: ReadonlyArray<AgentMcpServer> = [
  {
    name: "github",
    transport: { type: "http", url: "https://api.github.com/mcp", headers: [] },
    valuesToEnter: [],
    dropped: [],
    sources: [{ agent: "Claude", driver: claudeDriver, file: "~/.claude.json" }],
    icon: "data:image/png;base64,github-icon",
  },
  {
    name: "linear",
    transport: { type: "http", url: "https://mcp.linear.app", headers: [] },
    valuesToEnter: [],
    dropped: [],
    sources: [{ agent: "Claude", driver: claudeDriver, file: "~/.claude.json" }],
    icon: "data:image/png;base64,linear-icon",
  },
  {
    name: "disabled-agent-mcp",
    transport: { type: "stdio", command: "node", args: ["mcp.js"], env: [] },
    valuesToEnter: [],
    dropped: [],
    sources: [{ agent: "Codex", driver: codexDriver, file: "~/.codex/config.toml" }],
  },
];

const mcpFailures: ReadonlyArray<McpServerFailure> = [
  {
    name: "linear",
    definedBy: "agent",
    projectId: null,
    canDisable: true,
    instanceId: claude,
    provider: "Claude",
  },
];

describe("buildHarnessToolsCatalog", () => {
  it("merges T3 tools, agent-native MCP servers, live thread overrides, icons, and failures", () => {
    const overrides: ThreadToolOverrides = {
      skills: { "security-audit": true },
      mcpServers: { docs: true },
    };

    const catalog = buildHarnessToolsCatalog({
      toolsList,
      agentMcpServers,
      settings,
      threadToolOverrides: overrides,
      mcpFailures,
      mcpIcons: { github: "data:image/png;base64,t3-github-icon" },
      selectedInstanceId: claude,
      selectedDriver: claudeDriver,
      isServerThread: true,
      canOperateThread: true,
    });

    // Skills sorted: active harness first, enabled before disabled, then alphabetical.
    expect(catalog.skills.map((skill) => [skill.name, skill.enabled, skill.overridden])).toEqual([
      ["research", true, false],
      ["security-audit", true, true],
      ["codex-only", true, false],
    ]);

    // Agent-native `github` is deduplicated against T3 `github`; `linear` bubbles to top due to failure.
    expect(
      catalog.mcpServers.map((server) => [
        server.name,
        server.sourceKind,
        server.enabled,
        server.canToggleInThread,
        server.failures.length,
      ]),
    ).toEqual([
      ["linear", "agent", true, false, 1],
      ["docs", "project", true, true, 0],
      ["github", "settings", true, true, 0],
      ["disabled-agent-mcp", "agent", false, false, 0],
    ]);

    const github = catalog.mcpServers.find((server) => server.name === "github");
    expect(github?.icon).toBe("data:image/png;base64,t3-github-icon");
    expect(github?.command).toBe(false);
    expect(catalog.mcpServers.find((server) => server.name === "docs")?.command).toBe(true);

    expect(catalog.enabledSkillCount).toBe(3);
    expect(catalog.activeHarnessEnabledSkillCount).toBe(2);
    expect(catalog.enabledMcpCount).toBe(3);
    expect(catalog.activeHarnessEnabledMcpCount).toBe(3);
    expect(catalog.errorCount).toBe(1);
    expect(catalog.overrideCount).toBe(2);
  });

  it("disables per-thread toggling on draft threads or read-only sessions", () => {
    const catalog = buildHarnessToolsCatalog({
      toolsList,
      agentMcpServers: [],
      settings,
      threadToolOverrides: undefined,
      mcpFailures: [],
      mcpIcons: undefined,
      selectedInstanceId: claude,
      selectedDriver: claudeDriver,
      isServerThread: false,
      canOperateThread: true,
    });

    expect(catalog.skills.every((skill) => !skill.canToggleInThread)).toBe(true);
    expect(catalog.mcpServers.every((server) => !server.canToggleInThread)).toBe(true);
  });
});

describe("filterHarnessTools", () => {
  const catalog = buildHarnessToolsCatalog({
    toolsList,
    agentMcpServers,
    settings,
    threadToolOverrides: undefined,
    mcpFailures: [],
    mcpIcons: undefined,
    selectedInstanceId: claude,
    selectedDriver: claudeDriver,
    isServerThread: true,
    canOperateThread: true,
  });

  it("filters by tab, search query across name/description/provider, and active harness", () => {
    const providerLabels = new Map<ProviderInstanceId, string>([
      [claude, "Claude"],
      [codex, "Codex"],
    ]);

    const allClaude = filterHarnessTools({
      catalog,
      tab: "all",
      query: "",
      onlyActiveHarness: true,
      providerLabelsByInstanceId: providerLabels,
    });
    expect(allClaude.skills.map((skill) => skill.name)).toEqual(["research", "security-audit"]);
    expect(allClaude.mcpServers.map((server) => server.name)).toEqual(["github", "docs", "linear"]);

    const searchByDescription = filterHarnessTools({
      catalog,
      tab: "all",
      query: "citations",
      onlyActiveHarness: false,
      providerLabelsByInstanceId: providerLabels,
    });
    expect(searchByDescription.skills.map((skill) => skill.name)).toEqual(["research"]);
    expect(searchByDescription.mcpServers).toEqual([]);

    const mcpTabSearch = filterHarnessTools({
      catalog,
      tab: "mcp",
      query: "linear",
      onlyActiveHarness: false,
      providerLabelsByInstanceId: providerLabels,
    });
    expect(mcpTabSearch.skills).toEqual([]);
    expect(mcpTabSearch.mcpServers.map((server) => server.name)).toEqual(["linear"]);
    expect(mcpTabSearch.matchingSkillCount).toBe(0);
    expect(mcpTabSearch.matchingMcpCount).toBe(1);
  });
});

describe("toggleThreadToolOverride", () => {
  it("adds an override when differing from settings and removes it when returning to settings", () => {
    const step1 = toggleThreadToolOverride({
      current: undefined,
      kind: "skill",
      name: "Research",
      settingsEnabled: true,
      nextEnabled: false,
    });
    expect(step1).toEqual({ skills: { Research: false } });

    const step2 = toggleThreadToolOverride({
      current: step1,
      kind: "skill",
      name: "research",
      settingsEnabled: true,
      nextEnabled: true,
    });
    expect(step2).toEqual({});

    const step3 = toggleThreadToolOverride({
      current: { skills: { research: false } },
      kind: "mcp",
      name: "docs",
      settingsEnabled: false,
      nextEnabled: true,
    });
    expect(step3).toEqual({ skills: { research: false }, mcpServers: { docs: true } });

    const step4 = toggleThreadToolOverride({
      current: step3,
      kind: "mcp",
      name: "docs",
      settingsEnabled: false,
      nextEnabled: false,
    });
    expect(step4).toEqual({ skills: { research: false } });
  });
});
