import type { Plugin } from "esbuild";

import sveltePlugin = require("../../../dist/index.js");

export const plugin: Plugin = sveltePlugin({ compilerOptions: { css: "injected" } });

// @ts-expect-error `include` must be a RegExp
sveltePlugin({ include: "*.svelte" });
