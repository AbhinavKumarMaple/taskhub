/**
 * How much room images take (docs/canvas/SPEC.md 5.13, "Storage report"): per canvas, per Space and
 * over the whole store. Each figure comes from one aggregate query, never from a query per canvas.
 */
import { sql, type SQL } from "drizzle-orm";
import type { DbOrTx } from "../db";
import type { Access, ImageUsage, SpaceImageStorage } from "@/lib/types";
import { ORPHAN_ASSET_HOURS } from "@/lib/canvas/limits";
import { canSeeSpace, rowsOf, toSpaceRef } from "./context";

/** What one canvas uses: the images its live elements name, each counted once. */
export type CanvasImageUsage = { imageBytes: number; imageCount: number };

export const NO_IMAGES: CanvasImageUsage = { imageBytes: 0, imageCount: 0 };

/**
 * One row per (canvas, asset) that a live image or comparison of the canvas names. `e` is
 * `canvas_elements`. An id that is not a whole number names nothing and is left out.
 */
const liveUses = (where: SQL = sql`true`) => sql`
  select distinct e.canvas_id, x.id::int as asset_id
  from canvas_elements e
  cross join lateral (values (e.props->>'asset'), (e.props->'before'->>'asset'), (e.props->'after'->>'asset')) as x(id)
  where e.deleted_at is null and e.kind in ('image', 'compare') and x.id ~ '^[0-9]{1,9}$' and ${where}`;

/**
 * The bytes and the number of images each of these canvases uses, in one query. An image used on two
 * canvases counts on both, so the figures of a Space can add up to more than the Space stores. A canvas
 * without images is not in the map.
 */
export async function canvasImageUsage(q: DbOrTx, canvasIds: readonly number[]): Promise<Map<number, CanvasImageUsage>> {
  const out = new Map<number, CanvasImageUsage>();
  if (!canvasIds.length) return out;
  const ids = sql.join(
    canvasIds.map((id) => sql`${id}`),
    sql`, `,
  );
  const rows = rowsOf<{ canvas_id: number; bytes: unknown; n: unknown }>(
    await q.execute(sql`
      select u.canvas_id, coalesce(sum(a.size), 0)::float8 as bytes, count(*)::int as n
      from (${liveUses(sql`e.canvas_id in (${ids})`)}) u
      join canvases c on c.id = u.canvas_id
      join canvas_assets a on a.id = u.asset_id and a.space_id = c.space_id
      group by u.canvas_id`),
  );
  for (const r of rows) out.set(Number(r.canvas_id), { imageBytes: Number(r.bytes), imageCount: Number(r.n) });
  return out;
}

/**
 * True when nothing names the asset but the snapshot of a guest's request that still waits for the
 * owner's approval (or was turned down while it waited). A chat may not read such a picture or place
 * it on a canvas: nothing a guest sent reaches a chat before the owner approves it (section 15.4).
 * False as soon as a live element or a request that was sent to chats names the same image.
 */
export async function heldForApproval(q: DbOrTx, spaceId: string, assetId: number): Promise<boolean> {
  const [row] = rowsOf<{ held: boolean }>(
    await q.execute(sql`
      select (
        exists (select 1 from canvas_requests r where r.space_id = ${spaceId} and r.snapshot_asset_id = ${assetId} and r.sent_at is null)
        and not exists (select 1 from canvas_requests r where r.space_id = ${spaceId} and r.snapshot_asset_id = ${assetId} and r.sent_at is not null)
        and not exists (
          select 1 from (${liveUses(sql`e.canvas_id in (select c.id from canvases c where c.space_id = ${spaceId})`)}) u where u.asset_id = ${assetId}
        )
      ) as held`),
  );
  return row?.held === true;
}

/** The sum of these figures: what the caller's own Spaces store together. */
export const sumUsage = (rows: readonly ImageUsage[]): ImageUsage => rows.reduce(add, ZERO);

const ZERO: ImageUsage = { attachmentBytes: 0, canvasAssetBytes: 0, linkAssetBytes: 0, unusedBytes: 0, unusedCount: 0, removableBytes: 0, removableCount: 0, imageCount: 0, attachmentCount: 0 };

const add = (a: ImageUsage, b: ImageUsage): ImageUsage => ({
  attachmentBytes: a.attachmentBytes + b.attachmentBytes,
  canvasAssetBytes: a.canvasAssetBytes + b.canvasAssetBytes,
  linkAssetBytes: a.linkAssetBytes + b.linkAssetBytes,
  unusedBytes: a.unusedBytes + b.unusedBytes,
  unusedCount: a.unusedCount + b.unusedCount,
  removableBytes: a.removableBytes + b.removableBytes,
  removableCount: a.removableCount + b.removableCount,
  imageCount: a.imageCount + b.imageCount,
  attachmentCount: a.attachmentCount + b.attachmentCount,
});

/**
 * The true stored amounts, in one query: `total` over the whole database, because the cap covers it,
 * and `spaces` for the Spaces of the caller that are not archived, by name. An image is stored once per
 * Space however many canvases use it, and it is "unused" when no live element of any canvas names it
 * and it is not the snapshot of a request that is kept (section 15).
 *
 * "Removable" is the part of the unused images the orphan cleanup deletes at `now`: nothing a saved
 * version or a removed element names, and stored more than `ORPHAN_ASSET_HOURS` ago. Versions and
 * removed elements are read only for the Spaces that have an unused image, so a store with nothing
 * unused, which is the usual state, pays nothing for this figure.
 */
export async function imageStorageReport(q: DbOrTx, access: Access, now: Date = new Date()): Promise<{ total: ImageUsage; spaces: SpaceImageStorage[] }> {
  const cutoff = new Date(now.getTime() - ORPHAN_ASSET_HOURS * 3_600_000).toISOString();
  type Row = {
    id: string;
    name: string;
    color: string;
    archived: boolean;
    attachment_bytes: unknown;
    attachment_n: unknown;
    asset_bytes: unknown;
    asset_n: unknown;
    link_bytes: unknown;
    unused_bytes: unknown;
    unused_n: unknown;
    removable_bytes: unknown;
    removable_n: unknown;
  };
  const rows = rowsOf<Row>(
    await q.execute(sql`
      with uses as (
        select distinct c.space_id, u.asset_id
        from (${liveUses()}) u
        join canvases c on c.id = u.canvas_id
        union select r.space_id, r.snapshot_asset_id from canvas_requests r where r.snapshot_asset_id is not null
      ), unused as (
        select a.id, a.space_id
        from canvas_assets a
        left join uses u on u.asset_id = a.id and u.space_id = a.space_id
        where u.asset_id is null
      ), kept as (
        select distinct c.space_id, x.id::int as asset_id
        from canvas_elements e
        join canvases c on c.id = e.canvas_id
        cross join lateral (values (e.props->>'asset'), (e.props->'before'->>'asset'), (e.props->'after'->>'asset')) as x(id)
        where e.deleted_at is not null and x.id ~ '^[0-9]{1,9}$' and c.space_id in (select space_id from unused)
        union
        select distinct c.space_id, x.id::int
        from canvas_versions v
        join canvases c on c.id = v.canvas_id
        cross join lateral (
          select jsonb_path_query(v.data, '$.elements[*].asset') #>> '{}'
          union all select jsonb_path_query(v.data, '$.elements[*].before.asset') #>> '{}'
          union all select jsonb_path_query(v.data, '$.elements[*].after.asset') #>> '{}'
        ) as x(id)
        where x.id ~ '^[0-9]{1,9}$' and c.space_id in (select space_id from unused)
      ), assets as (
        select
          a.space_id,
          sum(a.size)::float8 as bytes,
          count(*)::int as n,
          coalesce(sum(a.size) filter (where a.share_id is not null), 0)::float8 as link_bytes,
          coalesce(sum(a.size) filter (where u.asset_id is null), 0)::float8 as unused_bytes,
          (count(*) filter (where u.asset_id is null))::int as unused_n,
          coalesce(sum(a.size) filter (where u.asset_id is null and k.asset_id is null and a.touched_at < ${cutoff}::timestamptz), 0)::float8 as removable_bytes,
          (count(*) filter (where u.asset_id is null and k.asset_id is null and a.touched_at < ${cutoff}::timestamptz))::int as removable_n
        from canvas_assets a
        left join uses u on u.asset_id = a.id and u.space_id = a.space_id
        left join kept k on k.asset_id = a.id and k.space_id = a.space_id
        group by a.space_id
      ), shots as (
        select t.space_id, sum(f.size)::float8 as bytes, count(*)::int as n
        from attachments f
        join tasks t on t.id = f.task_id
        group by t.space_id
      )
      select
        s.id, s.name, s.color, (s.archived_at is not null) as archived,
        coalesce(shots.bytes, 0)::float8 as attachment_bytes, coalesce(shots.n, 0)::int as attachment_n,
        coalesce(assets.bytes, 0)::float8 as asset_bytes, coalesce(assets.n, 0)::int as asset_n,
        coalesce(assets.link_bytes, 0)::float8 as link_bytes,
        coalesce(assets.unused_bytes, 0)::float8 as unused_bytes, coalesce(assets.unused_n, 0)::int as unused_n,
        coalesce(assets.removable_bytes, 0)::float8 as removable_bytes, coalesce(assets.removable_n, 0)::int as removable_n
      from spaces s
      left join assets on assets.space_id = s.id
      left join shots on shots.space_id = s.id
      order by lower(s.name), s.id`),
  );
  let total = ZERO;
  const spaces: SpaceImageStorage[] = [];
  for (const r of rows) {
    const usage: ImageUsage = {
      attachmentBytes: Number(r.attachment_bytes),
      canvasAssetBytes: Number(r.asset_bytes),
      linkAssetBytes: Number(r.link_bytes),
      unusedBytes: Number(r.unused_bytes),
      unusedCount: Number(r.unused_n),
      removableBytes: Number(r.removable_bytes),
      removableCount: Number(r.removable_n),
      imageCount: Number(r.asset_n),
      attachmentCount: Number(r.attachment_n),
    };
    total = add(total, usage);
    if (!r.archived && canSeeSpace(access, r.id)) spaces.push({ space: toSpaceRef(r), ...usage });
  }
  return { total, spaces };
}
