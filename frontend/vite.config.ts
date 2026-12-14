import { defineConfig } from "vite";
import { resolve } from "path";

export default defineConfig({
    root: ".", // the current folder (default)
    build: {
        outDir: "dist", // output folder for vite build
        emptyOutDir: true, // clear old files before building
        rollupOptions: {
            // Vite will automatically detect multiple HTML entries,
            // but this makes it explicit and avoids edge cases.
            input: {
                main: resolve(__dirname, "index.html"),
                // mobile: resolve(__dirname, "mobile/index.html"),
            },
        },
    },
    server: {
        host: true, // allows access from network devices
        port: 5173, // default dev port
        // the page connects to its own origin - forward signaling to the local server
        proxy: {
            "/socket.io": {target: `http://localhost:${process.env.PORT || 3001}`, ws: true},
        },
    },
});
