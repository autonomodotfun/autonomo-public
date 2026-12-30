import { Bone, Loading } from "@/components/skeleton";

// Explore APIs while the directory loads, in the shape of its first page: the heading, the search, the tabs, the topic
// tiles, the menus and the cards. The same heights, so a filter picked halfway down the page doesn't move it.
export default function ProjectsLoading() {
  return (
    <Loading className="mx-auto max-w-6xl px-4 pt-7 sm:px-6 sm:pt-9">
      <Bone className="h-4 w-28" />
      <Bone className="mt-2 h-[31px] w-80 max-w-full max-sm:h-[62px] sm:h-[37px] sm:w-[27rem]" />
      <Bone className="mt-2 h-5 w-full max-w-lg" />
      <Bone className="mt-5 h-[46px] w-full rounded-[6px] sm:h-11" />
      <div className="mt-4 flex gap-6 border-b border-line py-2.5">
        {Array.from({ length: 3 }, (_, i) => (
          <Bone key={i} className="h-5 w-24" />
        ))}
      </div>
      <div className="mt-4 grid grid-cols-2 gap-2.5 sm:mt-5 sm:gap-3 lg:grid-cols-4">
        {Array.from({ length: 8 }, (_, i) => (
          <Bone key={i} className="h-[129px] rounded-[10px] sm:h-[123px] lg:max-xl:h-[115px]" />
        ))}
      </div>
      <Bone className="mt-6 ml-auto h-11 w-full rounded-[6px] sm:h-[38px] sm:w-[25rem]" />
      <div className="mt-3 grid gap-2.5 sm:grid-cols-2 sm:gap-3 lg:grid-cols-3 xl:grid-cols-4">
        {Array.from({ length: 36 }, (_, i) => (
          <Bone key={i} className="h-[151px] rounded-[10px]" />
        ))}
      </div>
    </Loading>
  );
}
