import { FRAME_HEADER } from "@/lib/canvas/limits";
import { withDefaults } from "@/lib/canvas/types";
import { colorOf, formatDay, TaskChip, type ElementBoxProps } from "./shared";

/**
 * A frame's background and title bar. Its children are drawn by whoever places the frame: the
 * static view puts them in the frame's `<section>`, the editor draws them as nodes of their own.
 */
export function FrameBox({
  element,
  semantics,
  taskLinks,
  headingId,
}: ElementBoxProps<"frame"> & {
  /** Document markup only: the generated id of the `<h2>`, which the section is labelled by. */
  headingId?: string;
}) {
  const el = withDefaults(element);
  const day = formatDay(el.createdAt);
  const color = colorOf(el.color);
  const title = "min-w-0 truncate text-[14px] font-semibold leading-5";
  return (
    <div className="cv-hairline flex h-full w-full flex-col overflow-hidden rounded-lg bg-surface">
      <div
        className="cv-frame-head flex shrink-0 items-center gap-2 border-b border-border bg-surface-2 px-3"
        style={{ height: FRAME_HEADER, ...(color ? { backgroundColor: color.bg, borderBottomColor: color.border } : {}) }}
      >
        {semantics === "document" ? (
          <h2 id={headingId} className={title} title={el.title}>
            {el.title}
          </h2>
        ) : (
          <div className={title} title={el.title}>
            {el.title}
          </div>
        )}
        {el.task && <TaskChip task={el.task} link={taskLinks} />}
        {day && (
          <time dateTime={el.createdAt} data-cv-day="" className="ml-auto shrink-0 pl-2 text-xs text-fg-subtle tabular-nums" title={`Added ${day} by ${el.createdBy}`}>
            {day}
          </time>
        )}
      </div>
    </div>
  );
}
