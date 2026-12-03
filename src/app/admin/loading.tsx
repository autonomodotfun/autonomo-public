import { Bone, Loading, RowBones } from "@/components/skeleton";

// Any section of /admin while its data loads: the header and the sections stay where they are.
export default function AdminLoading() {
  return (
    <Loading className="mt-8">
      <Bone className="h-5 w-40" />
      <Bone className="mt-3 h-4 w-full max-w-xl" />
      <div className="mt-6">
        <RowBones rows={5} />
      </div>
    </Loading>
  );
}
