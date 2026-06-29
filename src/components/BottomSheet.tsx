"use client";

import { useEffect, useState } from "react";

/**
 * Open/close state machine for a bottom sheet, shared by every sheet in the app.
 * `openSheet()` mounts it; `closeSheet()` slides it out and unmounts after the
 * transition. Render `<BottomSheet>` only while `open` and pass it `show`.
 */
export function useSheet() {
  const [open, setOpen] = useState(false);
  const [show, setShow] = useState(false);

  function openSheet() {
    setOpen(true);
  }
  function closeSheet() {
    setShow(false);
    setTimeout(() => setOpen(false), 220);
  }

  useEffect(() => {
    if (!open) return;
    const raf = requestAnimationFrame(() => setShow(true));
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && closeSheet();
    window.addEventListener("keydown", onKey);
    return () => {
      cancelAnimationFrame(raf);
      document.body.style.overflow = "";
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return { open, show, openSheet, closeSheet };
}

/**
 * The app's one bottom-sheet shell: a dimmed, blurred backdrop and a panel that
 * slides up from the bottom. Presentational — drive it with `useSheet` and only
 * render it while `open` so its content (usually a <form>) mounts fresh per open
 * and any inner field state resets.
 */
export function BottomSheet({
  show,
  onClose,
  label,
  children,
}: {
  show: boolean;
  onClose: () => void;
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div
      className="fixed inset-0 z-50 flex flex-col justify-end"
      role="dialog"
      aria-modal="true"
      aria-label={label}
    >
      <button
        aria-label="Close"
        onClick={onClose}
        className={`absolute inset-0 bg-ink/40 backdrop-blur-[2px] transition-opacity duration-200 ${show ? "opacity-100" : "opacity-0"}`}
      />
      <div
        className="glass relative mx-auto w-full max-w-md rounded-t-sheet border-t border-glass-border px-5 pb-[calc(env(safe-area-inset-bottom)+1.25rem)] pt-3"
        style={{
          boxShadow: "var(--shadow-lg)",
          transform: show ? "translateY(0)" : "translateY(100%)",
          transition: "transform 0.28s var(--ease-out-quint)",
        }}
      >
        <div aria-hidden className="mx-auto mb-4 h-1 w-9 rounded-full bg-border-strong" />
        {children}
      </div>
    </div>
  );
}
