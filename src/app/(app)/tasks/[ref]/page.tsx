import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { isInAnotherSpace, requireFocus } from "@/server/focus";
import { isAppError } from "@/server/errors";
import { loadTaskDetail } from "@/server/actions/task-detail-data";
import { OtherSpace } from "@/components/shell/other-space";
import { TaskDetail } from "@/components/task/task-detail";
import { isTaskRef } from "@/lib/format";

export async function generateMetadata({ params }: PageProps<"/tasks/[ref]">): Promise<Metadata> {
  const { ref } = await params;
  return { title: decodeURIComponent(ref).toUpperCase() };
}

/** Full-page task detail (same component as the sheet). */
export default async function TaskDetailPage({ params, searchParams }: PageProps<"/tasks/[ref]">) {
  const [{ ref: raw }, sp] = await Promise.all([params, searchParams]);
  const focus = await requireFocus(sp);
  const ref = decodeURIComponent(raw).trim().toUpperCase();
  if (!isTaskRef(ref)) notFound();
  let data;
  try {
    data = await loadTaskDetail(focus.access, ref);
  } catch (err) {
    if (!isAppError(err) || err.code !== "not_found") throw err;
    if (await isInAnotherSpace(focus, "task", ref)) return <OtherSpace kind="task" itemRef={ref} locked={focus.locked} />;
    notFound();
  }
  return <TaskDetail data={data} mode="page" />;
}
