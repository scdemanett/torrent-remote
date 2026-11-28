import { readdirSync } from "fs";
import path from "path";
import * as url from "url";
import { defineConfig } from "vitest/config";

const src = path.join(url.fileURLToPath(new URL(".", import.meta.url)), "src");

// tsconfig maps every bare import to src/ ("trutil", "rpc/torrent", ...),
// the same way webpack's resolve.modules does.
const alias = readdirSync(src, { withFileTypes: true }).map((entry) => {
    const name = entry.isDirectory() ? entry.name : entry.name.replace(/\.(tsx?|d\.ts)$/, "");
    return entry.isDirectory()
        ? { find: new RegExp(`^${name}/`), replacement: path.join(src, name) + "/" }
        : { find: new RegExp(`^${name}$`), replacement: path.join(src, name) };
});

export default defineConfig({
    resolve: { alias },
    test: {
        environment: "jsdom",
        include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
    },
});
