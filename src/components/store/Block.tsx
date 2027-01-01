import type { ReactNode } from "react";

export function Block({ title, icon, children }: { title: string; icon: ReactNode; children: ReactNode }) {
  return (
    <section className="border border-line rounded-[6px] bg-pane">
      <header className="px-3 py-2 border-b border-line flex items-center gap-2 text-[12px] font-semibold">
        {icon}
        {title}
      </header>
      <div className="p-3 space-y-2.5 text-[12px]">{children}</div>
    </section>
  );
}
