import { Link, isRouteErrorResponse, useLocation, useRouteError } from "react-router";
import { SHOW_M4_PAGES, usePageMeta } from "../lib/site";

/** Unknown routes. CloudFront serves index.html (200) for every extension-less path, so the app
 * draws this page and marks it noindex; links to data files (/data/…) are real 404s. */
export function NotFound() {
  const { pathname } = useLocation();
  usePageMeta({ title: "Page not found", noindex: true });
  return (
    <>
      <h1>Page not found</h1>
      <p>
        There is no page at <code className="break">{pathname}</code>. The address may be mistyped,
        or the page may have moved.
      </p>
      <p>Try one of these:</p>
      <ul>
        <li>
          <Link to="/">Home</Link>: the headline, by period and state
        </li>
        {SHOW_M4_PAGES && (
          <>
            <li>
              <Link to="/map">Map</Link>: claims outside declared disasters, county by county
            </li>
            <li>
              <Link to="/disasters">Disasters</Link>: flood declarations and their matched claims
            </li>
            <li>
              <Link to="/undeclared-floods">Undeclared floods</Link>: local floods FEMA never declared
            </li>
          </>
        )}
        <li>
          <Link to="/methodology">Methodology</Link>: the rules and their limitations
        </li>
      </ul>
    </>
  );
}

export function RouteError() {
  const err = useRouteError();
  const msg = isRouteErrorResponse(err)
    ? `${err.status} ${err.statusText}`
    : err instanceof Error
      ? err.message
      : "Unknown error";
  return (
    <main className="wrap" id="main">
      <h1>Something went wrong</h1>
      <p role="alert">{msg}</p>
      <p>
        <a href="/">Reload the home page</a>
      </p>
    </main>
  );
}
