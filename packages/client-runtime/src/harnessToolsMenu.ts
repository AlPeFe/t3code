import {
  mcpServerTransportSummary,
  type AgentMcpServer,
  type AgentMcpServerSource,
  type AgentToolsList,
  type AgentToolsMcpServer,
  type AgentToolsSkill,
  type ThreadToolOverrides,
} from "@t3tools/contracts/agentTools";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { isAgentMcpServerOff } from "@t3tools/shared/agentTools";

import { providerSkillSearchText } from "./providerSkills.ts";
import { isAgentMcpServerInT3, type McpServerFailure } from "./toolsSettings.ts";

export type HarnessToolsTab = "all" | "skills" | "mcp";

export interface HarnessToolSkillItem {
  readonly kind: "skill";
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly providers: ReadonlyArray<ProviderInstanceId>;
  readonly activeForSelectedProvider: boolean;
  readonly settingsEnabled: boolean;
  readonly enabled: boolean;
  readonly overridden: boolean;
  readonly canToggleInThread: boolean;
}

export interface HarnessToolMcpItem {
  readonly kind: "mcp";
  readonly id: string;
  readonly name: string;
  readonly summary: string;
  readonly sourceKind: "settings" | "project" | "agent";
  readonly command: boolean;
  readonly icon: string | undefined;
  readonly sources: ReadonlyArray<AgentMcpServerSource>;
  readonly activeForSelectedProvider: boolean;
  readonly settingsEnabled: boolean;
  readonly enabled: boolean;
  readonly overridden: boolean;
  readonly canToggleInThread: boolean;
  readonly failures: ReadonlyArray<McpServerFailure>;
  readonly unsupported?: "sse";
}

export interface HarnessToolsCatalog {
  readonly skills: ReadonlyArray<HarnessToolSkillItem>;
  readonly mcpServers: ReadonlyArray<HarnessToolMcpItem>;
  readonly enabledSkillCount: number;
  readonly enabledMcpCount: number;
  readonly activeHarnessEnabledSkillCount: number;
  readonly activeHarnessEnabledMcpCount: number;
  readonly errorCount: number;
  readonly overrideCount: number;
}

export interface BuildHarnessToolsCatalogInput {
  readonly toolsList: AgentToolsList | null;
  readonly agentMcpServers: ReadonlyArray<AgentMcpServer> | null;
  readonly settings: Pick<
    ServerSettings,
    "mcpServers" | "disabledAgentMcpServers" | "projectSettingsOverrides"
  > | null;
  readonly threadToolOverrides: ThreadToolOverrides | undefined;
  readonly mcpFailures: ReadonlyArray<McpServerFailure>;
  readonly mcpIcons: Readonly<Record<string, string>> | undefined;
  readonly selectedInstanceId: ProviderInstanceId | null;
  readonly selectedDriver: ProviderDriverKind | null;
  readonly isServerThread: boolean;
  readonly canOperateThread: boolean;
}

function findOverrideCaseInsensitive(
  overrides: Readonly<Record<string, boolean>> | undefined,
  name: string,
): boolean | undefined {
  if (overrides === undefined) return undefined;
  if (Object.hasOwn(overrides, name)) return overrides[name];
  const lowered = name.toLowerCase();
  for (const [key, value] of Object.entries(overrides)) {
    if (key.toLowerCase() === lowered) return value;
  }
  return undefined;
}

function resolveSkillEnabled(
  skill: AgentToolsSkill,
  overrides: ThreadToolOverrides | undefined,
): boolean {
  const live = findOverrideCaseInsensitive(overrides?.skills, skill.name);
  if (live !== undefined) return live;
  return overrides === undefined ? skill.enabled : skill.settingsEnabled;
}

function resolveMcpEnabled(
  server: AgentToolsMcpServer,
  overrides: ThreadToolOverrides | undefined,
): boolean {
  const live =
    overrides?.mcpServers !== undefined && Object.hasOwn(overrides.mcpServers, server.name)
      ? overrides.mcpServers[server.name]
      : undefined;
  if (live !== undefined) return live;
  return overrides === undefined ? server.enabled : server.settingsEnabled;
}

function isCommandSummary(summary: string): boolean {
  return !/^https?:\/\//i.test(summary.trim());
}

function compareSkills(left: HarnessToolSkillItem, right: HarnessToolSkillItem): number {
  if (left.activeForSelectedProvider !== right.activeForSelectedProvider) {
    return left.activeForSelectedProvider ? -1 : 1;
  }
  if (left.enabled !== right.enabled) return left.enabled ? -1 : 1;
  return left.name.localeCompare(right.name);
}

function compareMcpServers(left: HarnessToolMcpItem, right: HarnessToolMcpItem): number {
  const leftFailed = left.failures.length > 0;
  const rightFailed = right.failures.length > 0;
  if (leftFailed !== rightFailed) return leftFailed ? -1 : 1;
  if (left.activeForSelectedProvider !== right.activeForSelectedProvider) {
    return left.activeForSelectedProvider ? -1 : 1;
  }
  const leftIsT3 = left.sourceKind !== "agent";
  const rightIsT3 = right.sourceKind !== "agent";
  if (leftIsT3 !== rightIsT3) return leftIsT3 ? -1 : 1;
  if (left.enabled !== right.enabled) return left.enabled ? -1 : 1;
  return left.name.localeCompare(right.name);
}

export function buildHarnessToolsCatalog(
  input: BuildHarnessToolsCatalogInput,
): HarnessToolsCatalog {
  const canToggleInThread = input.isServerThread && input.canOperateThread;
  const mcpConfigs = input.settings?.mcpServers ?? {};
  const iconsByLowerName = new Map(
    Object.entries(input.mcpIcons ?? {}).map(([name, icon]) => [name.toLowerCase(), icon]),
  );

  const skills: HarnessToolSkillItem[] = (input.toolsList?.skills ?? [])
    .map((skill): HarnessToolSkillItem => {
      const enabled = resolveSkillEnabled(skill, input.threadToolOverrides);
      const description = skill.description?.trim() || null;
      return {
        kind: "skill",
        id: `skill:${skill.name.toLowerCase()}`,
        name: skill.name,
        description,
        providers: skill.providers,
        activeForSelectedProvider:
          input.selectedInstanceId !== null && skill.providers.includes(input.selectedInstanceId),
        settingsEnabled: skill.settingsEnabled,
        enabled,
        overridden: enabled !== skill.settingsEnabled,
        canToggleInThread,
      };
    })
    .sort(compareSkills);

  const t3McpNames = new Set((input.toolsList?.mcpServers ?? []).map((s) => s.name.toLowerCase()));
  const agentServers = input.agentMcpServers ?? [];
  const matchedAgentIndices = new Set<number>();

  const t3McpItems: HarnessToolMcpItem[] = (input.toolsList?.mcpServers ?? []).map((server) => {
    const enabled = resolveMcpEnabled(server, input.threadToolOverrides);
    const matchingAgent = agentServers.find((agentServer, index) => {
      const matches =
        agentServer.name.toLowerCase() === server.name.toLowerCase() ||
        isAgentMcpServerInT3(agentServer, mcpConfigs);
      if (matches && agentServer.name.toLowerCase() === server.name.toLowerCase()) {
        matchedAgentIndices.add(index);
        return true;
      }
      return false;
    });
    const failures = input.mcpFailures.filter(
      (failure) =>
        failure.definedBy !== "agent" && failure.name.toLowerCase() === server.name.toLowerCase(),
    );
    return {
      kind: "mcp",
      id: `mcp:t3:${server.name}`,
      name: server.name,
      summary: server.summary,
      sourceKind: server.definedBy,
      command: isCommandSummary(server.summary),
      icon: iconsByLowerName.get(server.name.toLowerCase()) ?? matchingAgent?.icon,
      sources: matchingAgent?.sources ?? [],
      activeForSelectedProvider: true,
      settingsEnabled: server.settingsEnabled,
      enabled,
      overridden: enabled !== server.settingsEnabled,
      canToggleInThread,
      failures,
    };
  });

  const agentMcpItems: HarnessToolMcpItem[] = [];
  agentServers.forEach((server, index) => {
    if (matchedAgentIndices.has(index)) return;
    if (t3McpNames.has(server.name.toLowerCase())) return;
    if (isAgentMcpServerInT3(server, mcpConfigs)) return;

    const disabledInT3 =
      input.settings !== null && isAgentMcpServerOff(input.settings, server.name);
    const allSourcesDisabled =
      server.sources.length > 0 && server.sources.every((source) => source.disabled === true);
    const enabled = !disabledInT3 && !allSourcesDisabled && server.unsupported === undefined;
    const activeForSelectedProvider =
      input.selectedDriver !== null &&
      server.sources.some(
        (source) => source.driver === input.selectedDriver && source.disabled !== true,
      );
    const summary =
      server.transport !== undefined
        ? mcpServerTransportSummary(server.transport)
        : server.unsupported === "sse"
          ? "SSE"
          : "";
    const failures = input.mcpFailures.filter(
      (failure) =>
        failure.definedBy === "agent" && failure.name.toLowerCase() === server.name.toLowerCase(),
    );

    agentMcpItems.push({
      kind: "mcp",
      id: `mcp:agent:${server.name.toLowerCase()}:${index}`,
      name: server.name,
      summary,
      sourceKind: "agent",
      command: server.transport?.type === "stdio",
      icon: server.icon,
      sources: server.sources,
      activeForSelectedProvider,
      settingsEnabled: enabled,
      enabled,
      overridden: false,
      canToggleInThread: false,
      failures,
      ...(server.unsupported === undefined ? {} : { unsupported: server.unsupported }),
    });
  });

  const mcpServers = [...t3McpItems, ...agentMcpItems].sort(compareMcpServers);

  const enabledSkillCount = skills.filter((skill) => skill.enabled).length;
  const enabledMcpCount = mcpServers.filter((server) => server.enabled).length;
  const activeHarnessEnabledSkillCount =
    input.selectedInstanceId === null
      ? enabledSkillCount
      : skills.filter((skill) => skill.enabled && skill.activeForSelectedProvider).length;
  const activeHarnessEnabledMcpCount =
    input.selectedDriver === null
      ? enabledMcpCount
      : mcpServers.filter((server) => server.enabled && server.activeForSelectedProvider).length;
  const errorCount = mcpServers.filter((server) => server.failures.length > 0).length;
  const overrideCount =
    skills.filter((skill) => skill.overridden).length +
    mcpServers.filter((server) => server.overridden).length;

  return {
    skills,
    mcpServers,
    enabledSkillCount,
    enabledMcpCount,
    activeHarnessEnabledSkillCount,
    activeHarnessEnabledMcpCount,
    errorCount,
    overrideCount,
  };
}

export interface FilterHarnessToolsInput {
  readonly catalog: HarnessToolsCatalog;
  readonly tab: HarnessToolsTab;
  readonly query: string;
  readonly onlyActiveHarness: boolean;
  readonly providerLabelsByInstanceId?: ReadonlyMap<ProviderInstanceId, string>;
}

export interface FilteredHarnessTools {
  readonly skills: ReadonlyArray<HarnessToolSkillItem>;
  readonly mcpServers: ReadonlyArray<HarnessToolMcpItem>;
  readonly matchingSkillCount: number;
  readonly matchingMcpCount: number;
  readonly visibleCount: number;
}

export function filterHarnessTools(input: FilterHarnessToolsInput): FilteredHarnessTools {
  const normalizedQuery = providerSkillSearchText(input.query.trim());
  const matchesQuery = (fields: ReadonlyArray<string | null | undefined>) => {
    if (normalizedQuery.length === 0) return true;
    return fields.some((field) =>
      providerSkillSearchText(field ?? undefined).includes(normalizedQuery),
    );
  };

  const matchingSkills = input.catalog.skills.filter((skill) => {
    if (input.onlyActiveHarness && !skill.activeForSelectedProvider) return false;
    const providerLabels = skill.providers.map(
      (id) => input.providerLabelsByInstanceId?.get(id) ?? id,
    );
    return matchesQuery([skill.name, skill.description, ...providerLabels]);
  });

  const matchingMcpServers = input.catalog.mcpServers.filter((server) => {
    if (input.onlyActiveHarness && !server.activeForSelectedProvider) return false;
    const sourceLabels = server.sources.flatMap((source) => [
      source.agent,
      source.driver,
      source.project,
      source.file,
    ]);
    return matchesQuery([server.name, server.summary, server.sourceKind, ...sourceLabels]);
  });

  const skills = input.tab === "mcp" ? [] : matchingSkills;
  const mcpServers = input.tab === "skills" ? [] : matchingMcpServers;

  return {
    skills,
    mcpServers,
    matchingSkillCount: matchingSkills.length,
    matchingMcpCount: matchingMcpServers.length,
    visibleCount: skills.length + mcpServers.length,
  };
}

/**
 * Produces the next thread overrides after toggling one skill or MCP server.
 * When `nextEnabled === settingsEnabled`, the key is dropped so the thread cleanly inherits settings.
 */
export function toggleThreadToolOverride(input: {
  readonly current: ThreadToolOverrides | undefined;
  readonly kind: "skill" | "mcp";
  readonly name: string;
  readonly settingsEnabled: boolean;
  readonly nextEnabled: boolean;
}): ThreadToolOverrides {
  const nextMcp: Record<string, boolean> = { ...input.current?.mcpServers };
  const nextSkills: Record<string, boolean> = { ...input.current?.skills };

  if (input.kind === "mcp") {
    if (input.nextEnabled === input.settingsEnabled) {
      delete nextMcp[input.name];
    } else {
      nextMcp[input.name] = input.nextEnabled;
    }
  } else {
    const lowered = input.name.toLowerCase();
    for (const existingKey of Object.keys(nextSkills)) {
      if (existingKey.toLowerCase() === lowered) {
        delete nextSkills[existingKey];
      }
    }
    if (input.nextEnabled !== input.settingsEnabled) {
      nextSkills[input.name] = input.nextEnabled;
    }
  }

  return {
    ...(Object.keys(nextMcp).length > 0 ? { mcpServers: nextMcp } : {}),
    ...(Object.keys(nextSkills).length > 0 ? { skills: nextSkills } : {}),
  };
}
