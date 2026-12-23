import { PluginPageView } from "@infinite-canvas/workbench/components/plugins/plugin-contributions";
import type { RouteObject } from "react-router-dom";

import AssetsPage from "@infinite-canvas/workbench/pages/assets";
import CanvasPage from "@infinite-canvas/workbench/pages/canvas";
import CanvasProjectPage from "@infinite-canvas/workbench/pages/canvas/project";
import CreatePage from "@infinite-canvas/workbench/pages/create";
import CreateHistoryPage from "@infinite-canvas/workbench/pages/create/history";
import HomePage from "@infinite-canvas/workbench/pages/home";
import NotFound from "@infinite-canvas/workbench/pages/not-found";
import PromptsPage from "@infinite-canvas/workbench/pages/prompts";

export const workbenchRoutes: RouteObject[] = [
    { path: "/extensions/:pageId", element: <PluginPageView /> },
    { path: "/", element: <HomePage /> },
    { path: "/create/history", element: <CreateHistoryPage /> },
    { path: "/create", element: <CreatePage /> },
    { path: "/assets", element: <AssetsPage /> },
    { path: "/prompts", element: <PromptsPage /> },
    { path: "/canvas", element: <CanvasPage /> },
    { path: "/canvas/:id", element: <CanvasProjectPage /> },
    { path: "*", element: <NotFound /> },
];
