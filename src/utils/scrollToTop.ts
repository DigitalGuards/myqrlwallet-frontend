/**
 * Shows the top of the page. `#root` is the scroll container (src/index.css),
 * so the window alone never moves; it is scrolled too in case that layout is
 * missing.
 */
export function scrollToTop(): void {
  const root = document.getElementById("root");
  if (root) root.scrollTop = 0;
  window.scrollTo(0, 0);
}
