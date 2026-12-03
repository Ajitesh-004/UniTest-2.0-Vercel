import React from "react";
import { UniTestLogo } from "@/components/brand/UniTestLogo";
import { Skeleton } from "@/components/ui/Primitives";

export default function GlobalRouteLoading() {
  return (
    <div
      className="mx-auto w-full max-w-7xl space-y-6 px-4 py-8 sm:px-6 lg:px-8"
      aria-busy="true"
      aria-label="Loading workspace content"
    >
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <UniTestLogo showWordmark={false} size="sm" className="opacity-85" />
          <Skeleton className="h-7 w-56" />
        </div>
        <Skeleton className="h-9 w-32" />
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-24 w-full" />
      </div>
      <Skeleton className="h-72 w-full" />
    </div>
  );
}
