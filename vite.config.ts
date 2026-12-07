import { fileURLToPath } from "node:url";

import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";
import vinext from "vinext";

export default defineConfig({
  envDir: false,
  resolve: {
    alias: {
      "@/db/generated": fileURLToPath(new URL("./build/prisma/cloudflare", import.meta.url)),
    },
  },
  plugins: [
    vinext(),
    cloudflare({
      inspectorPort: false,
      viteEnvironment: {
        name: "rsc",
        childEnvironments: ["ssr"],
      },
    }),
  ],
});
