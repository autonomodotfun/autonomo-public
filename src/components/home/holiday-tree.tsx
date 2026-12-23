// The holiday scene at the top of the homepage: a pixel-art tree, and Autonomo's agent walking around it. The file is the
// drawing at its own size, 100 x 76 pixels, with a see-through background. Shown at a whole multiple of that (200 or 300
// pixels wide), every pixel stays a sharp square. With motion turned off, the first frame is shown instead.
export function HolidayTree({ className = "" }: { className?: string }) {
  return (
    <picture>
      <source srcSet="/holiday-tree-still.webp" media="(prefers-reduced-motion: reduce)" />
      <img src="/holiday-tree.webp" alt="" width={100} height={76} className={`pointer-events-none block h-auto [image-rendering:pixelated] ${className}`} />
    </picture>
  );
}
