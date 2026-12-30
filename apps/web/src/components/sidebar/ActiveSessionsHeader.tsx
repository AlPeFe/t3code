import type { SidebarActiveDensity, SidebarActiveSortOrder } from "@t3tools/contracts/settings";
import { T, msg, part, plural, useGT, useMessages } from "gt-react";
import {
  AlarmClockIcon,
  ArchiveIcon,
  ArrowUpDownIcon,
  CalendarIcon,
  CheckCheckIcon,
  ClockIcon,
  GripVerticalIcon,
  Rows2Icon,
  Rows3Icon,
} from "lucide-react";

import { cn } from "~/lib/utils";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

const ACTIVE_SORT_SHORT_LABELS = {
  lastUsed: msg({ context: "active sessions sort order" })`Last used`,
  manual: msg({ context: "active sessions sort order" })`Manual`,
  newest: msg({ context: "active sessions sort order" })`Newest`,
} as const satisfies Record<SidebarActiveSortOrder, unknown>;

export interface ActiveSessionsHeaderProps {
  readonly count: number;
  readonly workingCount: number;
  readonly sortOrder: SidebarActiveSortOrder;
  readonly density: SidebarActiveDensity;
  readonly hasPinnedAbove?: boolean;
  readonly settledCount: number;
  readonly settledExpanded: boolean;
  readonly snoozedCount: number;
  readonly snoozedExpanded: boolean;
  readonly onSortOrderChange: (sortOrder: SidebarActiveSortOrder) => void;
  readonly onDensityChange: (density: SidebarActiveDensity) => void;
  readonly onToggleSettled: () => void;
  readonly onToggleSnoozed: () => void;
  readonly onOpenArchived: () => void;
}

export function ActiveSessionsHeader({
  count,
  workingCount,
  sortOrder,
  density,
  hasPinnedAbove = false,
  settledCount,
  settledExpanded,
  snoozedCount,
  snoozedExpanded,
  onSortOrderChange,
  onDensityChange,
  onToggleSettled,
  onToggleSnoozed,
  onOpenArchived,
}: ActiveSessionsHeaderProps) {
  const gt = useGT();
  const m = useMessages();
  const activeSortLabel = m(ACTIVE_SORT_SHORT_LABELS[sortOrder]);
  const isCompact = density === "compact";
  const workingTooltip = gt`${plural(
    { count: workingCount },
    {
      one: part`${{ count: workingCount }} active session working`,
      other: part`${{ count: workingCount }} active sessions working`,
    },
  )}`;
  const sortTriggerAriaLabel = gt`Sort active sessions: ${{ order: activeSortLabel }}`;
  const densityAriaLabel = isCompact ? gt`Switch to comfortable rows` : gt`Switch to compact rows`;

  return (
    <li
      data-thread-selection-safe
      data-testid="active-sessions-header"
      className={cn(
        "list-none select-none",
        hasPinnedAbove && "mt-1.5 border-t border-sidebar-border/45 pt-1",
      )}
    >
      <div className="flex h-7 items-center gap-1.5 px-2">
        <span className="truncate text-xs font-medium text-sidebar-muted-foreground">
          <T context="sidebar section">Active</T>
        </span>
        <span
          data-testid="active-sessions-count"
          className="shrink-0 text-2xs font-normal tabular-nums text-sidebar-muted-foreground/75"
        >
          {count}
        </span>
        {workingCount > 0 ? (
          <SharedTooltipTrigger
            render={
              <span
                data-testid="active-sessions-working-count"
                className="inline-flex shrink-0 items-center gap-1 rounded-full bg-info/12 px-1.5 py-0.5 text-3xs leading-none font-medium tabular-nums text-info-foreground"
              />
            }
            label={workingTooltip}
          >
            <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-info" />
            {workingCount}
          </SharedTooltipTrigger>
        ) : null}

        <div className="ml-auto flex shrink-0 items-center gap-0.5">
          <Menu>
            <SharedTooltipTrigger
              render={
                <MenuTrigger
                  render={
                    <button
                      type="button"
                      data-testid="active-sessions-sort-trigger"
                      aria-label={sortTriggerAriaLabel}
                      className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-1.5 text-2xs font-medium text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70 data-popup-open:bg-sidebar-row-hover data-popup-open:text-sidebar-foreground"
                    />
                  }
                />
              }
              label={<T>Sort active sessions</T>}
            >
              <ArrowUpDownIcon aria-hidden className="size-3 shrink-0 opacity-75" />
              <span className="max-w-20 truncate">{activeSortLabel}</span>
            </SharedTooltipTrigger>
            <MenuPopup side="bottom" align="end">
              <MenuGroup>
                <MenuGroupLabel>
                  <T>Sort active sessions</T>
                </MenuGroupLabel>
                <MenuRadioGroup
                  value={sortOrder}
                  onValueChange={(value) => {
                    if (value === "lastUsed" || value === "manual" || value === "newest") {
                      onSortOrderChange(value);
                    }
                  }}
                >
                  <MenuRadioItem value="lastUsed" closeOnClick>
                    <span className="flex items-center gap-2">
                      <ClockIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1 truncate">
                        <T context="active sessions sort option">Last used</T>
                      </span>
                      <MenuRadioItemIndicator />
                    </span>
                  </MenuRadioItem>
                  <MenuRadioItem value="manual" closeOnClick>
                    <span className="flex items-center gap-2">
                      <GripVerticalIcon
                        aria-hidden
                        className="size-3.5 shrink-0 text-muted-foreground"
                      />
                      <span className="min-w-0 flex-1 truncate">
                        <T context="active sessions sort option">Manual</T>
                      </span>
                      <MenuRadioItemIndicator />
                    </span>
                  </MenuRadioItem>
                  <MenuRadioItem value="newest" closeOnClick>
                    <span className="flex items-center gap-2">
                      <CalendarIcon
                        aria-hidden
                        className="size-3.5 shrink-0 text-muted-foreground"
                      />
                      <span className="min-w-0 flex-1 truncate">
                        <T context="active sessions sort option">Newest</T>
                      </span>
                      <MenuRadioItemIndicator />
                    </span>
                  </MenuRadioItem>
                </MenuRadioGroup>
              </MenuGroup>
            </MenuPopup>
          </Menu>

          <SharedTooltipTrigger
            render={
              <button
                type="button"
                data-testid="active-sessions-density-toggle"
                aria-label={densityAriaLabel}
                aria-pressed={isCompact}
                onClick={() => onDensityChange(isCompact ? "comfortable" : "compact")}
                className={cn(
                  "inline-flex size-6 cursor-pointer items-center justify-center rounded-md transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70",
                  isCompact ? "text-sidebar-foreground/85" : "text-sidebar-muted-foreground",
                )}
              />
            }
            label={isCompact ? <T>Comfortable view</T> : <T>Compact view</T>}
          >
            {isCompact ? (
              <Rows3Icon aria-hidden className="size-3.5" />
            ) : (
              <Rows2Icon aria-hidden className="size-3.5" />
            )}
          </SharedTooltipTrigger>

          <Menu>
            <SharedTooltipTrigger
              render={
                <MenuTrigger
                  render={
                    <button
                      type="button"
                      data-testid="active-sessions-archive-trigger"
                      aria-label={gt`Archived and inactive threads`}
                      className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70 data-popup-open:bg-sidebar-row-hover data-popup-open:text-sidebar-foreground"
                    />
                  }
                />
              }
              label={<T>Archived and inactive</T>}
            >
              <ArchiveIcon aria-hidden className="size-3.5" />
            </SharedTooltipTrigger>
            <MenuPopup side="bottom" align="end">
              <MenuGroup>
                <MenuGroupLabel>
                  <T>Inactive &amp; archived</T>
                </MenuGroupLabel>
                <MenuItem onClick={onOpenArchived}>
                  <ArchiveIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">
                    <T>Archived threads</T>
                  </span>
                </MenuItem>
              </MenuGroup>
              {settledCount > 0 || snoozedCount > 0 ? (
                <>
                  <MenuSeparator />
                  <MenuGroup>
                    {settledCount > 0 ? (
                      <MenuItem onClick={onToggleSettled}>
                        <CheckCheckIcon
                          aria-hidden
                          className="size-3.5 shrink-0 text-muted-foreground"
                        />
                        <span className="min-w-0 flex-1 truncate">
                          {settledExpanded ? <T>Hide settled</T> : <T>Show settled</T>}
                        </span>
                        <span className="ml-2 text-2xs tabular-nums text-muted-foreground">
                          {settledCount}
                        </span>
                      </MenuItem>
                    ) : null}
                    {snoozedCount > 0 ? (
                      <MenuItem onClick={onToggleSnoozed}>
                        <AlarmClockIcon
                          aria-hidden
                          className="size-3.5 shrink-0 text-muted-foreground"
                        />
                        <span className="min-w-0 flex-1 truncate">
                          {snoozedExpanded ? <T>Hide snoozed</T> : <T>Show snoozed</T>}
                        </span>
                        <span className="ml-2 text-2xs tabular-nums text-muted-foreground">
                          {snoozedCount}
                        </span>
                      </MenuItem>
                    ) : null}
                  </MenuGroup>
                </>
              ) : null}
            </MenuPopup>
          </Menu>
        </div>
      </div>
    </li>
  );
}
