import { CanvasMarkdown } from "@/components/ui/markdown";
import { noteColor } from "@/lib/canvas/colors";
import { NOTE_STYLES, TEXT_SIZES, withDefaults } from "@/lib/canvas/types";
import { NoteClip } from "./note-clip";
import { colorOf, oneOf, TEXT_PX, type ElementBoxProps } from "./shared";

const HEADING_FACTOR = 1.5;
/** The line heights the server's size estimate counts with (src/lib/canvas/estimate.ts), so a note it sized is not clipped. */
const LINE_PX = { s: 17, m: 20, l: 26 } as const;

/** A note: Markdown, a sticky with a filled background, or a heading in large bold text. */
export function NoteBox({ element, semantics, interactive }: ElementBoxProps<"note">) {
  const el = withDefaults(element);
  const style = oneOf(NOTE_STYLES, el.style, "plain");
  const size = oneOf(TEXT_SIZES, el.size, "m");
  const px = TEXT_PX[size];
  const color = colorOf(noteColor(style, el.color));

  let body: React.ReactNode;
  if (style === "heading") {
    const heading = { className: "font-semibold tracking-tight break-words whitespace-pre-wrap", style: { fontSize: px * HEADING_FACTOR, lineHeight: "30px" } };
    body = semantics === "document" ? <h3 {...heading}>{el.text}</h3> : <div {...heading}>{el.text}</div>;
  } else {
    body = (
      <div style={{ fontSize: px, lineHeight: `${LINE_PX[size]}px` }}>
        <CanvasMarkdown>{el.text}</CanvasMarkdown>
      </div>
    );
  }

  // The edge is an inset shadow and not a border, so it takes no room from the text.
  const boxStyle = color ? { backgroundColor: color.bg, boxShadow: `inset 0 0 0 1px ${color.border}`, color: color.fg } : undefined;
  return (
    <div className="h-full w-full rounded-md" style={boxStyle}>
      {interactive ? (
        <NoteClip className="p-3">{body}</NoteClip>
      ) : (
        <div className="h-full w-full overflow-hidden p-3">{body}</div>
      )}
    </div>
  );
}
