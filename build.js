#!/usr/bin/env node
const { readFile, writeFile } = require("node:fs");
const { promisify } = require("node:util");
const esbuild = require("esbuild");
const ts = require("typescript");
const { rewrite } = require("rewrite-imports");

const read = promisify(readFile);
const write = promisify(writeFile);

const esbuildCommon = {
    entryPoints: ["./index.ts"],
    platform: "node",
    target: ["node18.12.0"],
};

(async () => {
    //start esbuild process
    const result = esbuild.build({
        format: "esm",
        outfile: "./dist/index.mjs",
        ...esbuildCommon,
    });

    // run .d.ts generation now since it takes a while
    const program = ts.createProgram(["index.ts"], {
        declaration: true,
        emitDeclarationOnly: true,
        outDir: "./dist",
    });
    program.emit();

    // the cjs version uses `module.exports =`, so the types need `export =` to match
    const dts = await read("./dist/index.d.ts", "utf8");
    await write(
        "./dist/index.d.ts",
        dts
            .replace("export default function sveltePlugin(", "declare function sveltePlugin(")
            .replace(/^export {};$/m, "export = sveltePlugin;"),
    );

    //wait for esbuild to finish then rewrite imports for cjs version
    await result;
    const output = await read("./dist/index.mjs", "utf8");
    await write(
        "./dist/index.js",
        rewrite(output).replace(
            /export {.*sveltePlugin as default.*};/s,
            "module.exports = sveltePlugin;",
        ),
    );
})().catch((err) => {
    console.error("ERROR", err.stack || err);
    process.exit(1);
});
