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
