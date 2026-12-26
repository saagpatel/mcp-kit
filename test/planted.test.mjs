import assert from "node:assert/strict";
import { test } from "node:test";

test("planted failure in a new file", () => {
	assert.equal(1, 2);
});
