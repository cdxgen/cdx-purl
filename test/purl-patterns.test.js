import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { inspect } from "node:util";

import {
  TypedPurlBuilders,
  build,
  compilePurlPatterns,
  matchesPurlPattern,
  parse,
  toGoPrivateGlobs
} from "../index.js";

const TIME_BUDGET_MS = 1000;

const requireFromPackage = createRequire(import.meta.url);
const VECTORS = requireFromPackage("@cdxgen/cdx-purl/vectors/purl-patterns.json");

function createRng(seedInput) {
  let seed = seedInput >>> 0;
  function int(maxExclusive) {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) % maxExclusive;
  }
  return {
    int,
    text(alphabet, maxLength) {
      return Array.from({ length: 1 + int(maxLength) }, () => alphabet[int(alphabet.length)]).join("");
    },
    pick(values) {
      return values[int(values.length)];
    }
  };
}

function compileError(patterns) {
  try {
    compilePurlPatterns(patterns);
  } catch (error) {
    return error;
  }
  return assert.fail("the patterns were accepted");
}

for (const { description, patterns, identifier, matches } of VECTORS.matches) {
  test(`vector: ${description}`, () => {
    assert.equal(matchesPurlPattern(compilePurlPatterns(patterns), identifier), matches);
  });
}

for (const { description, patterns, problems } of VECTORS.invalid) {
  test(`invalid vector: ${description}`, () => {
    const error = compileError(patterns);
    assert.equal(error.name, "PurlError");
    assert.equal(error.code, "E_INVALID_PATTERNS");
    assert.deepEqual(error.problems, problems);
  });
}

for (const { description, patterns, warnings } of VECTORS.warnings) {
  test(`warning vector: ${description}`, () => {
    assert.deepEqual(compilePurlPatterns(patterns).warnings, warnings);
  });
}

for (const { description, patterns, globs } of VECTORS.goPrivateGlobs) {
  test(`GOPRIVATE vector: ${description}`, () => {
    assert.deepEqual(toGoPrivateGlobs(compilePurlPatterns(patterns)), globs);
  });
}

const NAMESPACES = { cpan: "AUTHOR", swift: "Host.com/Owner" };
const REQUIRED_QUALIFIERS = {
  julia: { uuid: "123e4567-e89b-12d3-a456-426614174000" },
  swid: { tag_id: "tag-0001" }
};

function randomName(type, rng) {
  if (type === "chrome-extension") {
    return Array.from({ length: 32 }, () => rng.pick("abcXYZ")).join("");
  }
  return rng.text("abAB09-_.", 8);
}

test("a name matches in the form it was written and in its purl form, for every type", () => {
  const rng = createRng(20261129);
  const neverCompared = [];
  for (const type of Object.keys(TypedPurlBuilders)) {
    let compared = 0;
    for (let i = 0; i < 400; i++) {
      const namespace = rng.int(2) === 0 ? undefined : (NAMESPACES[type] ?? "Ac.Me");
      const written = { type, namespace, name: randomName(type, rng) };
      let canonical;
      let compiled;
      try {
        canonical = parse(build({ ...written, version: "1.0", qualifiers: REQUIRED_QUALIFIERS[type] }));
      } catch {
        continue;
      }
      for (const [from, to] of [
        [written, canonical],
        [canonical, written]
      ]) {
        const pattern = `pkg:${type}/${from.namespace ? `${from.namespace}/` : ""}${from.name}*`;
        try {
          compiled = compilePurlPatterns([pattern]);
        } catch (error) {
          assert.deepEqual(error.problems, [{ index: 0, code: "E_PATTERN_EMPTY" }], pattern);
          continue;
        }
        assert.ok(matchesPurlPattern(compiled, to), `${pattern} misses ${JSON.stringify(to)}`);
        compared++;
      }
    }
    if (compared === 0) {
      neverCompared.push(type);
    }
  }
  assert.deepEqual(neverCompared, []);
});

function matchesBeforeFolding(pattern, name) {
  const parts = pattern.split("*").map((part) => part.replace(/[.]/g, "\\."));
  return new RegExp(parts.length === 1 ? `^${parts[0]}` : `^${parts.join(".*")}$`, "i").test(name);
}

test("folding never loses a match", () => {
  const rng = createRng(4820);
  for (const type of ["cargo", "gem", "golang", "hackage", "maven", "npm", "nuget", "pub", "pypi"]) {
    let matched = 0;
    for (let i = 0; i < 20_000; i++) {
      const pattern = rng.text("abA-_.*", 6);
      const name = rng.text("abA-_.", 8);
      if (!matchesBeforeFolding(pattern, name)) {
        continue;
      }
      let compiled;
      try {
        compiled = compilePurlPatterns([`pkg:${type}/${pattern}`]);
      } catch (error) {
        assert.deepEqual(error.problems, [{ index: 0, code: "E_PATTERN_EMPTY" }], pattern);
        continue;
      }
      assert.ok(matchesPurlPattern(compiled, { type, name }), `pkg:${type}/${pattern} misses ${name}`);
      matched++;
    }
    assert.ok(matched > 500, `only ${matched} matches for ${type}`);
  }
});

// Go's MatchPrefixPatterns, for globs with only literals, `*` and sets such as [bB].
function goMatches(globs, modulePath) {
  return globs.some((glob) => {
    const trimmed = glob.replace(/\/$/, "");
    if (trimmed === "") {
      return false;
    }
    const elements = modulePath.split("/");
    const wanted = trimmed.split("/").length;
    const source = trimmed.replace(/[.]/g, "\\.").replaceAll("*", "[^/]*");
    return elements.length >= wanted && new RegExp(`^${source}$`).test(elements.slice(0, wanted).join("/"));
  });
}

test("goMatches answers as Go does", () => {
  // The answers are from MatchPrefixPatterns in golang.org/x/mod v0.43.0, run with Go 1.25.14.
  for (const [globs, modulePath, expected] of [
    ["git.acme.example", "git.acme.example", true],
    ["git.acme.example", "git.acme.example/team/app", true],
    ["git.acme.example", "git.acme.example.org/app", false],
    ["git.acme.example/", "git.acme.example/app", true],
    ["git.acme*", "git.acme.example/app", true],
    ["git.acme*", "github.com/git.acme", false],
    ["git.acme.example/[bB][iI]", "git.acme.example/Bi/app", true],
    ["git.acme.example/[bB][iI]", "git.acme.example/Billing", false],
    ["git.acme.example/[bB][iI]*", "git.acme.example/BILLING/v2", true],
    ["git.acme.example/[bB][iI]*", "git.acme.example", false],
    ["git.acme.example/[aA]*", "git.acme.example/team/app", false],
    ["acme*/[aA]", "acme.example/a/b", true],
    ["acme*/[aA]", "acme.example/team/a", false],
    ["gitXacme.example", "git.acme.example", false],
    ["git.acme.example", "gitXacme.example", false],
    ["*", "git.acme.example/app", true],
    ["a.example,b.example", "b.example/app", true],
    ["", "git.acme.example/app", false]
  ]) {
    assert.equal(goMatches(globs.split(","), modulePath), expected, `${globs} against ${modulePath}`);
  }
});

test("the GOPRIVATE globs match every Go module that the patterns match", () => {
  const rng = createRng(1813);
  const hosts = ["git.acme.example", "github.com", "go.acme.io", "acme.dev"];
  const words = ["Billing", "billing", "team", "Team", "acme", "v2", "a-b", "x"];
  const randomPath = () => [rng.pick(hosts), ...Array.from({ length: rng.int(4) }, () => rng.pick(words))].join("/");
  let matched = 0;
  for (let i = 0; i < 20_000; i++) {
    let pattern = randomPath();
    pattern = rng.int(2) === 0 ? pattern : pattern.slice(0, 1 + rng.int(pattern.length));
    if (rng.int(3) === 0) {
      const at = rng.int(pattern.length + 1);
      pattern = `${pattern.slice(0, at)}*${pattern.slice(at + rng.int(4))}`;
    }
    pattern = rng.int(5) === 0 ? pattern.replace(/[A-Z]/g, (letter) => `!${letter.toLowerCase()}`) : pattern;
    const modulePath = randomPath();
    const compiled = compilePurlPatterns([rng.int(2) === 0 ? pattern : `pkg:golang/${pattern}`]);
    if (!matchesPurlPattern(compiled, { type: "golang", name: modulePath })) {
      continue;
    }
    matched++;
    const globs = toGoPrivateGlobs(compiled);
    assert.ok(goMatches(globs, modulePath), `${pattern} gives ${globs}, which misses ${modulePath}`);
  }
  assert.ok(matched > 1000, `only ${matched} matches`);
});

test("errors do not show the text of a pattern", () => {
  for (const pattern of [
    " secret-",
    "pkg:secret/x",
    "pkg:npm/secret@1.0",
    "secret?",
    "secret//x",
    "pkg:npm/secret%zz",
    "pkg:golang/secret!1",
    "pkg:pypi/[secret]"
  ]) {
    const error = compileError(["acme-", pattern]);
    const inspected = inspect(error, { showHidden: true, depth: null });
    const shown = [error.message, error.stack, JSON.stringify(error), inspected];
    assert.doesNotMatch(shown.join("\n"), /secret/i);
    assert.equal(Object.hasOwn(error, "input"), false);
  }
});

test("compiled patterns are frozen and do not show their text", () => {
  const compiled = compilePurlPatterns(["secret-", "pkg:npm/@secret/", "*"]);
  const shown = [JSON.stringify(compiled), inspect(compiled, { showHidden: true, depth: null })];
  assert.doesNotMatch(shown.join("\n"), /secret/i);
  assert.ok(Object.isFrozen(compiled));
  assert.ok(Object.isFrozen(compiled.warnings));
  assert.ok(compiled.warnings.every((warning) => Object.isFrozen(warning)));
});

test("only an array can be compiled, and a hole in it is a problem", () => {
  for (const patterns of [undefined, null, "acme-", new Set(["acme-"])]) {
    assert.throws(() => compilePurlPatterns(patterns), { name: "PurlError", code: "E_PATTERNS_NOT_ARRAY" });
  }
  const withHole = ["acme-"];
  withHole[2] = "other-";
  assert.deepEqual(compileError(withHole).problems, [{ index: 1, code: "E_PATTERN_NOT_STRING" }]);
});

test("only compiled patterns can be matched or converted", () => {
  const identifier = { type: "npm", name: "acme-billing" };
  for (const patterns of [undefined, null, "acme-", ["acme-"], { warnings: [] }]) {
    assert.throws(() => matchesPurlPattern(patterns, identifier), { code: "E_PATTERNS_NOT_COMPILED" });
    assert.throws(() => toGoPrivateGlobs(patterns), { code: "E_PATTERNS_NOT_COMPILED" });
  }
});

test("an identifier needs a type and a name, and its other fields are strings", () => {
  const compiled = compilePurlPatterns(["*"]);
  for (const identifier of [
    undefined,
    null,
    "pkg:npm/acme-billing",
    { name: "acme-billing" },
    { type: "", name: "acme-billing" },
    { type: "npm" },
    { type: "npm", name: "" },
    { type: "npm", name: ["acme-billing"] },
    { type: "npm", namespace: 1, name: "acme-billing" },
    { type: "oci", name: "billing", registry: {} },
    { type: "oci", name: "billing", qualifiers: { repository_url: 5 } }
  ]) {
    assert.throws(() => matchesPurlPattern(compiled, identifier), { code: "E_INVALID_IDENTIFIER" });
  }
  assert.equal(matchesPurlPattern(compiled, parse("pkg:npm/acme-billing@1.0.0")), true);
});

test("a parsed oci purl is matched in the repository of its repository_url qualifier", () => {
  const compiled = compilePurlPatterns(["pkg:oci/registry.acme.example/"]);
  const purl = "pkg:oci/billing@sha256:244fd47e07d10?repository_url=registry.acme.example%2Fteam%2Fbilling";

  assert.equal(matchesPurlPattern(compiled, parse(purl)), true);
});

test("many * against a long name are matched in linear time", () => {
  const compiled = compilePurlPatterns([`pkg:generic/${"a*".repeat(250)}b`, `pkg:pypi/${"-*".repeat(250)}b`]);
  const start = performance.now();

  assert.equal(matchesPurlPattern(compiled, { type: "generic", name: "a".repeat(100_000) }), false);
  assert.equal(matchesPurlPattern(compiled, { type: "pypi", name: "-".repeat(100_000) }), false);

  const elapsed = performance.now() - start;
  assert.ok(elapsed < TIME_BUDGET_MS, `matching took ${elapsed.toFixed(1)} ms`);
});

test("many patterns of one type are compiled in linear time", () => {
  const patterns = Array.from({ length: 30_000 }, (_, i) => `pkg:npm/internal-${i}`);
  const start = performance.now();

  compilePurlPatterns(patterns);

  const elapsed = performance.now() - start;
  assert.ok(elapsed < 3 * TIME_BUDGET_MS, `compiling took ${elapsed.toFixed(1)} ms`);
});

function readPackageFile(name) {
  return readFileSync(new URL(`../${name}`, import.meta.url), "utf8");
}

test("the npm and JSR packages include every module and the vectors", () => {
  const manifest = JSON.parse(readPackageFile("package.json"));
  const jsr = JSON.parse(readPackageFile("jsr.json"));
  const needed = new Set(Object.values(manifest.exports).map((target) => target.replace("./", "")));
  for (const file of needed) {
    if (!file.endsWith(".js")) {
      continue;
    }
    for (const [, imported] of readPackageFile(file).matchAll(/from "\.\/([^"]+)"/g)) {
      needed.add(imported);
    }
  }
  assert.ok(needed.has("patterns.js") && needed.has("vectors/purl-patterns.json"));
  for (const file of needed) {
    assert.ok(manifest.files.includes(file), `package.json leaves out ${file}`);
    assert.ok(jsr.include.includes(file), `jsr.json leaves out ${file}`);
  }
});
