//original version from https://github.com/evanw/esbuild/blob/plugins/docs/plugin-examples.md

import { readFile, realpathSync, statSync } from "node:fs";
import { basename, dirname, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { originalPositionFor, TraceMap } from "@jridgewell/trace-mapping";
import type { Location, OnLoadResult, PartialMessage, Plugin, TransformOptions } from "esbuild";
import type {
    CompileOptions,
    CompileResult,
    ModuleCompileOptions,
    PreprocessorGroup,
} from "svelte/compiler";
import { compile, preprocess, VERSION } from "svelte/compiler";

type Warning = CompileResult["warnings"][number];

interface esbuildSvelteOptions {
    /**
     * Svelte compiler options
     */
    compilerOptions?: CompileOptions;

    /**
     * Svelte compiler options for module files (*.svelte.js and *.svelte.ts)
     */
    moduleCompilerOptions?: ModuleCompileOptions;

    /**
     * esbuild transform options for ts module files (.svelte.ts)
     */
    esbuildTsTransformOptions?: TransformOptions;

    /**
     * The preprocessor(s) to run the Svelte code through before compiling
     */
    preprocess?: PreprocessorGroup | PreprocessorGroup[];

    /**
     * Attempts to cache compiled files if the mtime of the file hasn't changed since last run.
     *
     */
    cache?: boolean;

    /**
     * The regex filter to use when filtering files to compile.
     *
     * Defaults to `/\.svelte(\.ts|\.js)?$/`
     */
    include?: RegExp;

    /**
     * A function to filter out warnings
     * Defaults to a constant function that returns `true`
     */
    filterWarnings?: (warning: Warning) => boolean;
}

interface CacheData {
    data: OnLoadResult;
    // path, last modified time
    dependencies: Map<string, Date>;
}

function convertMessage(
    { message, start, end }: Warning,
    filename: string,
    source: string,
    // biome-ignore lint/suspicious/noExplicitAny: passed to TraceMap, it handles typing
    sourcemap: any,
): PartialMessage {
    let location: Partial<Location> = {};
    if (start && end) {
        const lineText = source.split(/\r\n|\r|\n/g)[start.line - 1];
        const lineEnd = start.line === end.line ? end.column : lineText.length;

        // Adjust the start and end positions based on what the preprocessors did so the positions are correct
        if (sourcemap) {
            sourcemap = new TraceMap(sourcemap);
            const pos = originalPositionFor(sourcemap, {
                line: start.line,
                column: start.column,
            });
            if (pos.source) {
                start.line = pos.line ?? start.line;
                start.column = pos.column ?? start.column;
            }
        }

        location = {
            file: filename,
            line: start.line,
            column: start.column,
            length: lineEnd - start.column,
            lineText,
        };
    }
    return { text: message, location };
}

const SVELTE_VERSION = VERSION.split(".").map((v) => parseInt(v, 10))[0];
const SVELTE_JAVASCRIPT_MODULE_FILTER = /\.svelte\.js$/;
const SVELTE_TYPESCRIPT_MODULE_FILTER = /\.svelte\.ts$/;
const SVELTE_MODULE_FILTER = new RegExp(
    `(${SVELTE_JAVASCRIPT_MODULE_FILTER.source})|(${SVELTE_TYPESCRIPT_MODULE_FILTER.source})`,
);
const SVELTE_FILE_FILTER = /\.svelte$/;
const SVELTE_FILTER =
    SVELTE_VERSION === 5
        ? new RegExp(`(${SVELTE_FILE_FILTER.source})|${SVELTE_MODULE_FILTER.source}`)
        : SVELTE_FILE_FILTER;
const FAKE_CSS_FILTER = /\.esbuild-svelte-fake-css$/;

// This is effectively: esbuild build options - valid transform options
// TODO: there are better ways to do this
const TS_MODULE_DISALLOWED_OPTIONS = [
    "absWorkingDir",
    "alias",
    "allowOverwrite",
    "analyze",
    "assetNames",
    "banner",
    "bundle",
    "chunkNames",
    "conditions",
    "entryNames",
    "entryPoints",
    "external",
    "footer",
    "inject",
    "mainFields",
    "mangeProps",
    "mangleQuoted",
    "metafile",
    "nodePaths",
    "outbase",
    "outdir",
    "outExtension",
    "outfile",
    "packages",
    "plugins",
    "preserveSymlinks",
    "publicPath",
    "resolveExtensions",
    "splitting",
    "stdin",
    "treeShaking",
    "tsconfig",
    "write",
    // minify breaks things
    "minify",
    // do not need to do any format conversion
    // output will go though esbuild again anyway
    "format",
    // loader has a different type in build vs transform
    "loader",
    // target causes unneeded managling
    "target",
];

export default function sveltePlugin(options?: esbuildSvelteOptions): Plugin {
    const opts = options ?? {};
    const svelteFilter = opts.include ?? SVELTE_FILTER;

    return {
        name: "esbuild-svelte",
        setup(build) {
            // determine valid options for svelte ts module transformation (*.svelte.ts files)
            const transformOptions =
                opts.esbuildTsTransformOptions ??
                Object.fromEntries(
                    Object.entries(build.initialOptions).filter(
                        ([key, _val]) => !TS_MODULE_DISALLOWED_OPTIONS.includes(key),
                    ),
                );

            const initialCwd = process.cwd();
            let workingDir: string | undefined;
            const toCssPath = (fullPath: string) => {
                // Resolve after setup to match esbuild's symlink handling for absWorkingDir.
                if (workingDir === undefined) {
                    const dir = build.initialOptions.absWorkingDir || initialCwd;
                    try {
                        workingDir = realpathSync(dir);
                    } catch {
                        workingDir = dir;
                    }
                }
                return relative(workingDir, fullPath).replace(/\\/g, "/");
            };

            //Store generated css code for use in fake import
            const cssCode = new Map<string, { contents: string; resolveDir: string }>();
            const fileCache = new Map<string, CacheData>();

            //main loader
            build.onLoad({ filter: svelteFilter }, async (args) => {
                let cachedFile = null;
                let previousWatchFiles: string[] = [];

                // if told to use the cache, check if it contains the file,
                // and if the modified time is not greater than the time when it was cached
                // if so, return the cached data
                if (opts.cache === true && fileCache.has(args.path)) {
                    cachedFile = fileCache.get(args.path) || {
                        dependencies: new Map(),
                        data: null,
                    }; // should never hit the null b/c of has check
                    let cacheValid = true;

                    //for each dependency check if the mtime is still valid
                    //if an exception is generated (file was deleted or something) then cache isn't valid
                    try {
                        cachedFile.dependencies.forEach((time, path) => {
                            if (statSync(path).mtime > time) {
                                cacheValid = false;
                            }
                        });
                    } catch {
                        cacheValid = false;
                    }

                    if (cacheValid) {
                        return cachedFile.data;
                    } else {
                        fileCache.delete(args.path); //can remove from cache if no longer valid
                    }
                }

                //reading files
                const originalSource = await promisify(readFile)(args.path, "utf8");
                const filename = relative(process.cwd(), args.path);
                let source = originalSource;

                if (SVELTE_TYPESCRIPT_MODULE_FILTER.test(filename)) {
                    try {
                        const result = await build.esbuild.transform(originalSource, {
                            loader: "ts", // first so it can be overrode by esbuildTsTransformOptions
                            ...transformOptions,
                        });

                        source = result.code;
                        // biome-ignore lint/suspicious/noExplicitAny: exception
                    } catch (e: any) {
                        const result: OnLoadResult = {};
                        result.errors = [
                            convertMessage(
                                e,
                                args.path,
                                originalSource,
                                opts.compilerOptions?.sourcemap,
                            ),
                        ];
                        result.watchFiles = previousWatchFiles;
                        return result;
                    }
                }

                //file modification time storage
                const dependencyModificationTimes = new Map<string, Date>();
                dependencyModificationTimes.set(args.path, statSync(args.path).mtime); // add the target file

                const compilerOptions = {
                    css: "external" as "external",
                    ...opts.compilerOptions,
                };

                const moduleCompilerOptions: ModuleCompileOptions = {
                    ...opts.moduleCompilerOptions,
                };

                //actually compile file
                try {
                    //do preprocessor stuff if it exists and the file is not a module.
                    // This can't test directly for `.svelte` because it is possible someone wants to process files
                    // via the `include` option but that don't match the normal `.svelte` regex.
                    if (opts.preprocess && !SVELTE_MODULE_FILTER.test(filename)) {
                        let preprocessResult = null;

                        try {
                            preprocessResult = await preprocess(source, opts.preprocess, {
                                filename,
                            });
                        } catch (e) {
                            // if preprocess failed there are chances that an external dependency caused exception
                            // to avoid stop watching those files, we keep the previous dependencies if available
                            if (cachedFile) {
                                previousWatchFiles = Array.from(cachedFile.dependencies.keys());
                            }
                            throw e;
                        }

                        if (preprocessResult.map) {
                            // normalize the sourcemap 'source' entrys to all match if they are the same file
                            // needed because of differing handling of file names in preprocessors
                            const fixedMap = preprocessResult.map as { sources: Array<string> };
                            const idx = fixedMap.sources.indexOf(filename);
                            if (idx !== -1) {
                                fixedMap.sources[idx] = basename(filename);
                            }
                            compilerOptions.sourcemap = fixedMap;
                        }
                        source = preprocessResult.code;

                        // if caching then we need to store the modifcation times for all dependencies
                        if (opts.cache === true) {
                            preprocessResult.dependencies?.forEach((entry) => {
                                dependencyModificationTimes.set(entry, statSync(entry).mtime);
                            });
                        }
                    }

                    let { js, css, warnings } = await (async () => {
                        if (SVELTE_VERSION === 5 && SVELTE_MODULE_FILTER.test(filename)) {
                            const { compileModule } = await import("svelte/compiler");
                            return compileModule(source, {
                                ...moduleCompilerOptions,
                                filename,
                            });
                        }

                        return compile(source, {
                            ...compilerOptions,
                            filename,
                        });
                    })();

                    //esbuild doesn't seem to like sourcemaps without "sourcesContent" which Svelte doesn't provide
                    //so attempt to populate that array if we can find filename in sources
                    if (compilerOptions.sourcemap) {
                        if (js.map.sourcesContent === undefined) {
                            js.map.sourcesContent = [];
                        }

                        const baseFileName = basename(filename);
                        const idx = js.map.sources.indexOf(baseFileName);
                        if (idx !== -1) {
                            js.map.sourcesContent[idx] = originalSource;
                        }
                    }

                    let contents = `${js.code}\n//# sourceMappingURL=${js.map.toUrl()}`;

                    //if svelte emits css seperately, then store it in a map and import it from the js
                    if (compilerOptions.css === "external" && css?.code) {
                        const cssFile = basename(args.path).replace(
                            ".svelte",
                            ".esbuild-svelte-fake-css",
                        ); //TODO append instead of replace to support different svelte filters
                        const fullPath = resolve(dirname(args.path), cssFile);
                        cssCode.set(toCssPath(fullPath), {
                            contents: `${css.code}/*# sourceMappingURL=${css.map.toUrl()} */`,
                            resolveDir: dirname(fullPath),
                        });
                        const cssImport = JSON.stringify(`./${cssFile}`);
                        contents = `${contents}\nimport ${cssImport};`;
                    }

                    if (opts.filterWarnings) {
                        warnings = warnings.filter(opts.filterWarnings);
                    }

                    const result: OnLoadResult = {
                        contents,
                        warnings: warnings.map((e) =>
                            convertMessage(e, args.path, source, compilerOptions.sourcemap),
                        ),
                    };

                    // if we are told to cache, then cache
                    if (opts.cache === true) {
                        fileCache.set(args.path, {
                            data: result,
                            dependencies: dependencyModificationTimes,
                        });
                    }

                    // make sure to tell esbuild to watch any additional files used
                    result.watchFiles = Array.from(dependencyModificationTimes.keys());

                    return result;
                    // biome-ignore lint/suspicious/noExplicitAny: exception
                } catch (e: any) {
                    const result: OnLoadResult = {};
                    result.errors = [
                        convertMessage(e, args.path, originalSource, compilerOptions.sourcemap),
                    ];
                    result.watchFiles = previousWatchFiles;
                    return result;
                }
            });

            //if the css exists in our map, then output it with the css loader
            build.onResolve({ filter: FAKE_CSS_FILTER }, ({ path, resolveDir, importer }) => {
                const baseDir = resolveDir || (importer ? dirname(importer) : "");
                const cssPath = toCssPath(resolve(baseDir, path));
                return cssCode.has(cssPath) ? { path: cssPath, namespace: "fakecss" } : null;
            });

            build.onLoad({ filter: FAKE_CSS_FILTER, namespace: "fakecss" }, ({ path }) => {
                const css = cssCode.get(path);
                return css ? { ...css, loader: "css" } : null;
            });

            // this enables the cache at the end of the build. The cache is disabled by default,
            // but if this plugin instance is used agian, then the cache will be enabled (because
            // we can be confident that the build is incremental or watch).
            // This saves enabling caching on every build, which would be a performance hit but
            // also makes sure incremental performance is increased.
            build.onEnd(() => {
                if (opts.cache === undefined) {
                    opts.cache = true;
                }
            });
        },
    };
}
