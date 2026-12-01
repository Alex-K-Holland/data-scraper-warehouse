import { Link, isRouteErrorResponse, useRouteError } from "react-router";
import { useTitle } from "../lib/site";

export function Placeholder({ title, summary }: { title: string; summary: string }) {
  useTitle(title);
  return (
    <>
      <h1>{title}</h1>
      <p>{summary}</p>
      <p>This page is not available yet.</p>
      <p>
        <Link to="/">Back to the headline</Link>
      </p>
    </>
  );
}

export function NotFound() {
  useTitle("Page not found");
  return (
    <>
      <h1>Page not found</h1>
      <p>
        There is no page at this address. <Link to="/">Go to the home page</Link>.
      </p>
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
