import assert from "node:assert/strict";

import { build, compilePurlPatterns, matchesPurlPattern, parse, roundTrip } from "../index.js";

const input = "pkg:npm/%40angular/animation@12.3.1";
const parsed = parse(input);

assert.equal(parsed.type, "npm");
assert.equal(parsed.namespace, "@angular");
assert.equal(parsed.name, "animation");
assert.equal(parsed.version, "12.3.1");

const rebuilt = build(parsed);
assert.equal(rebuilt, input);
assert.equal(roundTrip(input), input);

const patterns = compilePurlPatterns(["@acme/"]);
assert.equal(matchesPurlPattern(patterns, { type: "npm", namespace: "@acme", name: "billing" }), true);
assert.equal(matchesPurlPattern(patterns, parsed), false);

console.log("runtime smoke passed");

