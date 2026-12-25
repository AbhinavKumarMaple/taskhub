/**
 * The share page is readable without JavaScript (docs/canvas/SPEC.md 8.11). Content behind a Suspense
 * boundary only appears once a script runs, so this segment may block, and nothing above the canvas
 * suspends: no `<Suspense>` here and no `loading.tsx` beside this file.
 */
export const instant = false;

export default function ShareLayout({ children }: { children: React.ReactNode }) {
  return children;
}
