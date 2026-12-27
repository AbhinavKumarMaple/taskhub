"use client";

import { removeUnusedImagesAction } from "@/app/(app)/canvases/actions";
import { useActionRunner } from "@/components/content/use-action";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import { formatLimit, ORPHAN_ASSET_HOURS } from "@/lib/canvas/limits";
import { formatSize, storageBar, unusedLine, usedBytes, type StorageSegment, type StorageView } from "@/lib/canvas/storage";
import { pluralize } from "@/lib/format";

/**
 * Image storage on the Canvases page (docs/canvas/SPEC.md 8.2): what is stored against the limit, split
 * into canvas images and task screenshots. With a Space focused the figures are that Space's own, and
 * the other Spaces are one quiet part of the bar. While other Spaces are hidden only the Space's own
 * figures are here.
 */
export function StorageBar({ view }: { view: StorageView }) {
  const { run, pending } = useActionRunner();
  const toast = useToast();
  const bar = storageBar(view);
  if (!bar) return null;
  const { scope, segments, warn } = bar;
  const limit = formatLimit(view.limitBytes);
  // Forced colours drop backgrounds, so each part of the bar and each dot of the legend keeps an edge there.
  const tone = (s: StorageSegment) =>
    cn("forced-colors:border forced-colors:border-[CanvasText]", s.key === "others" ? "bg-border-strong" : cn(warn ? "bg-waiting" : "bg-accent", s.key === "tasks" && "opacity-55"));
  const summary = segments.map((s) => `${s.label} ${formatSize(s.bytes)}`).join(", ");
  const unused = unusedLine(scope, ORPHAN_ASSET_HOURS);

  const removeUnused = async () => {
    const r = await run(() => removeUnusedImagesAction(), { errorTitle: "Could not remove the images" });
    if (!r) return;
    if (r.removed > 0) toast.success(`Removed ${pluralize(r.removed, "unused image")}`, `${formatSize(r.bytes)} freed.`);
    else
      toast.toast({
        title: "Nothing to remove yet",
        description: `An image stays while a saved version or a removed element can bring it back, and for ${ORPHAN_ASSET_HOURS} hours after it was added.`,
        durationMs: 10000,
      });
  };

  return (
    <section aria-label="Image storage" className="mb-4 rounded-lg border border-border bg-surface px-3 py-2.5 text-[13px]">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 className="font-medium">Image storage</h2>
        <p className="tabular-nums text-fg-muted">
          {view.space && <>{formatSize(usedBytes(view.space))} in this Space</>}
          {view.space && view.total && ". "}
          {view.total && (
            <span className={cn(warn && "font-medium text-waiting-fg")}>
              {formatSize(usedBytes(view.total))} of {limit}
              {view.space ? " in all Spaces" : " used"}
            </span>
          )}
        </p>
      </div>
      <div role="img" aria-label={`${summary}. The limit is ${limit}.${warn ? " Nearly full." : ""}`} className="mt-2 flex h-1.5 w-full gap-px overflow-hidden rounded-full bg-surface-3">
        {segments.map((s) => s.bytes > 0 && <span key={s.key} className={cn("h-full min-w-0.5", tone(s))} style={{ width: `${s.percent}%` }} />)}
      </div>
      <ul className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-fg-muted">
        {segments.map((s) => (
          <li key={s.key} className="inline-flex items-center gap-1.5 tabular-nums">
            <span aria-hidden className={cn("size-2 shrink-0 rounded-full", tone(s))} />
            {s.label} {formatSize(s.bytes)}
          </li>
        ))}
        {scope.linkAssetBytes > 0 && <li className="tabular-nums">{formatSize(scope.linkAssetBytes)} came through links</li>}
        {unused && (
          <li className="inline-flex flex-wrap items-center gap-2 tabular-nums">
            {unused.text}
            {/* Shown only when a press removes something: an image a version holds, or a new one, stays. */}
            {unused.removable && (
              <Button variant="outline" size="xs" onClick={removeUnused} loading={pending}>
                Remove unused images
              </Button>
            )}
          </li>
        )}
      </ul>
      <p className="mt-2 text-xs text-fg-subtle">
        Each canvas below shows the images it uses. An image used on two canvases counts on both, so the rows can add up to more than the total.
      </p>
    </section>
  );
}
