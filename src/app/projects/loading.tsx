import { Bone, Loading } from "@/components/skeleton";

// Explore APIs while the directory loads, in the shape of its first page: the heading, the search, the tabs, the topic
// tiles, the menus and the cards. The same heights, so a filter picked halfway down the page doesn't move it.
export default function ProjectsLoading() {
  return (
    <Loading className="mx-auto max-w-6xl px-4 pt-8 sm:px-6 sm:pt-12">
      <Bone className="h-4 w-28" />
      <Bone className="mt-3 h-[34px] w-80 max-w-full max-sm:h-[67px] sm:h-[44px] sm:w-[32rem]" />
      <Bone className="mt-3 h-5 w-full max-w-lg" />
      <Bone className="mt-6 h-[50px] w-full rounded-[6px] sm:h-[54px]" />
      <div className="mt-6 flex gap-7 border-b border-line py-3">
        {Array.from({ length: 3 }, (_, i) => (
          <Bone key={i} className="h-5 w-24" />
        ))}
      </div>
      <div className="mt-[18px] grid grid-cols-2 gap-2.5 sm:mt-6 sm:gap-3.5 lg:grid-cols-4">
        {Array.from({ length: 8 }, (_, i) => (
          <Bone key={i} className="h-[140px] rounded-[12px] sm:h-[159px]" />
        ))}
      </div>
      <Bone className="mt-[34px] ml-auto h-11 w-full rounded-[6px] sm:w-[28rem]" />
      <div className="mt-4 grid gap-2.5 sm:grid-cols-2 sm:gap-3.5 lg:grid-cols-3">
        {Array.from({ length: 30 }, (_, i) => (
          <Bone key={i} className="h-[184px] rounded-[10px]" />
        ))}
      </div>
    </Loading>
  );
}
