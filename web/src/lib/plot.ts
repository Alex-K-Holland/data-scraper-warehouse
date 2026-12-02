/**
 * CSP: Plot appends a <style> element to every SVG it creates, which `style-src 'self'` blocks
 * (a console violation per chart). Remove it before the SVG is attached to the document: a
 * detached <style> never creates a style sheet, so nothing is evaluated or reported. The same
 * rules ship in styles.css (.plot-chart svg). Plot's own inline styles are set through CSSOM
 * (element.style), which CSP does not restrict.
 */
export function stripPlotStyles(el: Element): void {
  el.querySelectorAll("style").forEach((s) => s.remove());
}

/**
 * Accessibility: Plot puts aria-label on each mark's <g> (e.g. "dot", "rule"), which axe flags
 * as a prohibited attribute on an element without a role. The chart is one image with an
 * accessible name (the svg's aria-label) and a data table next to it, so the inner labels are
 * removed and the svg gets role="img".
 */
export function tidyPlotAria(svg: Element): void {
  svg.setAttribute("role", "img");
  svg.querySelectorAll("g[aria-label], g[aria-description]").forEach((g) => {
    g.removeAttribute("aria-label");
    g.removeAttribute("aria-description");
  });
}
