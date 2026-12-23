import { resolve } from "node:path";
import { build as _build } from "esbuild";
import { test } from "uvu";
import * as assert from "uvu/assert";
import sveltePlugin from "../dist/index.mjs";
import commonOptions from "./utils/commonOptions.js";
import { sass } from "./utils/scss-preprocess.mjs";

test("Fake CSS returns correct resolve directory", async () => {
    //more advanced
    const results = await _build({
        ...commonOptions,
        entryPoints: ["./test/fixtures/resolveDirectory/entry.js"],
        outdir: "../example/dist",
        sourcemap: "inline",
        loader: {
            ".png": "file",
        },
        plugins: [
            sveltePlugin({
                preprocess: {
                    style: sass(),
                },
            }),
        ],
    });

    assert.ok(results.errors.length === 0, "Non-zero number of errors");
    assert.ok(results.warnings.length === 0, "Non-zero number of warnings");
    assert.ok(results.outputFiles.length === 3, "Non-expected number of output files");
});

test("Fake CSS uses relative path", async () => {
    const results = await _build({
        ...commonOptions,
        minify: false,
        absWorkingDir: resolve("test/fixtures"),
        entryPoints: ["./resolveDirectory/entry.js"],
        outdir: "../example/dist",
        loader: {
            ".png": "file",
        },
        plugins: [
            sveltePlugin({
                preprocess: {
                    style: sass(),
                },
            }),
        ],
    });

    assert.equal(results.errors.length, 0, "Non-zero number of errors");
    assert.equal(results.warnings.length, 0, "Non-zero number of warnings");
    assert.equal(results.outputFiles.length, 3, "Non-expected number of output files");
    const css = results.outputFiles.find((file) => file.path.endsWith(".css"));
    assert.ok(css, "Missing CSS output file");
    assert.match(css.text, "/* fakecss:resolveDirectory/resDir.esbuild-svelte-fake-css */");
});

test.run();
