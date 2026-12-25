import { Skeleton } from "@/components/ui/misc";

/** Suspense boundary for this segment: the header, the filter and a few rows, as still blocks that pulse. */
export default function Loading() {
  return (
    <div className="flex flex-col gap-3" aria-busy="true" aria-label="Loading canvases">
      <div className="flex items-start justify-between gap-3 pb-1">
        <div className="flex flex-col gap-2">
          <Skeleton className="h-6 w-32" />
          <Skeleton className="h-4 w-64" />
        </div>
        <Skeleton className="h-8 w-28" />
      </div>
      <Skeleton className="h-7 w-64" />
      <div className="flex flex-col gap-px overflow-hidden rounded-lg border border-border">
        {Array.from({ length: 5 }, (_, i) => (
          <Skeleton key={i} className="h-11 rounded-none bg-surface" />
        ))}
      </div>
    </div>
  );
}
