import { Bone, Loading } from "@/components/skeleton";

// The dashboard's list, or a page behind it, while the owner's data loads: a title, a box with two buttons beside it
// and a few rows.
export default function DashboardLoading() {
  return (
    <Loading className="mx-auto max-w-6xl px-4 sm:px-6">
      <div className="max-w-4xl pt-14 sm:pt-20">
        <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-5">
          <div>
            <Bone className="h-3 w-32" />
            <Bone className="mt-4 h-10 w-52 sm:h-12 sm:w-60" />
          </div>
          <div className="w-full sm:w-[23rem] md:w-[26rem]">
            <Bone className="h-[66px] rounded-xl" />
            <Bone className="mt-3 h-11 sm:h-10" />
          </div>
        </div>
        <div className="mt-8 divide-y divide-line rounded-xl border border-line">
          {Array.from({ length: 4 }, (_, i) => (
            <div key={i} className="flex items-center justify-between gap-4 px-4 py-4 md:px-5">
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
