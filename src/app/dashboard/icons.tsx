// The dashboard's few small icons, drawn in the text's own colour.

const line = { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true } as const;

export const Plus = () => (
  <svg {...line} strokeWidth="2.6" className="size-3.5 shrink-0">
    <path d="M12 5v14M5 12h14" />
  </svg>
);

/** Something opens from here. It brightens with the row or button marked `group`. */
export const Chevron = () => (
  <svg {...line} strokeWidth="2" className="size-4 shrink-0 text-faint group-hover:text-ink">
    <path d="M9 5l7 7-7 7" />
  </svg>
);

export const Cross = () => (
  <svg {...line} strokeWidth="2" className="size-5">
    <path d="M6 6l12 12M18 6L6 18" />
  </svg>
);

export const CopyIcon = () => (
  <svg {...line} strokeWidth="1.9" className="size-[18px]">
    <rect x="9" y="9" width="11" height="11" rx="2" />
    <path d="M5 15V6a2 2 0 0 1 2-2h9" />
  </svg>
);

export const Tick = () => (
  <svg {...line} strokeWidth="2.4" className="size-[18px] text-accent">
    <path d="M5 12.5l4.5 4.5L19 7.5" />
  </svg>
);

export const Exit = () => (
  <svg {...line} strokeWidth="1.8" className="size-[17px] shrink-0">
    <path d="M9 20H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h3M15.5 16.5L20 12l-4.5-4.5M20 12H9" />
  </svg>
);

export const Wallet = () => (
  <svg {...line} strokeWidth="1.8" className="size-5">
    <path d="M17 8V5H6.2A2.2 2.2 0 0 0 4 7.2V17a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7a2 2 0 0 0-2-2H5M16 13.5h.01" />
  </svg>
);
