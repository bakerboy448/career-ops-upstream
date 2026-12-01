import { Skeleton } from "@/components/ui/skeleton";

export default function StoredJdLoading() {
  return (
    <div className="mx-auto max-w-3xl px-4 py-6 sm:px-6 sm:py-8" aria-label="Loading job description">
      <Skeleton className="h-4 w-20" />
      <Skeleton className="mt-5 h-8 w-80 max-w-[80%]" />
      <Skeleton className="mt-2 h-4 w-40" />
      <div className="mt-6 space-y-3">
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-5/6" />
        <Skeleton className="h-4 w-3/4" />
      </div>
    </div>
  );
}
