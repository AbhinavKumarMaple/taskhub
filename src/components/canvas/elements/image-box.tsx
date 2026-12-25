import { IMAGE_DEFAULT_MAX_H } from "@/lib/canvas/limits";
import { IMAGE_BACKINGS, IMAGE_FITS, withDefaults } from "@/lib/canvas/types";
import { LightboxTrigger } from "../lightbox";
import { CanvasImg } from "./canvas-img";
import { assetUrl, oneOf, type ElementBoxProps } from "./shared";

/** A picture with its caption. With `interactive` the picture is a button that opens the lightbox. */
export function ImageBox({ element, semantics, assetBase, interactive }: ElementBoxProps<"image">) {
  const el = withDefaults(element);
  const fit = oneOf(IMAGE_FITS, el.fit, "contain");
  const backing = oneOf(IMAGE_BACKINGS, el.backing, "white");
  const src = assetUrl(assetBase, el.asset);
  // The server crops a picture taller than this to the top of its box, see 3.7.
  const tall = fit === "cover" && el.h >= IMAGE_DEFAULT_MAX_H;

  const picture = <CanvasImg key={src} src={src} alt={el.alt} width={el.w} height={el.h} fit={fit} backing={backing} className="h-full w-full" />;
  const body = (
    <>
      <div className="cv-hairline relative min-h-0 flex-1 overflow-hidden rounded-[3px]">
        {interactive ? (
          <LightboxTrigger
            image={{ src, alt: el.alt, caption: el.caption, backing, downloadHref: assetUrl(assetBase, el.asset, true) }}
            className="h-full w-full"
          >
            {picture}
          </LightboxTrigger>
        ) : (
          picture
        )}
        {tall && (
          <span className="pointer-events-none absolute right-2 bottom-2 rounded-full border border-border bg-surface px-2 py-0.5 text-[11px] font-medium text-fg-muted shadow-sm">
            Tall image, open to see all
          </span>
        )}
      </div>
      {el.caption &&
        (semantics === "document" ? (
          <figcaption title={el.caption} className="mt-1 line-clamp-2 shrink-0 text-xs text-fg-muted">
            {el.caption}
          </figcaption>
        ) : (
          <div title={el.caption} className="mt-1 line-clamp-2 shrink-0 text-xs text-fg-muted">
            {el.caption}
          </div>
        ))}
    </>
  );
  const box = "flex h-full w-full flex-col";
  return semantics === "document" ? <figure className={box}>{body}</figure> : <div className={box}>{body}</div>;
}
