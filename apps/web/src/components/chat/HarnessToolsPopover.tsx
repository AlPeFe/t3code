import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  buildHarnessToolsCatalog,
  filterHarnessTools,
  toggleThreadToolOverride,
  type HarnessToolMcpItem,
  type HarnessToolSkillItem,
  type HarnessToolsTab,
} from "@t3tools/client-runtime/harness-tools-menu";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import {
  formatAgentSourcesCompact,
  formatAgentSourcesDetail,
  mcpFailuresInScope,
} from "@t3tools/client-runtime/tools-settings";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  AlertCircleIcon,
  BlocksIcon,
  ChevronDownIcon,
  SearchIcon,
  Settings2Icon,
  XIcon,
} from "lucide-react";
import { type KeyboardEvent, useState } from "react";

import { useFormattingLocale } from "../../i18n/I18nProvider";
import { formatContextWindowTokens } from "../../lib/contextWindow";
import { cn } from "../../lib/utils";
import { useQuietThreadShellSelector } from "../../state/entities";
import { mcpFailuresByEnvironmentAtom } from "../../state/presentation";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { McpServerIcon } from "../McpServerIcon";
import { providerClients } from "../settings/providerDriverMeta";
import { Badge } from "../ui/badge";
import { Button, InlineButton } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { formatContextWindowCompactionMessage } from "./compaction.logic";
import { ComposerControl } from "./ComposerControl";
import { composerFloatingLayerProps } from "./composerEventScope";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";

const selectShellToolOverrides = (shell: EnvironmentThreadShell | null) =>
  shell?.source.toolOverrides;

const TRIGGER_OPEN_STATES = "data-popup-open:bg-accent data-popup-open:text-foreground";

interface ProviderDisplayInfo {
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly label: string;
}

function resolveProviderDisplayInfo(provider: ServerProvider): ProviderDisplayInfo {
  const label =
    provider.displayName?.trim() || providerClients.get(provider.driver)?.label || provider.driver;
  return {
    instanceId: provider.instanceId,
    driver: provider.driver,
    label,
  };
}

export interface HarnessToolsPopoverProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId | null;
  readonly projectId: ProjectId | null;
  readonly routeKind: "server" | "draft";
  readonly selectedInstanceId: ProviderInstanceId;
  readonly selectedProvider: ProviderDriverKind;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly canOperateThread: boolean;
  readonly disabled?: boolean;
}

export function HarnessToolsPopover({
  environmentId,
  threadId,
  projectId,
  routeKind,
  selectedInstanceId,
  selectedProvider,
  providers,
  canOperateThread,
  disabled = false,
}: HarnessToolsPopoverProps) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<HarnessToolsTab>("all");
  const [query, setQuery] = useState("");
  const [onlyActiveHarness, setOnlyActiveHarness] = useState(false);
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [pendingToggleId, setPendingToggleId] = useState<string | null>(null);

  const isServerThread = routeKind === "server" && threadId !== null;
  const threadRef = isServerThread ? scopeThreadRef(environmentId, threadId) : null;
  const threadToolOverrides = useQuietThreadShellSelector(threadRef, selectShellToolOverrides);
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const canManageMcp = useAtomValue(
    serverEnvironment.mcpGatewaySignInStart.permissionAtom(environmentId),
  );

  const toolsListInput = isServerThread ? { threadId } : projectId !== null ? { projectId } : {};
  const toolsListQuery = useEnvironmentQuery(
    serverEnvironment.toolsList({ environmentId, input: toolsListInput }),
    m,
  );
  // Defer agent CLI config scanning and favicon fetches until the popover is actually opened.
  const agentMcpQuery = useEnvironmentQuery(
    open && canManageMcp ? serverEnvironment.agentMcpServers({ environmentId, input: {} }) : null,
    m,
  );
  const hasT3McpServers = (toolsListQuery.data?.mcpServers.length ?? 0) > 0;
  const mcpIconsQuery = useEnvironmentQuery(
    open && hasT3McpServers ? serverEnvironment.mcpServerIcons({ environmentId, input: {} }) : null,
    m,
  );
  const mcpFailures = mcpFailuresInScope(
    useAtomValue(mcpFailuresByEnvironmentAtom),
    environmentId,
    projectId !== null ? [projectId] : null,
  );
  const setToolOverrides = useAtomCommand(threadEnvironment.setToolOverrides, {
    reportFailure: false,
  });

  const providerInfoById = new Map<ProviderInstanceId, ProviderDisplayInfo>();
  const providerLabelsByInstanceId = new Map<ProviderInstanceId, string>();
  for (const provider of providers) {
    const info = resolveProviderDisplayInfo(provider);
    providerInfoById.set(provider.instanceId, info);
    providerLabelsByInstanceId.set(provider.instanceId, info.label);
  }
  const activeProviderInfo = providerInfoById.get(selectedInstanceId) ?? {
    instanceId: selectedInstanceId,
    driver: selectedProvider,
    label: providerClients.get(selectedProvider)?.label ?? selectedProvider,
  };

  const catalog = buildHarnessToolsCatalog({
    toolsList: toolsListQuery.data,
    agentMcpServers: agentMcpQuery.data?.servers ?? null,
    settings,
    threadToolOverrides,
    mcpFailures,
    mcpIcons: mcpIconsQuery.data?.icons,
    selectedInstanceId,
    selectedDriver: selectedProvider,
    isServerThread,
    canOperateThread,
  });

  const filtered = filterHarnessTools({
    catalog,
    tab,
    query,
    onlyActiveHarness,
    providerLabelsByInstanceId,
  });

  const activeTotalCount =
    catalog.activeHarnessEnabledSkillCount + catalog.activeHarnessEnabledMcpCount;
  const fallbackTotalCount = catalog.enabledSkillCount + catalog.enabledMcpCount;
  const triggerCount = activeTotalCount > 0 ? activeTotalCount : fallbackTotalCount;
  const hasStartupError = catalog.mcpServers.some((server) =>
    server.failures.some((failure) => failure.signIn === undefined),
  );

  const toggleExpanded = (id: string) => {
    setExpandedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleToggleTool = async (
    kind: "skill" | "mcp",
    id: string,
    name: string,
    settingsEnabled: boolean,
    nextEnabled: boolean,
  ) => {
    if (!isServerThread || !canOperateThread) return;
    setPendingToggleId(id);
    const nextOverrides = toggleThreadToolOverride({
      current: threadToolOverrides,
      kind,
      name,
      settingsEnabled,
      nextEnabled,
    });
    const result = await setToolOverrides({
      environmentId,
      input: { threadId, toolOverrides: nextOverrides },
    });
    setPendingToggleId(null);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Couldn't update ${{ name }}`,
        description: formatEnvironmentQueryError(result.cause, m),
      });
      return;
    }
    toolsListQuery.refresh();
  };

  const handleResetOverrides = async () => {
    if (!isServerThread || !canOperateThread) return;
    setPendingToggleId("__reset__");
    const result = await setToolOverrides({
      environmentId,
      input: { threadId, toolOverrides: {} },
    });
    setPendingToggleId(null);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Couldn't reset thread tool overrides`,
        description: formatEnvironmentQueryError(result.cause, m),
      });
      return;
    }
    toolsListQuery.refresh();
  };

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape" && query.length > 0) {
      event.preventDefault();
      event.stopPropagation();
      setQuery("");
    }
  };

  const openToolsSettings = () => {
    setOpen(false);
    void navigate({ to: "/settings/tools" });
  };

  const isLoading = toolsListQuery.data === null && toolsListQuery.isPending;
  const hasLoadError = toolsListQuery.data === null && toolsListQuery.error !== null;
  const hasActiveFilters = query.trim().length > 0 || onlyActiveHarness;
  const totalMatchingAll = filtered.matchingSkillCount + filtered.matchingMcpCount;

  const triggerTooltip = (
    <div className="flex flex-col gap-0.5">
      <span className="text-foreground">
        <T>Skills & MCP</T>
      </span>
      <span className="text-muted-foreground tabular-nums">
        {gt`${{ skills: catalog.enabledSkillCount }} skills · ${{ mcp: catalog.enabledMcpCount }} MCP`}
      </span>
      {catalog.errorCount > 0 ? (
        <span className="text-warning-foreground">
          {gt`${{ count: catalog.errorCount }} MCP server needs attention`}
        </span>
      ) : null}
    </div>
  );

  return (
    <Popover
      open={open && !disabled}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (nextOpen) {
          toolsListQuery.refresh();
          if (canManageMcp) agentMcpQuery.refresh();
        }
      }}
    >
      <SharedTooltipTrigger
        render={
          <PopoverTrigger
            render={
              <ComposerControl
                size="sm"
                disabled={disabled}
                data-chat-harness-tools-trigger="true"
                aria-label={gt`Skills and MCP tools`}
                className={cn(TRIGGER_OPEN_STATES, "px-1.5 tabular-nums")}
              />
            }
          />
        }
        label={triggerTooltip}
      >
        <span className="relative inline-flex items-center">
          <BlocksIcon aria-hidden="true" className="size-4" />
          {catalog.errorCount > 0 ? (
            <span
              aria-hidden="true"
              className={cn(
                "absolute -top-0.5 -end-0.5 size-1.5 rounded-full ring-2 ring-card",
                hasStartupError ? "bg-destructive" : "bg-warning",
              )}
            />
          ) : null}
        </span>
        {triggerCount > 0 || !isLoading ? (
          <span className="text-xs font-medium text-muted-foreground tabular-nums">
            {triggerCount}
          </span>
        ) : null}
      </SharedTooltipTrigger>

      <PopoverPopup
        side="top"
        align="start"
        sideOffset={8}
        padding="none"
        width="lg"
        {...composerFloatingLayerProps}
      >
        <div
          data-chat-harness-tools-popover="true"
          className="flex flex-col text-popover-foreground"
        >
          <div className="space-y-2 border-b border-border/60 p-2.5">
            <div className="relative flex items-center">
              <SearchIcon
                aria-hidden="true"
                className="pointer-events-none absolute start-2.5 size-3.5 text-muted-foreground"
              />
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={handleSearchKeyDown}
                placeholder={gt`Search skills & MCP…`}
                aria-label={gt`Search skills and MCP servers`}
                dir="auto"
                className="h-7.5 w-full rounded-md border border-input bg-background/70 ps-8 pe-7 text-xs text-foreground outline-none placeholder:text-placeholder focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/40 dark:bg-input/32 [&::-webkit-search-cancel-button]:appearance-none"
              />
              {query.length > 0 ? (
                <button
                  type="button"
                  onClick={() => setQuery("")}
                  aria-label={gt`Clear search`}
                  className="absolute end-1.5 inline-flex size-5 cursor-pointer items-center justify-center rounded-sm text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  <XIcon aria-hidden="true" className="size-3" />
                </button>
              ) : null}
            </div>

            <div className="flex items-center justify-between gap-2">
              <div
                role="tablist"
                aria-label={gt`Tool categories`}
                className="inline-flex items-center rounded-md bg-muted/60 p-0.5 text-xs"
              >
                <TabButton
                  active={tab === "all"}
                  count={totalMatchingAll}
                  onClick={() => setTab("all")}
                >
                  <T context="tab showing both skills and MCP servers">All</T>
                </TabButton>
                <TabButton
                  active={tab === "skills"}
                  count={filtered.matchingSkillCount}
                  onClick={() => setTab("skills")}
                >
                  <T context="tab showing harness skills">Skills</T>
                </TabButton>
                <TabButton
                  active={tab === "mcp"}
                  count={filtered.matchingMcpCount}
                  onClick={() => setTab("mcp")}
                >
                  MCP
                </TabButton>
              </div>

              <SharedTooltipTrigger
                render={
                  <button
                    type="button"
                    aria-pressed={onlyActiveHarness}
                    onClick={() => setOnlyActiveHarness((current) => !current)}
                    className={cn(
                      "inline-flex h-6 max-w-32 shrink-0 cursor-pointer items-center gap-1 rounded-md border px-1.5 text-xs font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                      onlyActiveHarness
                        ? "border-border bg-accent text-foreground"
                        : "border-transparent text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                    )}
                  />
                }
                label={
                  onlyActiveHarness
                    ? gt`Showing tools for ${{ provider: activeProviderInfo.label }} only`
                    : gt`Filter to ${{ provider: activeProviderInfo.label }}`
                }
              >
                <ProviderInstanceIcon
                  driverKind={activeProviderInfo.driver}
                  displayName={activeProviderInfo.label}
                  size="compact"
                  iconClassName="size-3"
                />
                <span className="truncate">{activeProviderInfo.label}</span>
              </SharedTooltipTrigger>
            </div>
          </div>

          <div className="max-h-[min(22rem,calc(var(--available-height)-9rem))] overflow-y-auto p-1.5">
            {isLoading ? (
              <div
                role="status"
                aria-live="polite"
                className="flex items-center justify-center gap-2 py-8 text-xs text-muted-foreground"
              >
                <Spinner size="sm" tone="muted" />
                <T>Loading skills and MCP servers…</T>
              </div>
            ) : hasLoadError ? (
              <div className="flex flex-col items-center gap-2 px-3 py-6 text-center">
                <p className="text-xs font-medium text-foreground">
                  <T>Couldn't load skills and MCP servers</T>
                </p>
                <p className="text-xs text-muted-foreground" role="alert">
                  {toolsListQuery.error}
                </p>
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    toolsListQuery.refresh();
                    if (canManageMcp) agentMcpQuery.refresh();
                  }}
                >
                  <T>Try again</T>
                </Button>
              </div>
            ) : filtered.visibleCount === 0 ? (
              <div className="flex flex-col items-center gap-2 px-3 py-8 text-center text-xs text-muted-foreground">
                {hasActiveFilters ? (
                  <>
                    <p>
                      <T>No matching skills or MCP servers.</T>
                    </p>
                    <InlineButton
                      onClick={() => {
                        setQuery("");
                        setOnlyActiveHarness(false);
                      }}
                    >
                      <T>Reset filters</T>
                    </InlineButton>
                  </>
                ) : tab === "skills" ? (
                  <p>
                    <T>No skills available in this workspace.</T>
                  </p>
                ) : tab === "mcp" ? (
                  <p>
                    <T>No MCP servers configured.</T>
                  </p>
                ) : (
                  <p>
                    <T>No skills or MCP servers available yet.</T>
                  </p>
                )}
              </div>
            ) : (
              <div className="space-y-2">
                {filtered.skills.length > 0 ? (
                  <section aria-label={gt`Skills`}>
                    {tab === "all" ? (
                      <div className="flex items-center justify-between px-2 pt-0.5 pb-1">
                        <span className="text-2xs font-medium tracking-wide text-muted-foreground uppercase">
                          <T>Skills</T>
                        </span>
                        <span className="text-2xs text-muted-foreground tabular-nums">
                          {filtered.skills.length}
                        </span>
                      </div>
                    ) : null}
                    <div className="space-y-0.5">
                      {filtered.skills.map((skill) => (
                        <SkillRow
                          key={skill.id}
                          skill={skill}
                          expanded={expandedIds.has(skill.id)}
                          busy={pendingToggleId === skill.id}
                          selectedInstanceId={selectedInstanceId}
                          providerInfoById={providerInfoById}
                          onToggleExpand={() => toggleExpanded(skill.id)}
                          onToggleEnabled={(nextEnabled) =>
                            void handleToggleTool(
                              "skill",
                              skill.id,
                              skill.name,
                              skill.settingsEnabled,
                              nextEnabled,
                            )
                          }
                        />
                      ))}
                    </div>
                  </section>
                ) : null}

                {filtered.mcpServers.length > 0 ? (
                  <section aria-label={gt`MCP servers`}>
                    {tab === "all" ? (
                      <div className="flex items-center justify-between px-2 pt-1 pb-1">
                        <span className="text-2xs font-medium tracking-wide text-muted-foreground uppercase">
                          <T>MCP servers</T>
                        </span>
                        <span className="text-2xs text-muted-foreground tabular-nums">
                          {filtered.mcpServers.length}
                        </span>
                      </div>
                    ) : null}
                    <div className="space-y-0.5">
                      {filtered.mcpServers.map((server) => (
                        <McpServerRow
                          key={server.id}
                          server={server}
                          expanded={expandedIds.has(server.id)}
                          busy={pendingToggleId === server.id}
                          onToggleExpand={() => toggleExpanded(server.id)}
                          onToggleEnabled={(nextEnabled) =>
                            void handleToggleTool(
                              "mcp",
                              server.id,
                              server.name,
                              server.settingsEnabled,
                              nextEnabled,
                            )
                          }
                        />
                      ))}
                    </div>
                  </section>
                ) : null}
              </div>
            )}
          </div>

          <div className="flex items-center justify-between gap-2 border-t border-border/60 px-2.5 py-1.5 text-xs text-muted-foreground">
            <div className="flex min-w-0 items-center gap-2">
              {catalog.overrideCount > 0 && isServerThread && canOperateThread ? (
                <>
                  <span className="truncate tabular-nums">
                    {gt`${{ count: catalog.overrideCount }} thread overrides`}
                  </span>
                  <InlineButton
                    disabled={pendingToggleId !== null}
                    onClick={() => void handleResetOverrides()}
                  >
                    <T context="verb, clears per-thread tool overrides">Reset</T>
                  </InlineButton>
                </>
              ) : (
                <span className="truncate tabular-nums">
                  <T>
                    <Var>{activeProviderInfo.label}</Var> · <Var>{activeTotalCount}</Var> active
                  </T>
                </span>
              )}
            </div>
            <Button variant="ghost-muted" size="xs" onClick={openToolsSettings}>
              <Settings2Icon aria-hidden="true" />
              <T>Tools settings</T>
            </Button>
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

function TabButton({
  active,
  count,
  onClick,
  children,
}: {
  readonly active: boolean;
  readonly count: number;
  readonly onClick: () => void;
  readonly children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={cn(
        "inline-flex h-6 cursor-pointer items-center gap-1 rounded-sm px-2 font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        active
          ? "bg-background text-foreground shadow-xs/5"
          : "text-muted-foreground hover:text-foreground",
      )}
    >
      <span>{children}</span>
      <span className="text-2xs opacity-70 tabular-nums">{count}</span>
    </button>
  );
}

function SkillRow({
  skill,
  expanded,
  busy,
  selectedInstanceId,
  providerInfoById,
  onToggleExpand,
  onToggleEnabled,
}: {
  readonly skill: HarnessToolSkillItem;
  readonly expanded: boolean;
  readonly busy: boolean;
  readonly selectedInstanceId: ProviderInstanceId;
  readonly providerInfoById: ReadonlyMap<ProviderInstanceId, ProviderDisplayInfo>;
  readonly onToggleExpand: () => void;
  readonly onToggleEnabled: (enabled: boolean) => void;
}) {
  const gt = useGT();
  const providerInfos = skill.providers.map((id) => {
    const info = providerInfoById.get(id);
    if (info !== undefined) return info;
    return { instanceId: id, driver: null, label: id as string };
  });
  const inlineProviders = expanded ? providerInfos : providerInfos.slice(0, 2);
  const hiddenProviderCount = Math.max(0, providerInfos.length - inlineProviders.length);
  const canExpand =
    (skill.description !== null && skill.description.length > 0) || providerInfos.length > 2;

  return (
    <div
      className={cn(
        "flex items-start gap-2 rounded-md px-2 py-1.5 transition-colors hover:bg-accent/50",
        !skill.enabled && "opacity-65",
      )}
    >
      <button
        type="button"
        aria-expanded={canExpand ? expanded : undefined}
        onClick={canExpand ? onToggleExpand : undefined}
        className={cn(
          "min-w-0 flex-1 text-start outline-none focus-visible:rounded-sm focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          canExpand ? "cursor-pointer" : "cursor-default",
        )}
      >
        <div className="flex flex-wrap items-center gap-1.5">
          <span dir="auto" className="truncate font-medium text-xs text-foreground">
            {skill.name}
          </span>
          {skill.overridden ? (
            <Badge size="sm" variant="info">
              <T context="tool override indicator for current thread">Thread</T>
            </Badge>
          ) : null}
          {inlineProviders.map((provider) => {
            const isSelected = provider.instanceId === selectedInstanceId;
            return (
              <span
                key={provider.instanceId}
                className={cn(
                  "inline-flex h-4 items-center gap-1 rounded-sm px-1 text-3xs leading-none font-medium",
                  isSelected ? "bg-accent text-foreground" : "bg-muted/70 text-muted-foreground",
                )}
              >
                {provider.driver !== null ? (
                  <ProviderInstanceIcon
                    driverKind={provider.driver}
                    displayName={provider.label}
                    size="compact"
                    iconClassName="size-2.5"
                  />
                ) : null}
                <span className="max-w-20 truncate">{provider.label}</span>
              </span>
            );
          })}
          {hiddenProviderCount > 0 ? (
            <span className="text-3xs text-muted-foreground tabular-nums">
              +{hiddenProviderCount}
            </span>
          ) : null}
          {canExpand ? (
            <ChevronDownIcon
              aria-hidden="true"
              className={cn(
                "ms-auto size-3 shrink-0 text-muted-foreground/70 transition-transform",
                expanded && "rotate-180",
              )}
            />
          ) : null}
        </div>
        {skill.description !== null ? (
          <p
            dir="auto"
            className={cn(
              "mt-0.5 text-xs leading-relaxed text-muted-foreground",
              !expanded && "line-clamp-2",
            )}
          >
            {skill.description}
          </p>
        ) : null}
      </button>

      <div className="flex shrink-0 items-center pt-0.5">
        {skill.canToggleInThread ? (
          <Switch
            size="sm"
            checked={skill.enabled}
            disabled={busy}
            aria-label={gt`Toggle skill ${{ name: skill.name }}`}
            onCheckedChange={(checked) => onToggleEnabled(Boolean(checked))}
          />
        ) : (
          <Badge size="sm" variant={skill.enabled ? "secondary" : "outline"}>
            {skill.enabled ? <T context="skill status">On</T> : <T context="skill status">Off</T>}
          </Badge>
        )}
      </div>
    </div>
  );
}

function McpServerRow({
  server,
  expanded,
  busy,
  onToggleExpand,
  onToggleEnabled,
}: {
  readonly server: HarnessToolMcpItem;
  readonly expanded: boolean;
  readonly busy: boolean;
  readonly onToggleExpand: () => void;
  readonly onToggleEnabled: (enabled: boolean) => void;
}) {
  const gt = useGT();
  const hasFailure = server.failures.length > 0;
  const needsSignIn = server.failures.some((failure) => failure.signIn !== undefined);
  const failedProviders = [...new Set(server.failures.map((failure) => failure.provider))].join(
    ", ",
  );
  const uniqueSourceDrivers = [
    ...new Map(server.sources.map((source) => [source.driver, source])).values(),
  ];
  const hasExpandableDetail = server.summary.length > 0 || server.sources.length > 0;

  return (
    <div
      className={cn(
        "flex items-start gap-2 rounded-md px-2 py-1.5 transition-colors hover:bg-accent/50",
        !server.enabled && !hasFailure && "opacity-65",
      )}
    >
      <button
        type="button"
        aria-expanded={hasExpandableDetail ? expanded : undefined}
        onClick={hasExpandableDetail ? onToggleExpand : undefined}
        className={cn(
          "flex min-w-0 flex-1 items-start gap-2 text-start outline-none focus-visible:rounded-sm focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          hasExpandableDetail ? "cursor-pointer" : "cursor-default",
        )}
      >
        <McpServerIcon icon={server.icon} command={server.command} className="mt-0.5 size-4" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span dir="ltr" className="truncate font-medium text-xs text-foreground">
              {server.name}
            </span>
            {server.sourceKind === "project" ? (
              <Badge size="sm" variant="outline">
                <T context="MCP server configured for this project">Project</T>
              </Badge>
            ) : server.sourceKind === "agent" && server.sources.length > 0 ? (
              <span className="inline-flex h-4 items-center gap-1 rounded-sm bg-muted/70 px-1 text-3xs leading-none font-medium text-muted-foreground">
                {uniqueSourceDrivers[0] !== undefined ? (
                  <ProviderInstanceIcon
                    driverKind={uniqueSourceDrivers[0].driver}
                    displayName={uniqueSourceDrivers[0].agent}
                    size="compact"
                    iconClassName="size-2.5"
                  />
                ) : null}
                <span className="max-w-28 truncate">
                  {formatAgentSourcesCompact(server.sources)}
                </span>
              </span>
            ) : null}
            {server.unsupported === "sse" ? (
              <Badge size="sm" variant="warning">
                SSE
              </Badge>
            ) : null}
            {server.overridden ? (
              <Badge size="sm" variant="info">
                <T context="tool override indicator for current thread">Thread</T>
              </Badge>
            ) : null}
            {hasExpandableDetail ? (
              <ChevronDownIcon
                aria-hidden="true"
                className={cn(
                  "ms-auto size-3 shrink-0 text-muted-foreground/70 transition-transform",
                  expanded && "rotate-180",
                )}
              />
            ) : null}
          </div>

          {server.summary.length > 0 ? (
            <p
              dir="ltr"
              className={cn(
                "mt-0.5 font-mono text-2xs text-muted-foreground",
                expanded ? "break-all whitespace-pre-wrap" : "truncate",
              )}
            >
              {server.summary}
            </p>
          ) : null}

          {expanded && server.sources.length > 0 ? (
            <p
              dir="ltr"
              className="mt-1 font-mono text-2xs whitespace-pre-line break-all text-muted-foreground/85"
            >
              {formatAgentSourcesDetail(server.sources)}
            </p>
          ) : null}

          {hasFailure ? (
            <p
              className={cn(
                "mt-1 flex items-center gap-1 text-2xs font-medium",
                needsSignIn ? "text-warning-foreground" : "text-destructive-foreground",
              )}
            >
              <AlertCircleIcon aria-hidden="true" className="size-3 shrink-0" />
              <span>
                {needsSignIn
                  ? gt`${{ provider: failedProviders }} needs sign-in`
                  : gt`Failed to start in ${{ provider: failedProviders }}`}
              </span>
            </p>
          ) : null}
        </div>
      </button>

      <div className="flex shrink-0 items-center pt-0.5">
        {server.canToggleInThread ? (
          <Switch
            size="sm"
            checked={server.enabled}
            disabled={busy}
            aria-label={gt`Toggle MCP server ${{ name: server.name }}`}
            onCheckedChange={(checked) => onToggleEnabled(Boolean(checked))}
          />
        ) : (
          <Badge
            size="sm"
            variant={hasFailure ? "warning" : server.enabled ? "secondary" : "outline"}
          >
            {hasFailure ? (
              <T context="MCP server error status">Error</T>
            ) : server.enabled ? (
              <T context="MCP server status">On</T>
            ) : (
              <T context="MCP server status">Off</T>
            )}
          </Badge>
        )}
      </div>
    </div>
  );
}

const CONTEXT_RING_RADIUS = 5;
const CONTEXT_RING_CIRCUMFERENCE = 2 * Math.PI * CONTEXT_RING_RADIUS;

export function ComposerContextUsageChip({ usage }: { readonly usage: ContextWindowSnapshot }) {
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const maxTokens = usage.maxTokens != null && usage.maxTokens > 0 ? usage.maxTokens : null;
  const usedPercent =
    maxTokens !== null && usage.usedPercentage !== null
      ? Math.round(Math.max(0, Math.min(100, usage.usedPercentage)))
      : null;
  const { inputTokens = null, cachedInputTokens = null, outputTokens = null } = usage;
  const threshold = usage.autoCompactThreshold ?? null;
  const usedTokensLabel = formatContextWindowTokens(usage.usedTokens, locale);
  const maxTokensLabel = maxTokens !== null ? formatContextWindowTokens(maxTokens, locale) : null;
  const tone =
    usedPercent === null
      ? null
      : usedPercent >= 90
        ? "error"
        : usedPercent >= 80
          ? "warning"
          : null;
  const strokeOffset =
    usedPercent === null
      ? CONTEXT_RING_CIRCUMFERENCE
      : CONTEXT_RING_CIRCUMFERENCE * (1 - usedPercent / 100);

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            role="img"
            tabIndex={0}
            data-chat-composer-context-usage="true"
            aria-label={
              usedPercent !== null
                ? gt`Context: ${{ used: usedPercent }}% used`
                : gt`Context: ${{ usedTokens: usedTokensLabel }} tokens used`
            }
            className={cn(
              "inline-flex h-7 shrink-0 cursor-default items-center gap-1.5 rounded-(--control-radius) px-1.5 text-xs font-medium tabular-nums outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              tone === "error"
                ? "text-error-foreground"
                : tone === "warning"
                  ? "text-warning-foreground"
                  : "text-muted-foreground",
            )}
          />
        }
      >
        <svg
          width="14"
          height="14"
          viewBox="0 0 14 14"
          aria-hidden="true"
          className="shrink-0 -rotate-90"
        >
          <circle
            cx="7"
            cy="7"
            r={CONTEXT_RING_RADIUS}
            fill="none"
            stroke="currentColor"
            strokeOpacity="0.22"
            strokeWidth="1.75"
          />
          {usedPercent !== null && usedPercent > 0 ? (
            <circle
              cx="7"
              cy="7"
              r={CONTEXT_RING_RADIUS}
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeDasharray={CONTEXT_RING_CIRCUMFERENCE}
              strokeDashoffset={strokeOffset}
            />
          ) : null}
        </svg>
        <span className="whitespace-nowrap">
          <span>{usedTokensLabel}</span>
          {maxTokensLabel !== null ? (
            <span className="text-muted-foreground/75 @max-[480px]/composer-surface:hidden">
              {" / "}
              {maxTokensLabel}
            </span>
          ) : null}
        </span>
      </TooltipTrigger>
      <TooltipPopup side="top" align="start">
        <div className="flex flex-col gap-0.5">
          <span className="text-foreground">
            {usedPercent !== null
              ? gt`Context: ${{ used: usedPercent }}% used`
              : gt`Context: ${{ usedTokens: usedTokensLabel }} tokens used`}
          </span>
          {maxTokens !== null ? (
            <span className="text-muted-foreground">
              {gt`${{ used: usage.usedTokens.toLocaleString(locale) }} of ${{ max: maxTokens.toLocaleString(locale) }} tokens`}
            </span>
          ) : null}
          {inputTokens !== null ? (
            <span className="text-muted-foreground">
              {cachedInputTokens !== null && cachedInputTokens > 0
                ? gt`Input: ${{ tokens: inputTokens.toLocaleString(locale) }}, ${{ cached: cachedInputTokens.toLocaleString(locale) }} cached`
                : gt`Input: ${{ tokens: inputTokens.toLocaleString(locale) }}`}
            </span>
          ) : null}
          {outputTokens !== null ? (
            <span className="text-muted-foreground">
              {gt`Output: ${{ tokens: outputTokens.toLocaleString(locale) }}`}
            </span>
          ) : null}
          {threshold !== null && threshold > 0 ? (
            <span className="text-muted-foreground">
              {formatContextWindowCompactionMessage(threshold, m, locale)}
            </span>
          ) : null}
        </div>
      </TooltipPopup>
    </Tooltip>
  );
}
