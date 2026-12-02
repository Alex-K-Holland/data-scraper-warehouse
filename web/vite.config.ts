import { createReadStream, existsSync, statSync } from "node:fs";
import { resolve, sep } from "node:path";
import react from "@vitejs/plugin-react";
import type { Connect, Plugin } from "vite";
import { defineConfig } from "vitest/config";

// The production CSP (infra/aws/main/cloudfront.tf, floods-security-headers). `npm run preview`
// sends it so CSP problems show up locally; keep the two in sync.
export const PROD_CSP =
  "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; " +
  "connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'none'";

// Local export served at /data in dev and preview:
//   dw-etl export --dest file://$PWD/../.data-export   (or set DATA_DIR)
const DATA_DIR = resolve(process.env.DATA_DIR ?? resolve(import.meta.dirname, "../.data-export"));

function serveData(): Connect.NextHandleFunction {
  return (req, res, next) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (!url.pathname.startsWith("/data/")) return next();
    const file = resolve(DATA_DIR, "." + decodeURIComponent(url.pathname.slice("/data".length)));
    if (!file.startsWith(DATA_DIR + sep) || !existsSync(file) || !statSync(file).isFile()) {
      res.statusCode = 404; // like CloudFront: missing data files are real 404s
      res.end("not found");
      return;
    }
    res.setHeader("Content-Type", "application/json");
    res.setHeader(
      "Cache-Control",
      file === resolve(DATA_DIR, "manifest.json")
        ? "public, max-age=60"
        : "public, max-age=31536000, immutable",
    );
    createReadStream(file).pipe(res);
  };
}

function localData(): Plugin {
  return {
    name: "floods-local-data",
    configureServer(server) {
      server.middlewares.use(serveData());
    },
    configurePreviewServer(server) {
      server.middlewares.use(serveData());
    },
  };
}

export default defineConfig({
  plugins: [react(), localData()],
  build: { sourcemap: false, assetsInlineLimit: 0 },
  preview: {
    headers: {
      "Content-Security-Policy": PROD_CSP,
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "strict-origin-when-cross-origin",
    },
  },
  test: { environment: "node", include: ["src/**/*.test.{ts,tsx}"] },
});
