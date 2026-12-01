import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter } from "react-router";
import { RouterProvider } from "react-router/dom";
import { Layout } from "./components/Layout";
import { Home } from "./pages/Home";
import { Methodology } from "./pages/Methodology";
import { NotFound, Placeholder, RouteError } from "./pages/Placeholder";
import "./styles.css";

const router = createBrowserRouter([
  {
    element: <Layout />,
    errorElement: <RouteError />,
    children: [
      { index: true, element: <Home /> },
      {
        path: "map",
        element: (
          <Placeholder
            title="Map"
            summary="A county map of claims inside and outside declared flood disasters, by year."
          />
        ),
      },
      {
        path: "disasters",
        element: (
          <Placeholder
            title="Disasters"
            summary="Flood-related disaster declarations and the claims matched to each, by county."
          />
        ),
      },
      {
        path: "undeclared-floods",
        element: (
          <Placeholder
            title="Undeclared floods"
            summary="Days on which ten or more claims in one county fell outside any declared flood disaster."
          />
        ),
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
