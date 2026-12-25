import type { CanvasElement } from "@/lib/canvas/types";
import { ChartBox } from "./chart-box";
import { CompareBox } from "./compare-box";
import { FrameBox } from "./frame-box";
import { ImageBox } from "./image-box";
import { NoteBox } from "./note-box";
import { ShapeBox } from "./shape-box";
import type { ElementBoxProps, Semantics } from "./shared";

export { ChartBox, CompareBox, FrameBox, ImageBox, NoteBox, ShapeBox };
export { ConnectorLabel, ConnectorPath, layoutConnectors } from "./connector-path";
export { canvasLayout, CONNECTOR_LABEL_Z, CONNECTOR_Z, stackingOf, type CanvasLayout } from "./layout";
export { connectionLabel, cut, elementLabel, elementText, KIND_NAMES, SHAPE_NAMES } from "./labels";
export { assetUrl, TaskChip, type ElementBoxProps, type Semantics } from "./shared";

type BoxProps = Omit<ElementBoxProps<"note">, "element"> & { element: Exclude<CanvasElement, { kind: "connector" }>; headingId?: string };

/** The content of one element. It fills its wrapper and never positions itself. A connector is drawn by `ConnectorPath`. */
export function ElementBox({ element, headingId, ...rest }: BoxProps) {
  switch (element.kind) {
    case "frame":
      return <FrameBox element={element} headingId={headingId} {...rest} />;
    case "note":
      return <NoteBox element={element} {...rest} />;
    case "shape":
      return <ShapeBox element={element} {...rest} />;
    case "image":
      return <ImageBox element={element} {...rest} />;
    case "compare":
      return <CompareBox element={element} {...rest} />;
    case "chart":
      return <ChartBox element={element} {...rest} />;
    default:
      return null;
  }
}

export type { Semantics as ElementSemantics };
