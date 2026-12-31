import { useAtomValue } from "@effect/atom-react";
import { randomUUID } from "../lib/utils";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  searchableThreadGroups,
  sortThreadGroupsForProject,
  stripThreadGroupTag,
  threadGroupName,
  threadGroupSearch,
  threadGroupTag,
  type ThreadProjectGroupIdentity,
} from "@t3tools/client-runtime/state/thread-groups";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import type { ProjectIconOverride } from "@t3tools/contracts/project";
import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import { msg, T, useGT, useMessages, Var, type Msg } from "gt-react";
import { ListTreeIcon, PaletteIcon, TagIcon, XIcon } from "lucide-react";
import { lazy, Suspense, useState } from "react";
import { create } from "zustand";

import { environmentCatalog } from "../connection/catalog";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readEnvironmentThreadGroupsEnabled, readThreadShells } from "../state/entities";
import { environmentThreadShells, threadEnvironment, threadFamilies } from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { textDirection } from "../textDirection";
import { Button } from "./ui/button";
import { DialogWindow } from "./DialogWindow";
import {
  Dialog,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogPanel,
  DialogFooter,
} from "./ui/dialog";
import { Input } from "./ui/input";
import { toastManager } from "./ui/toast";
import { ProjectIconGlyph, ThreadGroupIcon } from "./ProjectFavicon";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";
import { cn } from "~/lib/utils";

// The full Lucide set loads only when an icon picker is opened.
const GroupIconEditor = lazy(() => import("./ThreadGroupIconEditor"));
const InlineIconPicker = lazy(() => import("./ThreadGroupInlineIconPicker"));

const TAG_ICON_PRESETS: ReadonlyArray<{
  readonly icon: Extract<ProjectIconOverride, { readonly kind: "lucide" }>;
  readonly label: string | Msg;
}> = [
  { icon: { kind: "lucide", name: "code-2", color: "blue" }, label: msg("Code") },
  { icon: { kind: "lucide", name: "paintbrush", color: "violet" }, label: msg("UI") },
  { icon: { kind: "lucide", name: "bug", color: "rose" }, label: msg("Bug") },
  { icon: { kind: "lucide", name: "server", color: "emerald" }, label: msg("Backend") },
  { icon: { kind: "lucide", name: "database", color: "amber" }, label: msg("Data") },
  { icon: { kind: "lucide", name: "terminal", color: "cyan" }, label: msg("CLI") },
  { icon: { kind: "lucide", name: "bot", color: "indigo" }, label: msg("Agent") },
  { icon: { kind: "lucide", name: "rocket", color: "pink" }, label: msg("Launch") },
  { icon: { kind: "lucide", name: "clock", color: "sky" }, label: msg("Cron") },
  { icon: { kind: "lucide", name: "shield", color: "teal" }, label: msg("Security") },
];

function isSameIconOverride(
  a: ProjectIconOverride | null | undefined,
  b: ProjectIconOverride | null | undefined,
): boolean {
  if (!a || !b) return a === b;
  if (a.kind !== b.kind) return false;
  if (a.kind === "emoji" && b.kind === "emoji") return a.emoji === b.emoji;
  if (a.kind === "lucide" && b.kind === "lucide") return a.name === b.name && a.color === b.color;
  if (a.kind === "monogram" && b.kind === "monogram")
    return a.text === b.text && a.color === b.color;
  return false;
}

type Thread = EnvironmentThreadShell;
type Request =
  | {
      kind: "add";
      threads: readonly Thread[];
      projectKey?: string | undefined;
      projectName?: string | undefined;
    }
  | { kind: "tag"; thread: Thread; group: ThreadGroup }
  | { kind: "rename" | "dissolve"; threads: readonly Thread[]; group: ThreadGroup };

const useRequest = create<{ request: (Request & { key: string }) | null }>(() => ({
  request: null,
}));
export function openThreadGroupDialog(request: Request) {
  useRequest.setState({ request: { ...request, key: randomUUID() } });
}

export function ThreadGroupDialogHost() {
  const request = useRequest((s) => s.request);
  if (!request) return null;
  const close = () => {
    if (useRequest.getState().request === request) useRequest.setState({ request: null });
  };
  return (
    <DialogWindow key={request.key} onWindowClosed={close}>
      <ThreadGroupDialog request={request} close={close} />
    </DialogWindow>
  );
}

type GroupChange = { readonly thread: Thread; readonly group: ThreadGroup | null };

/** The changes that take each grouped thread out of its group. */
export function ungrouped(threads: readonly Thread[]): GroupChange[] {
  return threads.flatMap((thread) => (thread.group ? [{ thread, group: null }] : []));
}

/**
 * The groups a menu offers for `threads`, by name: each unsettled group that does not hold all
 * of them.
 * Null when a thread's machine has Thread groups off, so the menu has no group items.
 */
export function joinableGroups(
  threads: readonly Thread[],
  projectIdentity?: ThreadProjectGroupIdentity | null,
): ThreadGroup[] | null {
  if (!threads.every((thread) => readEnvironmentThreadGroupsEnabled(thread.environmentId)))
    return null;
  const allJoinable = appAtomRegistry
    .get(environmentThreadShells.listedThreadGroupsAtom)
    .filter((group) => threads.some((thread) => thread.group?.id !== group.id))
    .map(stripThreadGroupTag);
  return projectIdentity ? sortThreadGroupsForProject(allJoinable, projectIdentity) : allJoinable;
}

/**
 * Moves threads into or out of groups, each on its own environment. A thread that changed group
 * since the caller read it keeps its newer group. Returns the failed threads and their errors.
 */
export function useSetThreadGroups() {
  const gt = useGT();
  const m = useMessages();
  const setGroup = useOrchestrationCommand(threadEnvironment.setGroup, { reportFailure: false });
  return async (changes: readonly GroupChange[]) => {
    const results = await Promise.all(
      changes.map(({ thread, group }) =>
        setGroup({
          environmentId: thread.environmentId,
          input: { threadId: thread.id, group, expectedGroup: thread.group ?? null },
        }),
      ),
    );
    const failed = changes.flatMap(({ thread }, index) => {
      const result = results[index];
      if (result?._tag !== "Failure") return [];
      const error = squashAtomCommandFailure(result);
      const conflict =
        error instanceof Error && error.message.startsWith("The thread group changed.");
      const message = thrownErrorMessage(error, m) ?? gt`Check the connection and try again.`;
      return [{ index, thread, conflict, message }];
    });
    if (failed.length > 0) {
      const conflict = failed.find((failure) => failure.conflict);
      const other = failed.find((failure) => !failure.conflict);
      toastManager.add({
        type: "error",
        title: gt`Some threads could not be updated`,
        description: [conflict?.message, other?.message].filter(Boolean).join(" "),
      });
    }
    return failed;
  };
}

const searchableGroupsAtom = Atom.make((get) =>
  searchableThreadGroups(get(environmentThreadShells.listedThreadGroupsAtom)),
);
const EMPTY_SEARCHABLE_GROUPS_ATOM = Atom.make<Atom.Type<typeof searchableGroupsAtom>>([]);
const ZERO_MEMBER_COUNT_ATOM = Atom.make(0);

const visibleThreadsAtom = Atom.make((get) =>
  filterVisibleThreadListThreads(get(environmentThreadShells.threadShellsAtom), {
    delegatedUnderParent: get(environmentThreadShells.delegatedUnderParentAtom),
  }),
);

const visibleGroupMemberCountAtom = Atom.family((groupId: string) =>
  Atom.make(
    (get) => get(visibleThreadsAtom).filter((thread) => thread.group?.id === groupId).length,
  ),
);

// The server's row. The shown one already has the group a save in flight asks for.
function serverThread(get: <A>(atom: Atom.Atom<A>) => A, { environmentId, id }: Thread) {
  return get(threadFamilies.snapshotAtom(environmentId))?.threads.find((t) => t.id === id);
}

// A partially created group may be settled or still in flight. Respect a subsequent rename.
const createdGroupsAtom = Atom.family((created: readonly ThreadGroup[]) =>
  Atom.make((get) => {
    const previous = Option.getOrElse(get.self<readonly ThreadGroup[]>(), () => created);
    const environmentIds = [...enabledEnvironmentIds(get(environmentCatalog.catalogValueAtom))];
    return previous.map((group) => {
      const members = environmentIds.flatMap((id) =>
        (get(threadFamilies.snapshotAtom(id))?.threads ?? []).filter(
          (thread) => thread.archivedAt === null && thread.group?.id === group.id,
        ),
      );
      return (members.find((thread) => thread.group?.icon) ?? members[0])?.group ?? group;
    });
  }),
);

type PendingThread = { thread: Thread; conflict: boolean };

// The conflict can arrive before the shell update. Capture only the first move so a later
// change while the dialog is open still fails the next membership check.
const pendingThreadsAtom = Atom.family((failed: readonly PendingThread[]) =>
  Atom.make((get) => {
    const previous = Option.getOrElse(get.self<readonly PendingThread[]>(), () => failed);
    return previous.map((entry) => {
      if (!entry.conflict) return entry;
      const { thread } = entry;
      const current = serverThread(get, thread);
      // A missing row is not a move. It returns when the thread leaves the archive.
      if (
        !current ||
        (current.group?.id === thread.group?.id && current.group?.name === thread.group?.name)
      ) {
        return entry;
      }
      return { thread: { ...thread, group: current.group }, conflict: false };
    });
  }),
);

function ThreadGroupDialog({ request, close }: { request: Request; close: () => void }) {
  const gt = useGT();
  const m = useMessages();
  const isTagMode = request.kind === "tag";
  const listedGroups = useAtomValue(
    request.kind === "add" ? searchableGroupsAtom : EMPTY_SEARCHABLE_GROUPS_ATOM,
  );
  const memberCount = useAtomValue(
    request.kind === "rename"
      ? visibleGroupMemberCountAtom(request.group.id)
      : ZERO_MEMBER_COUNT_ATOM,
  );
  const suggestedProjectIdentity: ThreadProjectGroupIdentity | null =
    request.kind === "add" && request.projectName && request.projectKey
      ? { projectKey: request.projectKey, projectName: request.projectName }
      : null;
  const [name, setName] = useState(
    request.kind === "rename"
      ? request.group.name
      : request.kind === "add"
        ? (request.projectName ?? "")
        : "",
  );
  const [hasEditedName, setHasEditedName] = useState(false);
  const [tagInput, setTagInput] = useState(
    request.kind === "tag"
      ? (request.group.tag ?? "")
      : request.kind === "add" && request.threads.length === 1
        ? (request.threads[0]?.group?.tag ?? "")
        : "",
  );
  const [tagIcon, setTagIcon] = useState<ProjectIconOverride | null | undefined>(() =>
    request.kind === "tag"
      ? request.group.tagIcon
      : request.kind === "add" && request.threads.length === 1
        ? request.threads[0]?.group?.tagIcon
        : undefined,
  );
  const [openIconPicker, setOpenIconPicker] = useState<"group" | "tag" | null>(null);
  // The heading may miss the icon when a filter hides the member that holds it.
  const [icon, setIcon] = useState<ThreadGroup["icon"] | null>(() =>
    request.kind === "rename"
      ? (request.group.icon ??
        readThreadShells().find(
          (thread) => thread.group?.id === request.group.id && thread.group.icon,
        )?.group?.icon)
      : undefined,
  );
  const [busy, setBusy] = useState(false);
  // A new group is in the list before the reply, but the dialog that makes it must not offer it.
  const [groups, setOfferedGroups] = useState(listedGroups);
  if (!busy && groups !== listedGroups) setOfferedGroups(listedGroups);
  const [failedThreads, setFailedThreads] = useState<readonly PendingThread[]>([]);
  const pending = useAtomValue(pendingThreadsAtom(failedThreads));
  const pendingThreads =
    pending.length > 0
      ? pending.map((entry) => entry.thread)
      : request.kind === "tag"
        ? [request.thread]
        : request.threads;
  const [created, setCreated] = useState<readonly ThreadGroup[]>([]);
  const retryGroups = useAtomValue(createdGroupsAtom(created));
  const setGroups = useSetThreadGroups();
  const removing = request.kind === "dissolve";
  const groupName = threadGroupName(name);
  const normalizedTag = threadGroupTag(tagInput);
  const orderedOfferedGroups = (() => {
    const joinable = groups.filter((entry) =>
      pendingThreads.some((thread) => thread.group?.id !== entry.group.id),
    );
    if (!suggestedProjectIdentity) return joinable;
    const sorted = sortThreadGroupsForProject(
      joinable.map((entry) => entry.group),
      suggestedProjectIdentity,
    );
    const byId = new Map(joinable.map((entry) => [entry.group.id, entry] as const));
    return sorted.flatMap((group) => {
      const entry = byId.get(group.id);
      return entry ? [entry] : [];
    });
  })();
  const joinableOfferedGroups = orderedOfferedGroups;
  const memberCountByGroupId = new Map<string, number>();
  const memberPreviewByGroupId = new Map<string, string>();
  if (request.kind === "add") {
    for (const shell of readThreadShells()) {
      if (shell.archivedAt !== null || !shell.group) continue;
      memberCountByGroupId.set(shell.group.id, (memberCountByGroupId.get(shell.group.id) ?? 0) + 1);
      if (!memberPreviewByGroupId.has(shell.group.id) && shell.title.trim().length > 0) {
        memberPreviewByGroupId.set(shell.group.id, shell.title.trim());
      }
    }
  }
  const siblingTagSuggestions = (() => {
    if (request.kind !== "tag") return [];
    const seen = new Map<string, ProjectIconOverride | undefined>();
    for (const shell of readThreadShells()) {
      if (shell.archivedAt !== null || shell.group?.id !== request.group.id || !shell.group.tag) {
        continue;
      }
      if (!seen.has(shell.group.tag)) {
        seen.set(shell.group.tag, shell.group.tagIcon);
      }
    }
    return [...seen.entries()].map(([label, suggestedIcon]) => ({ label, icon: suggestedIcon }));
  })();
  // Only groups created by this dialog can be retried outside the list of offered groups.
  const namedGroup =
    groups.find((g) => g.lowercaseName === groupName?.toLowerCase())?.group ??
    retryGroups.find((g) => g.name === groupName);
  // Show every existing group until the user edits the pre-filled name to filter or rename.
  const matchesSearch = hasEditedName ? threadGroupSearch(groupName ?? "") : () => true;

  const apply = async (
    target: ThreadGroup | null,
    opts?: {
      readonly applyTag?: string | null;
      readonly applyTagIcon?: ProjectIconOverride | null | undefined;
    },
  ) => {
    setBusy(true);
    // A rename or ungroup covers every member, including threads a filter or the archive hides.
    const targets =
      request.kind === "add" || request.kind === "tag"
        ? pendingThreads
        : readThreadShells().filter((thread) => thread.group?.id === request.group.id);
    // A thread may move away and back while another server is still saving.
    const attempt = pendingThreadsAtom(
      request.kind === "add" ? targets.map((thread) => ({ thread, conflict: true })) : [],
    );
    // A new group can be renamed and hidden before the last server replies.
    const creating =
      request.kind === "add" &&
      targets.length > 1 &&
      target &&
      !groups.some((g) => g.group.id === target.id) &&
      !retryGroups.some((g) => g.id === target.id)
        ? createdGroupsAtom([stripThreadGroupTag(target), ...retryGroups])
        : undefined;
    const releaseCreated = creating && appAtomRegistry.mount(creating);
    const release = appAtomRegistry.mount(attempt);
    const changes: GroupChange[] = targets.map((thread) => {
      if (target === null) return { thread, group: null };
      if (request.kind === "rename") {
        // Preserve each member's personal tag, tagIcon, and projectKey when renaming the group.
        const preservedTag = thread.group?.tag;
        const preservedTagIcon = thread.group?.tagIcon;
        const preservedProjectKey = target.projectKey ?? thread.group?.projectKey;
        return {
          thread,
          group: {
            ...stripThreadGroupTag(target),
            ...(preservedProjectKey ? { projectKey: preservedProjectKey } : {}),
            ...(preservedTag ? { tag: preservedTag } : {}),
            ...(preservedTagIcon ? { tagIcon: preservedTagIcon } : {}),
          },
        };
      }
      const nextTag = opts && "applyTag" in opts ? opts.applyTag : normalizedTag;
      const nextTagIcon = opts && "applyTagIcon" in opts ? opts.applyTagIcon : tagIcon;
      return {
        thread,
        group: {
          ...stripThreadGroupTag(target),
          ...(nextTag ? { tag: nextTag } : {}),
          ...(nextTagIcon ? { tagIcon: nextTagIcon } : {}),
        },
      };
    });
    const failed = await setGroups(changes);
    const duringSave = appAtomRegistry.get(attempt);
    const observed = creating && appAtomRegistry.get(creating);
    releaseCreated?.();
    release();
    if (failed.length === 0) {
      close();
      return;
    }
    if (request.kind === "add") {
      if (observed && failed.length < targets.length) setCreated(observed);
      setFailedThreads(
        failed.map((failure) => {
          const firstMove = duringSave[failure.index];
          if (!failure.conflict || !firstMove || firstMove.conflict) return failure;
          const { thread } = failure;
          const current = serverThread((atom) => appAtomRegistry.get(atom), thread);
          // Only a return to the submitted membership supersedes the first move.
          return current &&
            current.group?.id === thread.group?.id &&
            current.group?.name === thread.group?.name
            ? { thread, conflict: false }
            : firstMove;
        }),
      );
    }
    setBusy(false);
  };

  const hasExistingTag = isTagMode && Boolean(request.group.tag || request.group.tagIcon);
  const title = isTagMode
    ? hasExistingTag
      ? gt`Edit thread tag`
      : gt`Set thread tag`
    : request.kind === "rename"
      ? gt`Edit group`
      : removing
        ? gt`Ungroup threads`
        : gt`Add to group`;
  const submit = () => {
    if (busy) return;
    if (isTagMode) {
      if (tagIcon === null) return;
      void apply(stripThreadGroupTag(request.group), {
        applyTag: normalizedTag,
        applyTagIcon: tagIcon,
      });
      return;
    }
    if (removing) return void apply(null);
    if (groupName === null || icon === null || tagIcon === null) return;
    const matchesSuggestedProject =
      suggestedProjectIdentity !== null &&
      groupName.toLowerCase() === suggestedProjectIdentity.projectName.toLowerCase();
    void apply(
      request.kind === "rename"
        ? {
            id: request.group.id,
            name: groupName,
            ...(icon ? { icon } : {}),
            ...(request.group.projectKey ? { projectKey: request.group.projectKey } : {}),
          }
        : (namedGroup ?? {
            id: randomUUID(),
            name: groupName,
            ...(icon ? { icon } : {}),
            ...(matchesSuggestedProject ? { projectKey: suggestedProjectIdentity.projectKey } : {}),
          }),
    );
  };
  const renderTagIconQuickRow = () => (
    <div className="flex flex-wrap items-center gap-1">
      {TAG_ICON_PRESETS.map((preset) => {
        const selected = isSameIconOverride(tagIcon, preset.icon);
        const label = m(preset.label);
        return (
          <SharedTooltipTrigger
            key={preset.icon.name}
            render={
              <button
                type="button"
                aria-label={label}
                aria-pressed={selected}
                onClick={() => setTagIcon(selected ? undefined : preset.icon)}
                className={cn(
                  "flex size-7 cursor-pointer items-center justify-center rounded-md border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  selected
                    ? "border-border bg-accent text-foreground"
                    : "border-transparent bg-muted/40 text-muted-foreground hover:bg-accent hover:text-foreground",
                )}
              />
            }
            label={label}
            side="top"
          >
            <ProjectIconGlyph icon={preset.icon} className="size-3.5" />
          </SharedTooltipTrigger>
        );
      })}
      <Button
        type="button"
        variant={openIconPicker === "tag" ? "secondary" : "outline"}
        size="xs"
        onClick={() => setOpenIconPicker((current) => (current === "tag" ? null : "tag"))}
      >
        <PaletteIcon className="size-3" />
        <T>More icons</T>
      </Button>
      {tagIcon !== undefined ? (
        <Button
          type="button"
          variant="ghost-muted"
          size="icon-xs"
          aria-label={gt`Remove icon`}
          onClick={() => setTagIcon(undefined)}
        >
          <XIcon className="size-3" />
        </Button>
      ) : null}
    </div>
  );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogPopup
        className={
          request.kind === "rename" || openIconPicker !== null ? "sm:w-[34rem]" : "sm:max-w-md"
        }
      >
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>
              <span className="flex items-center gap-2">
                {isTagMode ? <TagIcon className="size-4" /> : <ListTreeIcon className="size-4" />}
                {title}
              </span>
            </DialogTitle>
            {removing ? (
              <DialogDescription>
                <T>Threads stay in their current lists.</T>
              </DialogDescription>
            ) : request.kind === "rename" ? (
              <DialogDescription>
                <T>Change the group's name, icon, and color.</T>
              </DialogDescription>
            ) : isTagMode ? (
              <DialogDescription>
                <T>
                  Tag for this thread inside <Var>{request.group.name}</Var>.
                </T>
              </DialogDescription>
            ) : request.kind === "add" && joinableOfferedGroups.length > 0 ? (
              <DialogDescription>
                <T>Join an existing group below or create a new one.</T>
              </DialogDescription>
            ) : null}
          </DialogHeader>
          <DialogPanel>
            {request.kind === "rename" ? (
              <Suspense fallback={<div className="h-[34rem]" />}>
                <GroupIconEditor
                  name={name}
                  onNameChange={setName}
                  fallbackName={request.group.name}
                  icon={icon}
                  onIconChange={setIcon}
                  count={memberCount}
                />
              </Suspense>
            ) : isTagMode ? (
              <div className="flex flex-col gap-3">
                <div className="flex items-center gap-2">
                  <SharedTooltipTrigger
                    render={
                      <button
                        type="button"
                        aria-label={gt`Choose tag icon`}
                        aria-expanded={openIconPicker === "tag"}
                        onClick={() =>
                          setOpenIconPicker((current) => (current === "tag" ? null : "tag"))
                        }
                        className={cn(
                          "flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-md border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                          openIconPicker === "tag"
                            ? "border-border bg-accent text-foreground"
                            : "border-input bg-background text-muted-foreground hover:bg-accent hover:text-foreground",
                        )}
                      />
                    }
                    label={<T>Tag icon</T>}
                    side="top"
                  >
                    {tagIcon ? (
                      <ProjectIconGlyph icon={tagIcon} className="size-4" />
                    ) : (
                      <TagIcon className="size-4" />
                    )}
                  </SharedTooltipTrigger>
                  <Input
                    aria-label={gt`Thread tag`}
                    autoFocus
                    placeholder={gt`e.g. Backend, UI, Fix`}
                    value={tagInput}
                    maxLength={32}
                    onChange={(event) => setTagInput(event.target.value)}
                  />
                </div>
                {normalizedTag || tagIcon ? (
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <span>
                      <T>Preview</T>
                    </span>
                    <span className="inline-flex max-w-40 items-center gap-1 rounded-full border border-border/80 bg-muted/70 px-1.5 py-0.5 text-2xs font-medium text-foreground/90">
                      {tagIcon ? (
                        <ProjectIconGlyph icon={tagIcon} className="size-3 shrink-0" />
                      ) : null}
                      {normalizedTag ? (
                        <span className="truncate" dir={textDirection(normalizedTag)}>
                          {normalizedTag}
                        </span>
                      ) : null}
                    </span>
                  </div>
                ) : null}
                {renderTagIconQuickRow()}
                {openIconPicker === "tag" ? (
                  <Suspense fallback={<div className="h-72" />}>
                    <InlineIconPicker
                      fallbackName={normalizedTag ?? request.group.name}
                      icon={tagIcon}
                      onIconChange={setTagIcon}
                      label={gt`Tag icon`}
                    />
                  </Suspense>
                ) : null}
                {siblingTagSuggestions.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {siblingTagSuggestions.map((suggestion) => (
                      <button
                        key={suggestion.label}
                        type="button"
                        onClick={() => {
                          setTagInput(suggestion.label);
                          if (suggestion.icon) setTagIcon(suggestion.icon);
                        }}
                        className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-border/70 bg-muted/60 px-2 py-0.5 text-2xs font-medium text-foreground/85 transition-colors hover:bg-accent"
                      >
                        {suggestion.icon ? (
                          <ProjectIconGlyph icon={suggestion.icon} className="size-3 shrink-0" />
                        ) : null}
                        <span>{suggestion.label}</span>
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : removing ? null : (
              <div className="flex flex-col gap-3">
                <div className="flex items-center gap-2">
                  <SharedTooltipTrigger
                    render={
                      <button
                        type="button"
                        aria-label={gt`Choose group icon`}
                        aria-expanded={openIconPicker === "group"}
                        onClick={() =>
                          setOpenIconPicker((current) => (current === "group" ? null : "group"))
                        }
                        className={cn(
                          "flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-md border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                          openIconPicker === "group"
                            ? "border-border bg-accent text-foreground"
                            : "border-input bg-background text-muted-foreground hover:bg-accent hover:text-foreground",
                        )}
                      />
                    }
                    label={<T>Group icon</T>}
                    side="top"
                  >
                    <ThreadGroupIcon icon={icon ?? undefined} className="size-4" />
                  </SharedTooltipTrigger>
                  <Input
                    aria-label={gt`Group name`}
                    autoFocus
                    placeholder={gt`Group name`}
                    value={name}
                    maxLength={80}
                    onChange={(event) => {
                      setHasEditedName(true);
                      setName(event.target.value);
                    }}
                  />
                </div>
                {openIconPicker === "group" ? (
                  <Suspense fallback={<div className="h-72" />}>
                    <InlineIconPicker
                      fallbackName={groupName ?? suggestedProjectIdentity?.projectName ?? "Group"}
                      icon={icon}
                      onIconChange={setIcon}
                      label={gt`Group icon`}
                    />
                  </Suspense>
                ) : null}
                <div className="flex flex-col gap-1.5">
                  <label className="text-xs font-medium text-muted-foreground">
                    <T>Thread tag & icon (optional)</T>
                  </label>
                  <div className="flex items-center gap-2">
                    <SharedTooltipTrigger
                      render={
                        <button
                          type="button"
                          aria-label={gt`Choose tag icon`}
                          aria-expanded={openIconPicker === "tag"}
                          onClick={() =>
                            setOpenIconPicker((current) => (current === "tag" ? null : "tag"))
                          }
                          className={cn(
                            "flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-md border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                            openIconPicker === "tag"
                              ? "border-border bg-accent text-foreground"
                              : "border-input bg-background text-muted-foreground hover:bg-accent hover:text-foreground",
                          )}
                        />
                      }
                      label={<T>Tag icon</T>}
                      side="top"
                    >
                      {tagIcon ? (
                        <ProjectIconGlyph icon={tagIcon} className="size-4" />
                      ) : (
                        <TagIcon className="size-4" />
                      )}
                    </SharedTooltipTrigger>
                    <Input
                      aria-label={gt`Thread tag (optional)`}
                      placeholder={gt`e.g. Backend, UI, Cron`}
                      value={tagInput}
                      maxLength={32}
                      onChange={(event) => setTagInput(event.target.value)}
                    />
                  </div>
                  {renderTagIconQuickRow()}
                  {openIconPicker === "tag" ? (
                    <Suspense fallback={<div className="h-72" />}>
                      <InlineIconPicker
                        fallbackName={normalizedTag ?? groupName ?? "tag"}
                        icon={tagIcon}
                        onIconChange={setTagIcon}
                        label={gt`Tag icon`}
                      />
                    </Suspense>
                  ) : null}
                </div>
              </div>
            )}
            {request.kind === "add" && joinableOfferedGroups.length > 0 ? (
              <div className="mt-3 flex flex-col gap-1">
                <div className="px-1 text-2xs font-medium text-muted-foreground">
                  <T>Existing groups</T>
                </div>
                {joinableOfferedGroups
                  .filter((g) => matchesSearch(g))
                  .map(({ group: g }) => {
                    const count = memberCountByGroupId.get(g.id) ?? 0;
                    const previewTitle = memberPreviewByGroupId.get(g.id);
                    return (
                      <button
                        key={g.id}
                        type="button"
                        disabled={busy}
                        onClick={() => void apply(g)}
                        className="flex min-h-9 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent"
                      >
                        <ThreadGroupIcon
                          icon={g.icon}
                          className="size-4 shrink-0 text-muted-foreground"
                        />
                        <div className="flex min-w-0 flex-1 flex-col">
                          <span className="truncate font-medium" dir={textDirection(g.name)}>
                            {g.name}
                          </span>
                          {previewTitle ? (
                            <span
                              className="truncate text-2xs text-muted-foreground"
                              dir={textDirection(previewTitle)}
                            >
                              {previewTitle}
                            </span>
                          ) : null}
                        </div>
                        {count > 0 ? (
                          <span className="shrink-0 text-2xs tabular-nums text-muted-foreground">
                            {count}
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
              </div>
            ) : null}
          </DialogPanel>
          <DialogFooter>
            {hasExistingTag ? (
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() =>
                  void apply(stripThreadGroupTag(request.group), {
                    applyTag: null,
                    applyTagIcon: null,
                  })
                }
                className="mr-auto"
              >
                <XIcon className="size-3.5" />
                <T>Remove tag</T>
              </Button>
            ) : null}
            <Button type="button" variant="outline" disabled={busy} onClick={close}>
              <T>Cancel</T>
            </Button>
            <Button
              type="submit"
              disabled={
                busy ||
                (isTagMode && tagIcon === null) ||
                (!removing &&
                  !isTagMode &&
                  (groupName === null || icon === null || tagIcon === null))
              }
            >
              {removing
                ? title
                : isTagMode || request.kind === "rename"
                  ? gt`Save`
                  : namedGroup
                    ? gt`Add to group`
                    : gt`Create group`}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
