import { DEFAULT_SHAPE_COLOR } from "@/lib/canvas/colors";
import { SHAPES, TEXT_SIZES, withDefaults, type ShapeName } from "@/lib/canvas/types";
import { SHAPE_NAMES } from "./labels";
import { colorOf, oneOf, TEXT_PX, type ElementBoxProps } from "./shared";

const STROKE = 1.5;
const LINE_HEIGHT = 1.35;

function Outline({ shape, w, h }: { shape: ShapeName; w: number; h: number }) {
  const i = STROKE / 2;
  if (shape === "ellipse") return <ellipse cx={w / 2} cy={h / 2} rx={w / 2 - i} ry={h / 2 - i} />;
  if (shape === "diamond") return <polygon points={`${w / 2},${i} ${w - i},${h / 2} ${w / 2},${h - i} ${i},${h / 2}`} />;
  if (shape === "cylinder") {
    const cap = Math.min(14, h / 5);
    return (
      <>
        <path d={`M ${i},${cap} V ${h - cap} A ${w / 2 - i} ${cap - i} 0 0 0 ${w - i},${h - cap} V ${cap}`} />
        <ellipse cx={w / 2} cy={cap} rx={w / 2 - i} ry={cap - i} />
      </>
    );
  }
  return <rect x={i} y={i} width={w - STROKE} height={h - STROKE} rx={shape === "pill" ? (h - STROKE) / 2 : 8} />;
}

/** A flowchart shape with a centred label that shows as many whole lines as fit. */
export function ShapeBox({ element, semantics }: ElementBoxProps<"shape">) {
  const el = withDefaults(element);
  const shape = oneOf(SHAPES, el.shape, "rect");
  const px = TEXT_PX[oneOf(TEXT_SIZES, el.size, "m")];
  const color = colorOf(el.color) ?? colorOf(DEFAULT_SHAPE_COLOR)!;
  const w = Math.max(el.w, 1);
  const h = Math.max(el.h, 1);

  // An ellipse and a diamond are narrow at the top and bottom, so their text uses the middle part.
  const inner = shape === "diamond" || shape === "ellipse";
  const padX = inner ? w * 0.18 : shape === "pill" ? Math.min(h / 3, 20) : 12;
  const top = shape === "cylinder" ? Math.min(14, h / 5) * 2 : inner ? h * 0.2 : 6;
  const bottom = inner ? h * 0.2 : 6;
  const lines = Math.max(1, Math.floor((h - top - bottom) / (px * LINE_HEIGHT)));

  return (
    <div
      className="relative h-full w-full"
      {...(semantics === "document" ? (el.label ? { role: "img", "aria-label": `${SHAPE_NAMES[shape]}: ${el.label}` } : { "aria-hidden": true }) : {})}
    >
      <svg aria-hidden className="absolute inset-0 h-full w-full" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" fill={color.bg} stroke={color.border} strokeWidth={STROKE}>
        <Outline shape={shape} w={w} h={h} />
      </svg>
      {el.label && (
        <div className="absolute inset-0 flex items-center justify-center" style={{ padding: `${top}px ${padX}px ${bottom}px`, color: color.fg }}>
          <span
            title={el.label}
            className="overflow-hidden text-center font-medium break-words"
            style={{ fontSize: px, lineHeight: LINE_HEIGHT, display: "-webkit-box", WebkitBoxOrient: "vertical", WebkitLineClamp: lines }}
          >
            {el.label}
          </span>
        </div>
      )}
    </div>
  );
}
