import { COMPARE_MODES, withDefaults } from "@/lib/canvas/types";
import { CompareView } from "./compare-view";
import { assetUrl, oneOf, TaskChip, type ElementBoxProps } from "./shared";

/**
 * A before and after pair: the title, the task chip, two panes with their labels above them and the
 * note below. Side by side is what the server renders.
 */
export function CompareBox({ element, semantics, assetBase, taskLinks, interactive }: ElementBoxProps<"compare">) {
  const el = withDefaults(element);
  const side = (s: typeof el.before) => ({
    src: assetUrl(assetBase, s.asset),
    alt: s.alt,
    label: s.label,
    downloadHref: assetUrl(assetBase, s.asset, true),
  });
  const body = (
    <>
      <CompareView
        title={el.title}
        chip={el.task ? <TaskChip task={el.task} link={taskLinks} /> : undefined}
        sides={{ before: side(el.before), after: side(el.after) }}
        defaultMode={oneOf(COMPARE_MODES, el.mode, "side")}
        box={{ w: el.w, h: el.h }}
        interactive={interactive}
      />
      {el.note &&
        (semantics === "document" ? (
          <figcaption title={el.note} className="mt-2 max-h-[30%] shrink-0 overflow-hidden text-[13px] leading-5 text-fg-muted">
            {el.note}
          </figcaption>
        ) : (
          <div title={el.note} className="mt-2 max-h-[30%] shrink-0 overflow-hidden text-[13px] leading-5 text-fg-muted">
            {el.note}
          </div>
        ))}
    </>
  );
  const box = "cv-hairline flex h-full w-full flex-col overflow-hidden rounded-lg bg-surface p-4";
  if (semantics === "document")
    return (
      <figure role="group" aria-label={el.title ? `Comparison: ${el.title}` : "Comparison"} className={box}>
        {body}
      </figure>
    );
  return <div className={box}>{body}</div>;
}
