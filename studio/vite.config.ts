import { UI_TAB_TITLE } from "./ui.config";
import { handleApiRequest, installCrashGuard } from "./server/api";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

/** The local endpoints are available through both `npm run dev` and `npm run preview`. */
function localApiPlugin(): Plugin {
  return {
    name: "local-ui-api",
    transformIndexHtml(html) {
      const title = UI_TAB_TITLE.replace(/[&<>"']/g, (character) => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
      })[character]!);
      return html.replace("<!-- app-title -->", title);
    },
    configureServer(server) {
      installCrashGuard();
      server.middlewares.use(handleApiRequest);
    },
    configurePreviewServer(server) {
      installCrashGuard();
      server.middlewares.use(handleApiRequest);
    },
  };
}

export default defineConfig({
  plugins: [react(), localApiPlugin()],
  server: {
    port: 8100,
    strictPort: false,
  },
});
