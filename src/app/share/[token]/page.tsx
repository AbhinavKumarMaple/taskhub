import type { Metadata } from "next";
import { connection } from "next/server";
import { cache } from "react";
import { spendShareUnits } from "@/app/api/share/_lib/limit";
import { CanvasShell } from "@/components/canvas/canvas-shell";
import { CanvasStatic, type CanvasHead } from "@/components/canvas/canvas-static";
import type { ShareSnapshot } from "@/lib/types";
import { isAppError } from "@/server/errors";
import { resolveShare, shareSnapshot } from "@/server/service/canvas-shares";
import { parseShareToken } from "@/server/share-token";
import { DEAD_LINK_HEADING, DEAD_LINK_TEXT, DEAD_LINK_TITLE } from "../dead-link";

// The layout opts the route out of the static shell check. Each segment opts out of the navigation
// check for itself, and this page blocks on purpose: it reads the link before it sends any markup.
export const instant = false;

const LIMITED_TITLE = "Too many requests";
const LIMITED_TEXT = "Too many requests, try again in a minute.";

type Loaded = { state: "open"; shareId: string; snapshot: ShareSnapshot } | { state: "dead" } | { state: "limited" };

/**
 * One read per request, shared by the metadata and the page. It takes no cookie and builds no Access:
 * the token is the only credential. Everything here runs at request time, so no canvas data is ever
 * part of a prerendered shell.
 */
const load = cache(async (token: string): Promise<Loaded> => {
  await connection();
  const shareId = parseShareToken(token);
  if (!shareId) return { state: "dead" };
  const now = new Date();
  try {
    spendShareUnits(shareId, "page", now);
    const resolved = await resolveShare(token, now);
    return { state: "open", shareId, snapshot: await shareSnapshot(resolved, now) };
  } catch (err) {
    if (isAppError(err) && err.code === "not_found") return { state: "dead" };
    if (isAppError(err) && err.code === "rate_limited") return { state: "limited" };
    throw err;
  }
});

export async function generateMetadata({ params }: PageProps<"/share/[token]">): Promise<Metadata> {
  const loaded = await load((await params).token);
  const title = loaded.state === "open" ? loaded.snapshot.title : loaded.state === "limited" ? LIMITED_TITLE : DEAD_LINK_TITLE;
  return { title: { absolute: title }, robots: { index: false, follow: false } };
}

function Message({ heading, text }: { heading: string; text: string }) {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-bg px-6">
      <div className="max-w-[420px]">
        <h1 className="text-lg font-semibold text-fg">{heading}</h1>
        <p className="mt-2 text-sm text-fg-muted">{text}</p>
      </div>
    </main>
  );
}

export default async function SharePage({ params }: PageProps<"/share/[token]">) {
  const { token } = await params;
  const loaded = await load(token);
  if (loaded.state === "dead") return <Message heading={DEAD_LINK_HEADING} text={DEAD_LINK_TEXT} />;
  if (loaded.state === "limited") return <Message heading={LIMITED_TITLE} text={LIMITED_TEXT} />;

  const { snapshot, shareId } = loaded;
  const mode = snapshot.mode === "edit" && !snapshot.frozen ? "edit" : "view";
  const canvas: CanvasHead = { ref: null, title: snapshot.title, description: snapshot.description, seq: snapshot.seq, archived: false };
  const assetBase = `/api/share/${token}/assets`;
  return (
    // The shell fills the viewport and holds the header, the title and the line for a browser without JavaScript.
    <main>
      <CanvasShell
        canvas={canvas}
        mode={mode}
        transport={{ kind: "share", token }}
        viewKey={shareId}
        assetBase={assetBase}
        share={{
          mode: snapshot.mode,
          frozen: snapshot.frozen,
          frozenAt: snapshot.frozenAt?.toISOString() ?? null,
          expiresAt: snapshot.expiresAt?.toISOString() ?? null,
          expiresInSeconds: snapshot.expiresInSeconds,
        }}
      >
        <CanvasStatic canvas={canvas} elements={snapshot.elements} assetBase={assetBase} mode={mode} taskLinks={false} />
      </CanvasShell>
    </main>
  );
}
