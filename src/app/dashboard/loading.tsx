import { Bone, Loading } from "@/components/skeleton";

// The dashboard's list, or a page behind it, while the owner's data loads: who is signed in, a title with two buttons
// beside it and a few rows.
export default function DashboardLoading() {
  return (
    <Loading className="mx-auto max-w-6xl px-4 sm:px-6">
      <div className="pt-7 sm:pt-11">
        <div className="flex items-center gap-3.5 sm:gap-4">
          <Bone className="size-11 rounded-full sm:size-[52px]" />
          <Bone className="h-5 w-48" />
        </div>
        <div className="mt-9 flex flex-wrap items-center justify-between gap-x-6 gap-y-5 sm:mt-13">
          <Bone className="h-10 w-52 sm:h-14 sm:w-60" />
          <Bone className="h-11 w-full sm:h-10 sm:w-80" />
        </div>
        <div className="mt-7 divide-y divide-line border-y border-line sm:mt-9">
          {Array.from({ length: 4 }, (_, i) => (
            <div key={i} className="flex items-center justify-between gap-4 py-[18px]">
              <div className="min-w-0 flex-1">
                <Bone className="h-4 w-36 max-w-full" />
                <Bone className="mt-2.5 h-3 w-52 max-w-full" />
              </div>
              <Bone className="h-4 w-14" />
            </div>
          ))}
        </div>
      </div>
    </Loading>
  );
}
