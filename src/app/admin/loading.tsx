import { Bone, Loading } from "@/components/skeleton";

// Any section of /admin while its data loads: the bar of sections stays, and the three panels fill in.
export default function AdminLoading() {
  return (
    <Loading className="mx-auto max-w-6xl px-4 py-6 sm:px-6 xl:grid xl:min-h-[60dvh] xl:grid-cols-[20rem_28rem_minmax(0,1fr)] xl:py-9">
      {[1, 2, 3].map((n) => (
        <div key={n} className={n === 1 ? "xl:pr-7" : n === 2 ? "max-xl:hidden xl:px-7" : "max-xl:hidden xl:pl-7"}>
          <Bone className="h-6 w-32" />
          {[0, 1, 2, 3].map((i) => (
            <Bone key={i} className="mt-5 h-12 w-full" />
          ))}
        </div>
      ))}
    </Loading>
  );
}
