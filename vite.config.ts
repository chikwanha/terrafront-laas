import { defineConfig } from "vite";

export default defineConfig({
  build: {
    target: "esnext",
    chunkSizeWarningLimit: 4096,
  },
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    watch: { usePolling: true, interval: 200 },
    proxy: {
      "/ws": { target: "ws://127.0.0.1:8791", ws: true },
      "/api": { target: "http://127.0.0.1:8791" },
      "/health": { target: "http://127.0.0.1:8791" },
    },
  },
  esbuild: { target: "esnext" },
  base: "/",
});
