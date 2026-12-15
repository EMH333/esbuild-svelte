import { mkdirSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build, context } from "esbuild";
import { test } from "uvu";
import * as assert from "uvu/assert";
import sveltePlugin from "../dist/index.mjs";
import commonOptions from "./utils/commonOptions.js";
import { sass } from "./utils/scss-preprocess.mjs";

//with cache enabled
test("Basic cache", async () => {
    await build({
        ...commonOptions,
        entryPoints: ["./example-js/entry.js"],
        outdir: "../example-js/dist",
        plugins: [sveltePlugin({ cache: true })],
    });
});

async function incrementalTest() {
    const result = await context({
        ...commonOptions,
        entryPoints: ["./example-js/entry.js"],
        outdir: "../example-js/dist",
        plugins: [sveltePlugin({ cache: true })],
    });

    // Call "rebuild" as many times as you want
    for (let i = 0; i < 5; i++) {
        await result.rebuild();
    }

    // Call "dispose" when you're done to free up resources.
    result.dispose();
}

test("Cache w/ rebuild", async () => {
    await incrementalTest();
});

//set up a basic incremental build for use in other tests
async function depsSetup(cacheType) {
    const dirname = join(tmpdir(), "esbuild-svelte");
    mkdirSync(dirname, { recursive: true });
    writeFileSync(join(dirname, "/app.js"), 'import x from "./foo.svelte"\nconsole.log(x)');
    writeFileSync(
        join(dirname, "/foo.svelte"),
        '<style lang="sass">@use "./xyz.sass"</style><div class="xyz">foo</div>',
    );

    // Set color to red
    writeFileSync(join(dirname, "/xyz.sass"), ".xyz\n  color: red");
    const result = await context({
        ...commonOptions,
        entryPoints: [join(dirname, "/app.js")],
        outdir: "./dist",
        external: ["svelte/internal"],
        plugins: [
            sveltePlugin({
                preprocess: {
                    style: sass(),
                },
                cache: cacheType,
            }),
        ],
        logLevel: "silent",
    });
    //make sure and build at least once
    const firstOut = await result.rebuild();
    return { result, firstOut, dirname };
}

test("Preprocess w/ deps basic", async () => {
    const { result, firstOut, dirname } = await depsSetup(true);

    // Set color to green
    writeFileSync(join(dirname, "/xyz.sass"), ".xyz\n  color: green");
    const secondOut = await result.rebuild();

    assert.match(firstOut.outputFiles[1].text, "red");
    assert.match(secondOut.outputFiles[1].text, "green");

    result.dispose();
});

test("Preprocess w/ undefined cache", async () => {
    const now = new Date();
    const lastYear = new Date(now.getFullYear() - 1, 11, 30);

    const { result, firstOut, dirname } = await depsSetup(undefined);

    // Set color to green
    writeFileSync(join(dirname, "/xyz.sass"), ".xyz\n  color: green");
    const secondOut = await result.rebuild();

    // Set color to red
    // then adjust mtime, so output should still be green if caching is active
    writeFileSync(join(dirname, "/xyz.sass"), ".xyz\n  color: red");
    utimesSync(join(dirname, "/xyz.sass"), lastYear, lastYear);

    const thirdOut = await result.rebuild();

    assert.match(firstOut.outputFiles[1].text, "red");
    assert.match(secondOut.outputFiles[1].text, "green");
    assert.match(thirdOut.outputFiles[1].text, "green");

    result.dispose();
});

test("Preprocess w/ deps delete", async () => {
    const { result, dirname } = await depsSetup(true);

    // remove file
    unlinkSync(join(dirname, "/xyz.sass"));
    try {
        await result.rebuild();
        assert.not.ok(true);
    } catch (err) {
        assert.ok(err.errors, "Rebuild should generate an exception when file deleted");
        assert.not.match(
            err.errors[0].text,
            "stat",
            "`stat` shouldn't be generating the error message",
        );
        assert.ok(err.errors.length === 1, "There should be one error");
    } finally {
        result.dispose();
    }
});

test("Don't cache errors", async () => {
    const { result, dirname } = await depsSetup(true);

    // remove file
    unlinkSync(join(dirname, "/xyz.sass"));
    try {
        await result.rebuild();
        assert.not.ok(true);
    } catch (err) {
        assert.ok(err.errors); //expect to throw from rebuild
    }

    // bring it back
    // the previous error should go away
    writeFileSync(join(dirname, "/xyz.sass"), ".xyz\n  color: green");
    try {
        await result.rebuild();
        assert.ok(true);
    } catch (err) {
        assert.unreachable(err);
    } finally {
        result.dispose();
    }
});

test.run();
