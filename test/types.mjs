import { test } from "uvu";
import * as assert from "uvu/assert";
import ts from "typescript";

test("Type declarations match the CommonJS entry under node16/nodenext", () => {
    const program = ts.createProgram(
        ["./test/fixtures/types/esm.mts", "./test/fixtures/types/cjs.cts"],
        {
            module: ts.ModuleKind.NodeNext,
            moduleResolution: ts.ModuleResolutionKind.NodeNext,
            strict: true,
            noEmit: true,
        },
    );
    const errors = ts
        .getPreEmitDiagnostics(program)
        .map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"));

    assert.equal(errors, [], "Expected zero type errors");
});

test.run();
