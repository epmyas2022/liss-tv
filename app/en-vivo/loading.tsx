export default function LiveTvLoading() {
  return (
    <div className="fixed inset-0 bg-[#090a0c] text-white flex flex-col justify-between p-4 sm:p-8 lg:px-12">
      <div className="max-w-[1800px] w-full mx-auto flex items-center justify-between gap-4">
        <div className="flex items-center gap-8">
          <div className="h-8 w-28 rounded-md bg-white/10 animate-pulse" />
          <div className="hidden md:flex items-center gap-4">
            <div className="h-5 w-14 rounded bg-white/[0.08] animate-pulse" />
            <div className="h-5 w-20 rounded bg-white/[0.08] animate-pulse" />
            <div className="h-5 w-14 rounded bg-white/[0.08] animate-pulse" />
            <div className="h-5 w-16 rounded bg-white/15 animate-pulse" />
          </div>
        </div>
        <div className="flex items-center gap-3">
          <div className="h-9 w-24 rounded-lg bg-white/[0.08] animate-pulse" />
          <div className="h-9 w-9 rounded-full bg-white/10 animate-pulse" />
        </div>
      </div>

      <div className="max-w-[1800px] w-full mx-auto flex flex-col gap-5 pb-20 md:pb-2">
        <div className="flex flex-col gap-2">
          <div className="h-3.5 w-36 rounded-full bg-white/10 animate-pulse" />
          <div className="h-9 w-72 rounded-lg bg-white/12 animate-pulse" />
        </div>
        <div className="h-9 w-80 rounded-full bg-white/10 animate-pulse" />
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-4">
          {Array.from({ length: 5 }).map((_, idx) => (
            <div key={idx} className="flex flex-col gap-2">
              <div className="aspect-video rounded-[14px] bg-white/[0.08] animate-pulse" />
              <div className="h-3.5 w-2/3 rounded bg-white/10 animate-pulse" />
              <div className="h-2.5 w-1/2 rounded bg-white/[0.06] animate-pulse" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
