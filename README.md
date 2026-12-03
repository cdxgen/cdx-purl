# cdx-purl

Strict, definition-driven package-url parser/builder for Node.js.

- Pure JavaScript
- No runtime dependencies
- ABNF-first strict parsing
- Type rules are generated from `specification/types/*-definition.json` into `generated/type-rules.js`
- Deterministic canonicalization and roundtrip behavior

[![AI-DECLARATION: auto](https://img.shields.io/badge/䷼%20AI--DECLARATION-auto-ede9fe?labelColor=ede9fe)](./AI-DECLARATION.md)

## Install

```bash
pnpm add @cdxgen/cdx-purl
```

```bash
npm install @cdxgen/cdx-purl
```

```bash
bun add @cdxgen/cdx-purl
```

```bash
deno add npm:@cdxgen/cdx-purl
```

## Quick start

```js
import {
  parse,
  build,
  roundTrip,
  Purl,
  NpmPurl,
  MavenPurl,
  TypedPurlBuilders,
  TypedPurls,
} from "@cdxgen/cdx-purl";

const parsed = parse("pkg:npm/%40angular/animation@12.3.1");
const built = build(parsed);
const canonical = roundTrip(built);

const npmPurl = NpmPurl.builder()
  .setScope("@angular")
  .setName("animation")
  .setVersion("12.3.1")
  .build()
  .toString();

const MavenBuilder = TypedPurlBuilders.maven;
const mvn = new MavenBuilder()
  .setNamespace("org.apache.commons")
  .setName("io")
  .buildString();

console.log(parsed, canonical, npmPurl, mvn, !!TypedPurls.swift);
```

## API

- `parse(input)` parse and validate strict ABNF + type rules
- `build(parts)` canonical build with strict validation
- `roundTrip(input)` parse then build canonical output
- `Purl` immutable strict value object
- `PurlBuilder` fluent generic builder
- `TypedPurlBuilders` generated builder classes keyed by type
- `TypedPurls` generated typed classes keyed by type
- `getTypedPurlBuilder(type)` and `getTypedPurlClass(type)` lookup helpers
- `compilePurlPatterns(patterns)` compile patterns for package names
- `matchesPurlPattern(compiled, { type, namespace, name, registry })` check a package name against compiled patterns
- `toGoPrivateGlobs(compiled)` convert compiled patterns to globs for Go's `GOPRIVATE`

Runtime note: `index.js` imports generated `TYPE_RULES_SOURCE` from `generated/type-rules.js`; it does not read `specification/types` JSON files at execution time.

All named typed exports (for example `NpmPurlBuilder`, `RpmPurl`, `VscodeExtensionPurlBuilder`) are concrete generated classes, not placeholders.

## Matching package names

```js
import { compilePurlPatterns, matchesPurlPattern, toGoPrivateGlobs } from "@cdxgen/cdx-purl";

const patterns = compilePurlPatterns(["@acme/", "pkg:nuget/Acme.", "pkg:golang/git.acme.example/"]);

matchesPurlPattern(patterns, { type: "npm", namespace: "@acme", name: "billing" }); // true
matchesPurlPattern(patterns, { type: "nuget", name: "acme.billing" }); // true
matchesPurlPattern(patterns, { type: "npm", name: "left-pad" }); // false

toGoPrivateGlobs(patterns); // ["git.acme.example"]
```

A pattern that starts with `pkg:` and a type applies to that type only. Other patterns apply to every type.

A pattern without `*` is a prefix: `acme-` matches `acme-billing`. A pattern with `*` has to match the whole name. `*` matches any characters and can cross `/`. There are no other wildcards.

Case is always ignored. Some types ignore more: for example, `-`, `_` and `.` are the same in PyPI names, and `-` and `_` are the same in Cargo names. For hackage a separator at the end of a pattern does not keep longer names out: `acme-` also matches `acmecorp`. For npm, an untyped pattern without a leading `@` is also compared with the scope: `acme` matches `@acme/billing`.

The optional `registry` is only used for `docker` and `oci`. It is either the registry or the whole repository, as in the `repository_url` of an `oci` purl. When `registry` is empty or not set, the `repository_url` qualifier of the identifier is used instead. A purl from `parse` can be passed as it is.

To find a word inside a package name, use a typed pattern such as `pkg:npm/*acme*`. An untyped pattern that starts with `*` also applies to Go. `toGoPrivateGlobs` turns it into `*`, which makes every Go module private.

`compilePurlPatterns` throws `E_INVALID_PATTERNS` if any pattern is invalid, and the error's `problems` lists every problem as `{ index, code }`. The `warnings` of the compiled patterns have the same form. `W_PATTERN_SHORT` means that a pattern has fewer than three characters besides `*`, and `W_PATTERN_ALL_GO_MODULES` that it makes every Go module private. Neither errors nor printed compiled patterns show the text of a pattern.

`vectors/purl-patterns.json` has the test vectors for the matcher. Other implementations can run the same cases from `@cdxgen/cdx-purl/vectors/purl-patterns.json`.

## Validation behavior (strict by design)

### Reserved characters must be percent-encoded

Outside the separators, only letters, digits, `.`, `-`, `_`, `~` and `:` may
appear literally in a purl component (`specification/purl-proposed-grammar.abnf`).
`parse` rejects anything else instead of guessing what was meant, including
the `+` of semver build metadata and of Debian or Go versions. Pass raw values
to `build` (or a builder) and it escapes them; `parse` decodes them again.

```js
import { build, parse } from "@cdxgen/cdx-purl";

build({ type: "npm", name: "app", version: "1.0.0+build.5" });
// "pkg:npm/app@1.0.0%2Bbuild.5"
parse("pkg:npm/app@1.0.0%2Bbuild.5").version; // "1.0.0+build.5"

parse("pkg:npm/app@1.0.0+build.5");
// throws E_INVALID_CHARACTER:
// Invalid character "+" in version at index 5; percent-encode it as %2B
```

`E_INVALID_CHARACTER` and `E_DISALLOWED_PERCENT_ENCODING` errors carry the
offending `component` (`name`, `version`, `namespace`, `subpath` or
`qualifier <key>`), the `index` within that component's raw text, the
`character` (or escape) found there, and for `E_INVALID_CHARACTER` the
`encoded` form to write instead. An escape of a character that must be written
literally (`%41` for `A`) and an escaped separator (`%2F` in a namespace or
subpath) are rejected with `E_DISALLOWED_PERCENT_ENCODING`.

The upstream test suite has a few parse and roundtrip cases whose input leaves
a `+` unescaped (`NSData+zlib`, `Enterprise+Server`). cdx-purl rejects those
inputs; their escaped forms produce exactly the upstream expectations
(`test/reserved-character-errors.test.js`).

### Unknown qualifier keys are rejected

```js
import { build } from "@cdxgen/cdx-purl";

build({
  type: "maven",
  namespace: "org.apache.commons",
  name: "io",
  version: "1.3.4",
  qualifiers: { mykey: "value" }, // throws E_UNKNOWN_QUALIFIER
  subpath: null,
});
```

### Only explicitly allowed multivalue qualifiers are accepted

```js
import { build } from "@cdxgen/cdx-purl";

// throws E_MULTIVALUE_QUALIFIER
build({
  type: "maven",
  namespace: "org.apache.commons",
  name: "io",
  version: "1.3.4",
  qualifiers: { classifier: "sources,docs" },
  subpath: null,
});

// allowed: checksum supports comma-delimited values
build({
  type: "generic",
  namespace: null,
  name: "openssl",
  version: "1.1.1w",
  qualifiers: {
    checksum:
      "sha1:da39a3ee5e6b4b0d3255bfef95601890afd80709,sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  },
  subpath: null,
});
```

### Checksum values are validated by algorithm

Checksum entries must use `algorithm:digest` form. The library validates each entry against an internal algorithm map and rejects digests that are missing an algorithm, non-hex, or wrong length for the selected algorithm.

```js
import { parse } from "@cdxgen/cdx-purl";

// success: valid lengths for each algorithm
parse(
  "pkg:generic/openssl@1.1.1w?checksum=" +
    "sha1:da39a3ee5e6b4b0d3255bfef95601890afd80709," +
    "sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
);

// throws E_CHECKSUM_MISSING_ALGORITHM
parse(
  "pkg:generic/openssl@1.1.1w?checksum=da39a3ee5e6b4b0d3255bfef95601890afd80709",
);

// throws E_CHECKSUM_INVALID_DIGEST_FOR_ALGORITHM (wrong length)
parse("pkg:generic/openssl@1.1.1w?checksum=sha256:abc123");

// throws E_CHECKSUM_INVALID_DIGEST_FOR_ALGORITHM (non-hex)
parse(
  "pkg:generic/openssl@1.1.1w?checksum=" +
    "sha1:zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz",
);
```

### Type-specific required and prohibited fields are enforced

```js
import { build } from "@cdxgen/cdx-purl";

// swift namespace is required and must contain host/owner
build({
  type: "swift",
  namespace: null, // throws E_REQUIRED_COMPONENT / E_SWIFT_NAMESPACE
  name: "alamofire",
  version: null,
  qualifiers: null,
  subpath: null,
});
```

### Go vanity module paths are accepted without a namespace

The purl `golang` definition predates Go modules and marks the namespace as required.
Single-segment vanity module paths such as `go.opencensus.io` are valid Go modules with no
namespace, so they are accepted when the name is host-like (dot-separated labels).
Bare names that are not host-like still require a namespace.

```js
import { parse } from "@cdxgen/cdx-purl";

parse("pkg:golang/go.opencensus.io@v0.24.0"); // ok, namespace is null
parse("pkg:golang/k8s.io"); // ok
parse("pkg:golang/context"); // throws E_REQUIRED_COMPONENT
```

### Subpath validation in builder and object flows

When you provide purl parts directly (`build`, `Purl.from`, typed builders), `subpath` must be relative.
Absolute-style values are rejected with `E_INVALID_SUBPATH` and an actionable message.
This includes leading `/` and Windows absolute forms like `C:\\docs\\api` or `\\\\server\\share\\docs`.

```js
import { build, parse } from "@cdxgen/cdx-purl";

// throws E_INVALID_SUBPATH
build({
  type: "generic",
  namespace: null,
  name: "openssl",
  version: "1.1.1w",
  qualifiers: null,
  subpath: "/docs/api",
});

// accepted: relative subpath
build({
  type: "generic",
  namespace: null,
  name: "openssl",
  version: "1.1.1w",
  qualifiers: null,
  subpath: "docs/api",
});

// parser compatibility: raw purl subpaths are canonicalized
// `//docs///api/` -> `docs/api`
parse("pkg:generic/openssl@1.1.1w#//docs///api/"); // => { type: "generic", namespace: null, name: "openssl", version: "1.1.1w", qualifiers: null, subpath: "docs/api" }
```

## Supported purl types

The library generates typed classes/builders for every type definition at generation time from `specification/types/*-definition.json`:

`alpm`, `apk`, `bazel`, `bitbucket`, `bitnami`, `cargo`, `chrome-extension`, `cocoapods`, `composer`, `conan`, `conda`, `cpan`, `cran`, `deb`, `docker`, `gem`, `generic`, `github`, `golang`, `hackage`, `hex`, `huggingface`, `julia`, `luarocks`, `maven`, `mlflow`, `npm`, `nuget`, `oci`, `opam`, `otp`, `pub`, `pypi`, `qpkg`, `rpm`, `swid`, `swift`, `vscode-extension`, `yocto`.

| Requirement area                                                   | Official spec source                                                                                      | What this library enforces                                                                         | Primary error codes                                                                                                              |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Canonical type and qualifier key casing                            | `specification/purl-proposed-grammar.abnf` + type definitions                                             | Type and qualifier keys canonicalized to lowercase; deterministic qualifier ordering               | `E_INVALID_TYPE`, `E_INVALID_QUALIFIER_KEY`, `E_DUPLICATE_QUALIFIER`                                                             |
| ABNF strict parse rules                                            | `specification/purl-proposed-grammar.abnf`                                                                | Scheme must be `pkg`; strict separator usage; strict percent-encoding acceptance and decoding      | `E_INVALID_SCHEME`, `E_INVALID_QUALIFIERS`, `E_BAD_PERCENT_ENCODING`, `E_DISALLOWED_PERCENT_ENCODING`, `E_INVALID_SUBPATH`       |
| Component requirements (`namespace`, `name`, `version`, `subpath`) | `specification/types/*-definition.json` (`*_definition.requirement`)                                      | Enforces required/prohibited/optional semantics per type                                           | `E_REQUIRED_COMPONENT`, `E_PROHIBITED_COMPONENT`, `E_MISSING_NAME`, `E_MISSING_VERSION`                                          |
| Character constraints and normalization                            | `specification/types/*-definition.json` (`permitted_characters`, `normalization_rules`, `case_sensitive`) | Applies case and normalization rules before validation and canonical build                         | `E_PERMITTED_CHARACTERS`, `E_INVALID_CHARACTER`                                                                                  |
| Qualifier allow-list per type                                      | `specification/types/*-definition.json` (`qualifiers_definition`)                                         | Rejects unknown qualifier keys except global/spec-compat policy keys                               | `E_UNKNOWN_QUALIFIER`                                                                                                            |
| Qualifier value cardinality                                        | strict policy                                                                                             | Multi-value qualifiers rejected unless explicitly allowed (`checksum`)                             | `E_MULTIVALUE_QUALIFIER`, `E_INVALID_QUALIFIER_VALUE`, `E_CHECKSUM_MISSING_ALGORITHM`, `E_CHECKSUM_INVALID_DIGEST_FOR_ALGORITHM` |
| Required qualifiers                                                | `specification/types/*-definition.json` (`qualifiers_definition.requirement`)                             | Missing required qualifier is rejected in parse and build flows                                    | `E_REQUIRED_QUALIFIER`                                                                                                           |
| Type-specific semantic rules                                       | type specs and implementation policy                                                                      | CPAN uppercase author namespace and no `::` in distribution name; Swift host/owner namespace shape | `E_CPAN_NAMESPACE`, `E_CPAN_NAME`, `E_SWIFT_NAMESPACE`                                                                           |
| Typed class safety                                                 | generated type registry from definitions                                                                  | Type-locked parse for each typed class with mismatch detection                                     | `E_TYPE_MISMATCH`                                                                                                                |

### Normalization opcode model

Normalization rule free text from `specification/types/*-definition.json` is compiled into opcode arrays in `generated/type-rules.js`.
`index.js` applies these opcodes in order via `applyNormalizationRules(...)` and rejects unknown opcodes with `E_UNKNOWN_NORMALIZATION_OP`.

Current opcode semantics:

- `to_lowercase`: lowercase the full value.
- `apply_kebab_case`: collapse non-alphanumeric runs to `-` and trim outer dashes (preserves letter case).
- `replace_underscore_with_dash`: replace all `_` with `-`.
- `replace_dot_with_underscore`: replace all `.` with `_`.
- `replace_non_alnum_with_underscore`: lowercase then replace each non `[a-z0-9]` character with `_`.

Opcode precedence is resolved in the generator (`scripts/generate-type-rules.mjs`) so emitted arrays are deterministic across regeneration.
For conflicting rules, precedence is applied before runtime. Example for PyPI names:

1. `replace_dot_with_underscore`
2. `replace_underscore_with_dash`

This guarantees canonical idempotence for mixed forms like `A_B-C.D~x` -> `a-b-c-d~x`.

### Known normalization limitation

- `alpm.version` includes a normalization rule that references `vercmp(8)` semantics.
- This library currently keeps `alpm` support without applying that version normalization logic.
- Parsing and validation still run for `alpm`, but no additional `vercmp`-based rewrite is applied to version values.

## Test commands

```bash
pnpm test
pnpm test:base
pnpm test:typed
pnpm test:typed:all
pnpm test:mutation
pnpm test:fuzz
```

### Deterministic fuzz controls

```bash
PURL_FUZZ_SEED=1337
PURL_FUZZ_CASES=300
PURL_FUZZ_HOPS=10
PURL_FUZZ_MUTATION_CASES=200
PURL_TYPED_FUZZ_SEED=4242
PURL_TYPED_FUZZ_CASES=240
PURL_TYPED_FUZZ_HOPS=8
pnpm test:fuzz
```

Coverage includes:

- base fixture compatibility tests
- typed class and builder coverage across all registered types
- adversarial strict-policy tests
- mutation-driven negative tests generated from type definitions
- deterministic fuzz and mutation fuzz with reproducible seeds

## Support policy

- Runtime support: Node `>=20`, Bun `>=1.0.0`, Deno `>=1.40.0`
- CI test matrix (Node): `20.x`, `22.x`, `24.x`, `25.x`
- CI runtime smoke coverage: Bun and Deno
- Build and publish path: Node `24.x` with npm trusted publishing + provenance

## License

MIT License. See [LICENSE](./LICENSE) for details.
