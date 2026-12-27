"use client";

import { Check, Link2, MoreHorizontal, Snowflake } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useActionRunner } from "@/components/content/use-action";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import { CopyButton } from "@/components/ui/copy-button";
import { ConfirmDialog, Dialog } from "@/components/ui/dialog";
import { DropdownMenu } from "@/components/ui/dropdown-menu";
import { Checkbox, Field, Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/misc";
import { cn } from "@/lib/cn";
import { formatBytes, MAX_SHARE_LABEL } from "@/lib/canvas/limits";
import type { RevokeResult, ShareMode } from "@/lib/canvas/types";
import { formatDateTime, pluralize } from "@/lib/format";
import { usePanels } from "./panel-actions";
import { Segmented } from "./segmented";
import {
  canRemoveImages,
  revokedNotice,
  copyHint,
  createBody,
  DEFAULT_LASTS,
  editedPhrase,
  editWarning,
  expiryPhrase,
  lastsNote,
  lastsSeconds,
  LINK_LASTS,
  linkCounts,
  linkTitle,
  openedPhrase,
  purgedPhrase,
  requestsNote,
  requestsPhrase,
  waitingRequests,
  withFrame,
  type CreateForm,
  type LastsKey,
  type LinkCounts,
  type OwnerShare,
  type SharesData,
} from "./share-logic";

export type { LinkCounts };

export type ShareDialogProps = {
  open: boolean;
  onClose: () => void;
  /** The canvas ref, `CV-3`. */
  canvasRef: string;
  /** The key of the frame the page is showing, for "Open at the frame I am looking at". */
  currentFrame: string | null;
  /** Whether the canvas is archived, as the page knows it before the links have loaded. */
  archived?: boolean;
  /** Called whenever the links change, so the Share button stays right without a page refresh. */
  onLinks: (links: LinkCounts) => void;
  /** Called after a revoke took images off the canvas. Without it the dialog refreshes the page. */
  onImagesRemoved?: () => void;
  /** Called after requests of a link were removed, so the page reads its requests again. */
  onRequestsChanged?: () => void;
  /** Says a sentence in the page's live region: "Link copied". */
  announce: (message: string) => void;
};

const ACCESS: { key: ShareMode; label: string }[] = [
  { key: "view", label: "Can view" },
  { key: "ask", label: "Can ask" },
  { key: "edit", label: "Can edit" },
];

/**
 * Starts a copy inside the click that asked for it, for text that is still on its way from the
 * server. A browser that only lets a page write to the clipboard during a click takes the promise.
 */
async function copyWhenReady(text: Promise<string>): Promise<boolean> {
  try {
    if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
      const blob = text.then((t) => new Blob([t], { type: "text/plain" }));
      // A browser that refuses the write lets go of this promise. A create that fails then rejects it with nobody listening.
      blob.catch(() => {});
      await navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]);
      return true;
    }
  } catch {
    // Some browsers take a ClipboardItem only with data that is ready: try the plain call.
  }
  try {
    await navigator.clipboard.writeText(await text);
    return true;
  } catch {
    return false;
  }
}

/** True for `ms` after each call of the returned function. */
function useFlash(ms: number): [boolean, () => void] {
  const [on, setOn] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return [
    on,
    () => {
      clearTimeout(timer.current);
      setOn(true);
      timer.current = setTimeout(() => setOn(false), ms);
    },
  ];
}

/** "Link lasts": the four temporary choices and the permanent one, with a line that says which kind it is. */
function LinkLasts({
  value,
  onChange,
  changing,
}: {
  value: LastsKey | null;
  onChange: (value: LastsKey) => void;
  /** True where the expiry of an existing link is changed: the time counts from now, and focus starts here. */
  changing?: boolean;
}) {
  const labelId = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <span id={labelId} className="text-xs font-medium text-fg-muted">
        Link lasts
      </span>
      <Segmented labelledBy={labelId} value={value} options={LINK_LASTS} onChange={onChange} autoFocus={changing} />
      <p className="text-xs text-fg-subtle" aria-live="polite">
        {value === null ? "Choose how long the link works, counted from now." : lastsNote(value, changing)}
      </p>
    </div>
  );
}

/** What removing a link's waiting requests does, in the menu's question and beside the revoke's checkbox. */
const PURGE_TEXT = "Requests from this link that wait for your approval are deleted. Ones you approved that no chat has picked up yet are cancelled. A request a chat is working on stays.";

const Problem = ({ children }: { children: ReactNode }) =>
  children ? (
    <p role="alert" className="text-[13px] text-danger">
      {children}
    </p>
  ) : null;

const Warning = ({ children }: { children: ReactNode }) =>
  children ? <p className="rounded-md bg-waiting-soft px-3 py-2 text-[13px] text-waiting-fg">{children}</p> : null;

function LinkChips({ share }: { share: Pick<OwnerShare, "mode" | "frozen" | "directRequests"> }) {
  return (
    <>
      <Chip tone={share.mode === "edit" ? "waiting" : share.mode === "ask" ? "accent" : "neutral"} size="xs">
        {share.mode === "edit" ? "Edit" : share.mode === "ask" ? "Ask" : "View"}
      </Chip>
      {share.directRequests && share.mode !== "view" && (
        <Chip tone="waiting" size="xs" title="Requests through this link go to the chat without your approval">
          No approval
        </Chip>
      )}
      {share.frozen && (
        <Chip tone="outline" size="xs" icon={<Snowflake className="size-3" aria-hidden />}>
          Frozen
        </Chip>
      )}
    </>
  );
}

/**
 * The form that makes a link (8.11). It copies the URL the moment the link exists. With `versionId`
 * it makes a frozen link to that version, which is how the Versions panel uses it.
 */
export function CreateLinkForm({
  canvasRef,
  currentFrame,
  versionId,
  isActive,
  onCreated,
  onRefused,
  announce,
}: {
  canvasRef: string;
  currentFrame: string | null;
  versionId?: number;
  /** Whether a link is still active. The box of a new link goes when that link was turned off. */
  isActive?: (id: string) => boolean;
  onCreated: (data: SharesData) => void;
  /** The server refused a create: the list may be behind what the refusal is about. */
  onRefused?: () => void;
  announce?: (message: string) => void;
}) {
  const panels = usePanels();
  const [form, setForm] = useState<CreateForm>({ mode: "view", lasts: DEFAULT_LASTS, label: "", freeze: false, versionId, direct: false });
  const note = requestsNote(versionId !== undefined ? "view" : form.mode, form.direct === true);
  const [atFrame, setAtFrame] = useState(false);
  const [newest, setMade] = useState<{ share: OwnerShare; url: string; copied: boolean } | null>(null);
  const made = newest && (isActive?.(newest.share.id) ?? true) ? newest : null;
  const [copied, flashCopied] = useFlash(2000);
  const { run, pending, error } = useActionRunner();
  const urlField = useRef<HTMLInputElement>(null);
  const accessId = useId();
  const labelId = useId();
  const pinned = versionId !== undefined;
  const mayAsk = !pinned && form.mode !== "view";

  // The clipboard was refused: the URL is selected, so one key press copies it.
  useEffect(() => {
    if (made && !made.copied) urlField.current?.select();
  }, [made]);

  const create = async () => {
    if (!panels || pending) return;
    const frame = atFrame ? currentFrame : null;
    let ready: (url: string) => void = () => {};
    let failed: () => void = () => {};
    const url = new Promise<string>((resolve, reject) => {
      ready = resolve;
      failed = () => reject(new Error("no link"));
    });
    const copying = copyWhenReady(url);
    // The box of the link made before goes: what shows next is this create's own result, or its refusal.
    setMade(null);
    const r = await run(() => panels.actions.createShare(canvasRef, createBody(form), { refresh: false }), { inline: true });
    if (!r) {
      failed();
      await copying;
      onRefused?.();
      return;
    }
    const full = withFrame(r.share.url, frame);
    ready(full);
    const ok = await copying;
    onCreated(r.data);
    setMade({ share: r.share, url: full, copied: ok });
    // Direct delivery is chosen for one link at a time: the next link asks for approval again unless it is ticked again.
    setForm((f) => ({ ...f, label: "", direct: false }));
    if (ok) {
      flashCopied();
      announce?.("Link copied");
    }
  };

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void create();
      }}
    >
      {!pinned && (
        <div className="flex flex-col gap-1.5">
          <span id={accessId} className="text-xs font-medium text-fg-muted">
            Access
          </span>
          <Segmented labelledBy={accessId} value={form.mode} options={ACCESS} onChange={(mode) => setForm((f) => ({ ...f, mode }))} />
        </div>
      )}
      <LinkLasts value={form.lasts} onChange={(lasts) => setForm((f) => ({ ...f, lasts }))} />
      <Field label="Label" htmlFor={labelId} hint="Optional. Only you see this label.">
        <Input id={labelId} value={form.label} onChange={(e) => setForm((f) => ({ ...f, label: e.target.value }))} maxLength={MAX_SHARE_LABEL} />
      </Field>
      {((!pinned && form.mode === "view") || currentFrame) && (
        <div className="flex flex-col gap-2">
          {!pinned && form.mode === "view" && (
            <Checkbox
              checked={form.freeze}
              onChange={(e) => setForm((f) => ({ ...f, freeze: e.target.checked }))}
              label="Freeze this link: it keeps showing the canvas as it is right now, even after later changes."
            />
          )}
          {currentFrame && <Checkbox checked={atFrame} onChange={(e) => setAtFrame(e.target.checked)} label="Open at the frame I am looking at" />}
        </div>
      )}
      <Warning>{editWarning(pinned ? "view" : form.mode, form.lasts)}</Warning>
      {mayAsk && (
        <div className="flex flex-col gap-2">
          <Checkbox checked={form.direct === true} onChange={(e) => setForm((f) => ({ ...f, direct: e.target.checked }))} label="Send requests straight to the chat, without my approval" />
          {note && (note.warn ? <Warning>{note.text}</Warning> : <p className="text-xs text-fg-subtle">{note.text}</p>)}
        </div>
      )}
      <Problem>{error}</Problem>
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="submit"
          variant="primary"
          loading={pending}
          icon={copied ? <Check className="size-3.5" aria-hidden /> : <Link2 className="size-3.5" aria-hidden />}
        >
          {copied ? "Copied" : pinned ? "Create frozen link" : "Create link"}
        </Button>
        {!made && <span className="text-xs text-fg-subtle">The link is copied as soon as it is created.</span>}
      </div>
      {made && (
        <div className="flex flex-col gap-1.5 rounded-md border border-border bg-surface-2 p-3">
          <div className="flex flex-wrap items-center gap-2 text-[13px] font-medium">
            <span>{made.copied ? "Link created and copied" : "Link created"}</span>
            <LinkChips share={made.share} />
          </div>
          <div className="flex items-center gap-2">
            <Input
              ref={urlField}
              readOnly
              value={made.url}
              aria-label="The new link"
              onFocus={(e) => e.currentTarget.select()}
              className="min-w-0 flex-1 font-mono text-xs!"
            />
            <CopyButton value={made.url} label="Copy link" icon="link" variant="secondary" size="md" onCopied={() => announce?.("Link copied")}>
              Copy
            </CopyButton>
          </div>
          <p className="text-xs text-fg-muted">
            {!made.copied && <span className="font-medium text-fg">{copyHint(navigator.platform)}. </span>}
            {made.share.expiresAt ? `It stops working on ${formatDateTime(made.share.expiresAt)}.` : "It never expires: it works until you turn it off."}
          </p>
        </div>
      )}
    </form>
  );
}

/** What the list says under a link's name. Each phrase carries its exact time as a tooltip. */
function LinkFacts({ share, now }: { share: OwnerShare; now: Date }) {
  const edited = editedPhrase(share, now);
  const facts: { text: string; at: Date | null }[] = [
    { text: expiryPhrase(share, now), at: share.status === "revoked" ? share.revokedAt : share.expiresAt },
    { text: openedPhrase(share.lastUsedAt, now), at: share.lastUsedAt },
    ...(edited ? [{ text: edited, at: share.lastWriteAt }] : []),
    ...(share.status === "active" && requestsPhrase(share) ? [{ text: requestsPhrase(share) ?? "", at: null }] : []),
    ...(share.createdBy === "owner" ? [] : [{ text: `made by ${share.createdBy}`, at: share.createdAt }]),
  ];
  return (
    <p className="text-xs text-fg-muted">
      {facts.map((f, i) => (
        <span key={f.text}>
          {i > 0 && " · "}
          <span title={f.at ? formatDateTime(f.at) : undefined}>{f.text}</span>
        </span>
      ))}
    </p>
  );
}

type EditField = "expiry" | "label";

/** The expiry or the label of one link, changed in place. */
function LinkEditor({
  canvasRef,
  share,
  field,
  onDone,
  onCancel,
}: {
  canvasRef: string;
  share: OwnerShare;
  field: EditField;
  onDone: (data: SharesData) => void;
  onCancel: () => void;
}) {
  const panels = usePanels();
  const { run, pending, error } = useActionRunner();
  const [lasts, setLasts] = useState<LastsKey | null>(share.expiresAt ? null : "never");
  const [label, setLabel] = useState(share.label);
  const labelId = useId();
  const ready = field === "label" ? label.trim() !== share.label : lasts !== null && !(lasts === "never" && !share.expiresAt);

  const save = async () => {
    if (!panels || !ready || pending) return;
    const change = field === "label" ? { label: label.trim() } : { expiresIn: lastsSeconds(lasts ?? "never") };
    const r = await run(() => panels.actions.updateShare(canvasRef, share.id, change, { refresh: false }), { inline: true });
    if (r) onDone(r.data);
  };

  return (
    <form
      // A row far down the list opens its editor below the visible part of the dialog.
      ref={(el) => el?.scrollIntoView({ block: "nearest" })}
      className="flex flex-col gap-3 rounded-md border border-border p-3"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        // Escape leaves the editor, not the whole dialog.
        e.preventDefault();
        e.stopPropagation();
        onCancel();
      }}
    >
      {field === "label" ? (
        <Field label="Label" htmlFor={labelId} hint="Only you see this label.">
          <Input id={labelId} value={label} onChange={(e) => setLabel(e.target.value)} maxLength={MAX_SHARE_LABEL} autoFocus />
        </Field>
      ) : (
        <>
          <LinkLasts value={lasts} onChange={setLasts} changing />
          <Warning>{editWarning(share.mode, lasts)}</Warning>
        </>
      )}
      <Problem>{error}</Problem>
      <div className="flex gap-2">
        <Button type="submit" size="sm" variant="primary" loading={pending} disabled={!ready}>
          Save
        </Button>
        <Button size="sm" variant="secondary" onClick={onCancel} disabled={pending}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** One active link: its name and facts, Copy, the menu that changes it, and Revoke. */
function ActiveLink({
  canvasRef,
  share,
  now,
  archived,
  editing,
  onEdit,
  onChanged,
  onRevoke,
  announce,
}: {
  canvasRef: string;
  share: OwnerShare;
  now: Date;
  /** A link of an archived canvas can be copied and turned off, and not changed. */
  archived: boolean;
  editing: EditField | null;
  onEdit: (field: EditField | null) => void;
  onChanged: (data: SharesData, notice?: string) => void;
  onRevoke: () => void;
  announce: (message: string) => void;
}) {
  const title = linkTitle(share);
  const panels = usePanels();
  const { run, pending, error } = useActionRunner();
  /** Asked before requests start to go to the chat unread, and before waiting requests are removed. */
  const [confirming, setConfirming] = useState<"direct" | "purge" | null>(null);
  const setDirect = async (direct: boolean) => {
    if (!panels || pending) return;
    const r = await run(() => panels.actions.updateShare(canvasRef, share.id, { directRequests: direct }, { refresh: false }), { inline: true });
    setConfirming(null);
    if (r) onChanged(r.data, direct ? "Requests through this link now go straight to the chat." : "Requests through this link wait for your approval again.");
  };
  const purge = async () => {
    if (!panels || pending) return;
    const r = await run(() => panels.actions.purgeShareRequests(canvasRef, share.id, { refresh: false }), { inline: true });
    setConfirming(null);
    if (r) onChanged(r.data, r.result.purgedRequests ? purgedPhrase(r.result.purgedRequests) : "No request of this link was waiting.");
  };
  return (
    <li className="flex flex-col gap-2 py-2.5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1 basis-56">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className={cn("truncate text-[13px] font-medium", !share.label && "text-fg-muted")} title={title}>
              {title}
            </span>
            <LinkChips share={share} />
          </div>
          <LinkFacts share={share} now={now} />
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <CopyButton value={share.url} label={`Copy the link ${title}`} icon="link" variant="secondary" onCopied={() => announce("Link copied")}>
            Copy
          </CopyButton>
          {!archived && (
            <DropdownMenu
              label={`Change the link ${title}`}
              trigger={<MoreHorizontal className="size-4" aria-hidden />}
              items={[
                { label: "Change expiry", onSelect: () => onEdit("expiry") },
                { label: share.label ? "Edit label" : "Add a label", onSelect: () => onEdit("label") },
                ...(share.mode === "view"
                  ? []
                  : [
                      "separator" as const,
                      share.directRequests
                        ? { label: "Ask for my approval first", onSelect: () => void setDirect(false) }
                        : { label: "Send requests straight to the chat", onSelect: () => setConfirming("direct") },
                      { label: "Remove waiting requests…", danger: true, onSelect: () => setConfirming("purge") },
                    ]),
              ]}
            />
          )}
          <Button size="sm" variant="ghost" onClick={onRevoke} aria-label={`Revoke the link ${title}`}>
            Revoke
          </Button>
        </div>
      </div>
      {editing && <LinkEditor key={editing} canvasRef={canvasRef} share={share} field={editing} onDone={onChanged} onCancel={() => onEdit(null)} />}
      <Problem>{error}</Problem>
      <ConfirmDialog
        open={confirming === "direct"}
        onClose={() => setConfirming(null)}
        onConfirm={() => setDirect(true)}
        title="Send requests straight to the chat?"
        message={requestsNote(share.mode, true)?.text}
        confirmLabel="Send without approval"
        pending={pending}
      />
      <ConfirmDialog
        open={confirming === "purge"}
        onClose={() => setConfirming(null)}
        onConfirm={purge}
        title="Remove this link's waiting requests?"
        message={PURGE_TEXT}
        confirmLabel="Remove"
        danger
        pending={pending}
      />
    </li>
  );
}

/** Asks before a link is turned off, and offers to take its uploads along. */
function RevokeDialog({
  canvasRef,
  share,
  archived,
  checking,
  onClose,
  onDone,
}: {
  canvasRef: string;
  share: OwnerShare;
  archived: boolean;
  /** The link is being read again: a guest may have uploaded since the list was loaded. */
  checking: boolean;
  onClose: () => void;
  onDone: (result: RevokeResult, data: SharesData, asked: boolean) => void;
}) {
  const panels = usePanels();
  const { run, pending, error } = useActionRunner();
  const [removeImages, setRemoveImages] = useState(false);
  const [purgeRequests, setPurgeRequests] = useState(false);
  // Removing images changes elements, which an archived canvas does not allow.
  const offerImages = canRemoveImages(share) && !archived;
  const waiting = waitingRequests(share);
  // A view link sent no request. For the others the list only knows how many wait for approval, not how many were approved and not yet taken.
  const offerPurge = share.mode !== "view";

  const revoke = async () => {
    if (!panels || pending || checking) return;
    const r = await run(() => panels.actions.revokeShare(canvasRef, share.id, { removeImages: offerImages && removeImages, purgeRequests: offerPurge && purgeRequests }, { refresh: false }), { inline: true });
    if (r) onDone(r.result, r.data, offerImages && removeImages);
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title="Turn off this link?"
      description="People who have it will see that it is not available. This cannot be undone."
      size="sm"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={pending} autoFocus>
            Cancel
          </Button>
          <Button variant="danger" onClick={() => void revoke()} loading={pending || checking}>
            Revoke
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 pb-1">
        <div className="flex min-w-0 items-center gap-1.5 text-[13px]">
          <span className="truncate font-medium">{linkTitle(share)}</span>
          <LinkChips share={share} />
        </div>
        {offerImages && (
          <Checkbox
            checked={removeImages}
            onChange={(e) => setRemoveImages(e.target.checked)}
            label={`Also remove the ${pluralize(share.images?.count ?? 0, "image")} added through this link (${formatBytes(share.images?.bytes ?? 0)})`}
          />
        )}
        {offerPurge && (
          <div className="flex flex-col gap-1">
            <Checkbox
              checked={purgeRequests}
              onChange={(e) => setPurgeRequests(e.target.checked)}
              label={`Also remove the requests from this link that no chat has picked up${waiting ? ` (${waiting} ${waiting === 1 ? "waits" : "wait"} for your approval)` : ""}`}
            />
            {purgeRequests && <p className="pl-6 text-xs text-fg-subtle">{PURGE_TEXT}</p>}
          </div>
        )}
        <Problem>{error}</Problem>
      </div>
    </Dialog>
  );
}

/**
 * The Share dialog of the canvas page (docs/canvas/SPEC.md 8.11): make a temporary or a permanent
 * link, copy it, see when it was last used, change it and turn it off. The shell opens it from the
 * Share button.
 */
export function ShareDialog({ open, onClose, canvasRef, archived: knownArchived, currentFrame, onLinks, onImagesRemoved, onRequestsChanged, announce }: ShareDialogProps) {
  const panels = usePanels();
  const router = useRouter();
  const [data, setData] = useState<SharesData | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ id: string; field: EditField } | null>(null);
  const [revoking, setRevoking] = useState<{ id: string; checking: boolean } | null>(null);
  const [notice, setNotice] = useState("");
  const headingId = useId();

  const report = useRef(onLinks);
  useEffect(() => {
    report.current = onLinks;
  });
  const take = (next: SharesData) => {
    setData(next);
    report.current(linkCounts(next.shares));
  };

  // A frozen link made in the Versions panel changes this list and the count on the Share button.
  useEffect(
    () =>
      panels?.onShares((next) => {
        setData(next);
        report.current(linkCounts(next.shares));
      }),
    [panels],
  );

  useEffect(() => {
    if (!open || !panels) return;
    let cancelled = false;
    panels.actions.loadShares(canvasRef).then(
      (r) => {
        if (cancelled) return;
        if (!r.ok) return setLoadError(r.error);
        setLoadError(null);
        setData(r.data);
        report.current(linkCounts(r.data.shares));
      },
      () => !cancelled && setLoadError("The links could not be loaded."),
    );
    return () => {
      cancelled = true;
    };
  }, [open, panels, canvasRef]);

  const close = () => {
    setEditing(null);
    setRevoking(null);
    setNotice("");
    onClose();
  };

  /** Reads the links again: after a refusal the list and the count show what the message is about. */
  const reload = () => {
    if (panels) void panels.actions.loadShares(canvasRef).then((r) => r.ok && take(r.data), () => {});
  };

  /** Opens the question with the link as it is on the server now, so its uploads are known. */
  const askRevoke = (id: string) => {
    setRevoking({ id, checking: true });
    const checked = () => setRevoking((r) => (r?.id === id ? { id, checking: false } : r));
    if (!panels) return checked();
    panels.actions.loadShares(canvasRef).then((r) => {
      if (r.ok) take(r.data);
      checked();
    }, checked);
  };

  const revoked = (result: RevokeResult, next: SharesData, asked: boolean) => {
    take(next);
    setRevoking(null);
    setNotice(revokedNotice(result, asked));
    if (result.purgedRequests) onRequestsChanged?.();
    // The images left the canvas with the link.
    if (!result.removedElements) return;
    if (onImagesRemoved) onImagesRemoved();
    else router.refresh();
  };

  const active = data?.shares.filter((s) => s.status === "active") ?? [];
  const past = data?.shares.filter((s) => s.status !== "active") ?? [];
  const toRevoke = revoking ? active.find((s) => s.id === revoking.id) : undefined;

  return (
    <Dialog open={open} onClose={close} title="Share" description="A link opens this one canvas, and nothing else in Taskhub, without signing in." size="lg">
      <div className="flex flex-col gap-5 pb-4">
        {(data?.archived ?? knownArchived) ? (
          <Warning>This canvas is archived, so its links do not open. Restore the canvas to create a link or to change one.</Warning>
        ) : (
          <section aria-label="Create a link">
            <CreateLinkForm
              canvasRef={canvasRef}
              currentFrame={currentFrame}
              isActive={(id) => !data || active.some((s) => s.id === id)}
              onCreated={(next) => {
                take(next);
                setNotice("");
              }}
              onRefused={reload}
              announce={announce}
            />
          </section>
        )}

        <section aria-labelledby={headingId} className="border-t border-border pt-4">
          <h3 id={headingId} className="text-[13px] font-semibold">
            Active links{data ? ` (${active.length})` : ""}
          </h3>
          <p role="status" className={cn("text-xs text-fg-muted", notice && "pt-1")}>
            {notice}
          </p>
          {loadError ? (
            <Problem>{loadError}</Problem>
          ) : !data ? (
            <div className="flex flex-col gap-2 pt-2" aria-busy="true" aria-label="Loading the links">
              <Skeleton className="h-10" />
              <Skeleton className="h-10" />
            </div>
          ) : active.length === 0 ? (
            <p className="pt-1 text-[13px] text-fg-muted">No active links. Only you can open this canvas.</p>
          ) : (
            <ul className="divide-y divide-border">
              {active.map((share) => (
                <ActiveLink
                  key={share.id}
                  canvasRef={canvasRef}
                  share={share}
                  now={data.now}
                  archived={data.archived}
                  editing={editing?.id === share.id && !data.archived ? editing.field : null}
                  onEdit={(field) => {
                    setNotice("");
                    setEditing(field ? { id: share.id, field } : null);
                  }}
                  onChanged={(next, said) => {
                    take(next);
                    setEditing(null);
                    setNotice(said ?? "Link changed.");
                    // Requests were removed, or how they travel changed: the page's own list follows.
                    if (said) onRequestsChanged?.();
                  }}
                  onRevoke={() => askRevoke(share.id)}
                  announce={announce}
                />
              ))}
            </ul>
          )}
        </section>

        {past.length > 0 && data && (
          <details className="border-t border-border pt-3">
            <summary className="cursor-pointer text-[13px] font-medium text-fg-muted hover:text-fg">Past links ({past.length})</summary>
            <p className="pt-1.5 text-xs text-fg-subtle">Turned off or expired in the last 30 days. A past link cannot be turned on again: create a new one.</p>
            <ul className="divide-y divide-border">
              {past.map((share) => (
                <li key={share.id} className="py-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate text-[13px] text-fg-muted">{linkTitle(share)}</span>
                    <LinkChips share={share} />
                  </div>
                  <LinkFacts share={share} now={data.now} />
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
      {toRevoke && (
        <RevokeDialog
          key={toRevoke.id}
          canvasRef={canvasRef}
          share={toRevoke}
          archived={!!data?.archived}
          checking={!!revoking?.checking}
          onClose={() => setRevoking(null)}
          onDone={revoked}
        />
      )}
    </Dialog>
  );
}
