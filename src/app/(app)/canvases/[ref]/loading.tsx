import { Skeleton } from "@/components/ui/misc";

/** Suspense boundary for the canvas page: the top bar and three frame-shaped blocks. */
export default function Loading() {
  return (
    <div className="-m-6 flex h-[calc(100%+3rem)] flex-col" aria-busy="true" aria-label="Loading canvas">
      <div className="flex h-12 shrink-0 items-center gap-3 border-b border-border bg-surface px-3">
        <Skeleton className="size-8" />
        <Skeleton className="h-5 w-56" />
        <Skeleton className="ml-auto h-8 w-24 max-md:hidden" />
        <Skeleton className="h-8 w-28" />
      </div>
      <div className="flex min-h-0 flex-1 gap-10 overflow-hidden p-8">
        <Skeleton className="h-[60%] w-[min(520px,70%)] shrink-0 bg-surface" />
        <Skeleton className="h-[45%] w-[420px] shrink-0 bg-surface max-md:hidden" />
        <Skeleton className="h-[70%] w-[480px] shrink-0 bg-surface max-lg:hidden" />
      </div>
    </div>
  );
}
