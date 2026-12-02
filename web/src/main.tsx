import { StrictMode, Suspense, lazy, type ComponentType } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter } from "react-router";
import { RouterProvider } from "react-router/dom";
import { Layout } from "./components/Layout";
import { Home } from "./pages/Home";
import { Methodology } from "./pages/Methodology";
import { NotFound, RouteError } from "./pages/Placeholder";
import "./styles.css";

// Home and Methodology are in the main bundle; the M4 pages (map geometry, d3-geo, the larger
// data files) load per route. React.lazy + Suspense (not the router's `lazy`) keeps the header
// and footer on screen while a page's code loads, also on a direct visit.
function page(load: () => Promise<ComponentType>) {
  const C = lazy(() => load().then((c) => ({ default: c })));
  return (
    <Suspense fallback={<p className="note">Loading…</p>}>
      <C />
    </Suspense>
  );
}
const router = createBrowserRouter([
  {
    element: <Layout />,
    errorElement: <RouteError />,
    children: [
      { index: true, element: <Home /> },
      { path: "map", element: page(() => import("./pages/MapPage").then((m) => m.MapPage)) },
      { path: "disasters", element: page(() => import("./pages/DisastersPage").then((m) => m.DisastersPage)) },
      {
        path: "disasters/:number",
        element: page(() => import("./pages/DisasterDetail").then((m) => m.DisasterDetail)),
      },
      {
        path: "undeclared-floods",
        element: page(() => import("./pages/UndeclaredPage").then((m) => m.UndeclaredPage)),
      },
      { path: "methodology", element: <Methodology /> },
      { path: "*", element: <NotFound /> },
    ],
  },
]);

const root = document.getElementById("root");
if (!root) throw new Error("#root missing");
createRoot(root).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);
