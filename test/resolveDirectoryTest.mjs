import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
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

test("Fake CSS resolves symlinked absWorkingDir", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "esbuild-svelte-"));
    const linkDir = join(tempDir, "fixtures");
    symlinkSync(resolve("test/fixtures"), linkDir, "junction");

    try {
        const results = await _build({
            ...commonOptions,
            minify: false,
            absWorkingDir: linkDir,
            entryPoints: ["./resolveDirectory/entry.js"],
            outdir: "../example/dist",
            loader: { ".png": "file" },
            plugins: [sveltePlugin({ preprocess: { style: sass() } })],
        });

        assert.equal(results.errors.length, 0, "Non-zero number of errors");
        assert.equal(results.outputFiles.length, 3, "Non-expected number of output files");
        const css = results.outputFiles.find((file) => file.path.endsWith(".css"));
        assert.ok(css, "Missing CSS output file");
        assert.match(css.text, "/* fakecss:resolveDirectory/resDir.esbuild-svelte-fake-css */");
    } finally {
        rmSync(tempDir, { recursive: true, force: true });
    }
});

test("Fake CSS loads when a resolver omits pluginData", async () => {
    const results = await _build({
        ...commonOptions,
        entryPoints: ["./test/fixtures/resolveDirectory/entry.js"],
        outdir: "../example/dist",
        loader: { ".png": "file" },
        plugins: [
            {
                name: "drop-plugin-data",
                setup(build) {
                    build.onResolve({ filter: /\.esbuild-svelte-fake-css$/ }, async (args) => {
                        if (args.pluginData?.skip) {
                            return null;
                        }
                        const resolved = await build.resolve(args.path, {
                            resolveDir: args.resolveDir,
                            importer: args.importer,
                            kind: args.kind,
                            pluginData: { skip: true },
                        });
                        return { path: resolved.path, namespace: resolved.namespace };
                    });
                },
            },
            sveltePlugin({ preprocess: { style: sass() } }),
        ],
    });

    assert.equal(results.errors.length, 0, "Non-zero number of errors");
    assert.equal(results.outputFiles.length, 3, "Non-expected number of output files");
});

test("Fake CSS resolves from a custom namespace", async () => {
    const componentPath = resolve("test/fixtures/resolveDirectory/resDir.svelte");
    const results = await _build({
        ...commonOptions,
        minify: false,
        entryPoints: ["./test/fixtures/resolveDirectory/entry.js"],
        outdir: "../example/dist",
        external: ["svelte", "svelte/*"],
        loader: { ".png": "file" },
        plugins: [
            {
                name: "custom-ns",
                setup(build) {
                    build.onResolve({ filter: /resDir\.svelte$/ }, () => ({
                        path: componentPath,
                        namespace: "custom",
                    }));
                },
            },
            sveltePlugin({ preprocess: { style: sass() } }),
        ],
    });

    assert.equal(results.errors.length, 0, "Non-zero number of errors");
    assert.equal(results.outputFiles.length, 3, "Non-expected number of output files");
    const css = results.outputFiles.find((file) => file.path.endsWith(".css"));
    assert.ok(css, "Missing CSS output file");
    assert.match(
        css.text,
        "/* fakecss:test/fixtures/resolveDirectory/resDir.esbuild-svelte-fake-css */",
    );
});

test.run();
