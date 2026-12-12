import { TYPE_RULES_SOURCE } from "./generated/type-rules.js";

const MIN_PATTERN_LENGTH = 3;
const DOCKER_HUB_HOSTS = ["docker.io", "index.docker.io", "registry-1.docker.io", "hub.docker.com"];
const DOCKER_OFFICIAL_PREFIX = "library/";
const SPACE = 0x20;
const DELETE = 0x7f;
const NO_BREAK_SPACE = 0xa0;
const BYTE_ORDER_MARK = 0xfeff;
const OUTER_WHITESPACE = new Set([SPACE, NO_BREAK_SPACE, BYTE_ORDER_MARK]);

const PROBLEM_ADVICE = {
  E_PATTERN_NOT_STRING: "is not a string",
  E_PATTERN_EMPTY: "is empty or has only characters that its type ignores, remove it or write more of the name",
  E_PATTERN_WHITESPACE: "starts or ends with whitespace or contains a control character, remove it",
  E_PATTERN_UNKNOWN_TYPE: "has no purl type known to cdx-purl after pkg:, use a known type or remove pkg: and the type",
  E_PATTERN_MISSING_NAME: "has only a type, add a name or write * after the type and a slash for the whole type",
  E_PATTERN_EXTRA_PARTS: "has more than a namespace and a name, remove the version, qualifiers, subpath or ?",
  E_PATTERN_DOUBLE_SLASH: "has two slashes in a row, write one slash or leave out the scheme of a URL such as https://",
  E_PATTERN_BAD_ESCAPE: "has an incomplete or invalid escape, correct it"
};

const FOLD_BY_TYPE = new Map([
  ["cargo", (text) => lowercase(text).replaceAll("_", "-")],
  ["golang", (text) => lowercase(text.replace(/!([a-z])/g, "$1"))],
  ["hackage", (text) => lowercase(text.replace(/[^A-Za-z0-9]+/gu, "-").replace(/^-|-$/g, ""))],
  ["maven", (text) => lowercase(text).replaceAll(":", "/")],
  ["npm", (text) => lowercase(decodeValidEscapes(text))],
  ["pub", (text) => lowercase(text).replace(/[^a-z0-9]/gu, "_")],
  ["pypi", (text) => lowercase(text).replace(/[-_.]+/g, "-")]
]);
const OTHER_TYPES = "";

const HIDDEN_PATTERNS = new WeakMap();

function createPatternError(code, message) {
  const error = new Error(message);
  error.name = "PurlError";
  error.code = code;
  return error;
}

function lowercase(text) {
  // On a whole string, toLowerCase() treats a sigma at the end of a word differently.
  return Array.from(text, (character) => character.toLowerCase()).join("");
}

function decodeEscapes(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return undefined;
  }
}

function decodeValidEscapes(text) {
  return text.replace(/(?:%[0-9A-Fa-f]{2})+/g, (escapes) => decodeEscapes(escapes) ?? escapes);
}

function trimLeadingSlashes(text) {
  let start = 0;
  while (text[start] === "/") {
    start += 1;
  }
  return text.slice(start);
}

function foldText(type, text) {
  return (FOLD_BY_TYPE.get(type) ?? lowercase)(text);
}

function dropPypiExtras(parts) {
  return parts.map((part) => (part.includes("[") ? part.slice(0, part.indexOf("[")) : part));
}

function shareSeparators(parts) {
  // acme-*-core has to match acme--core, which is acme-core after folding.
  let endsWithSeparator = false;
  return parts.map((part) => {
    const shared = endsWithSeparator && part.startsWith("-") ? part.slice(1) : part;
    if (shared !== "") {
      endsWithSeparator = shared.endsWith("-");
    }
    return shared;
  });
}

/** Undefined when folding leaves no text, since that would match every package. */
function foldParts(type, parts) {
  const folded =
    type === "pypi"
      ? shareSeparators(dropPypiExtras(parts).map((part) => foldText(type, part)))
      : parts.map((part) => foldText(type, part));
  const hadText = parts.some((part) => part !== "");
  return hadText && folded.every((part) => part === "") ? undefined : folded;
}

function hasStrayWhitespace(text) {
  const codePoints = Array.from(text, (character) => character.codePointAt(0));
  return (
    OUTER_WHITESPACE.has(codePoints[0]) ||
    OUTER_WHITESPACE.has(codePoints.at(-1)) ||
    codePoints.some((codePoint) => codePoint < SPACE || codePoint === DELETE)
  );
}

function hasExtraParts(type, text) {
  const hasMavenVersion = type === "maven" && text.split(":").length > 2;
  return text.includes("@", 1) || text.includes("?") || text.includes("#") || hasMavenVersion;
}

function readTypedPattern(pattern) {
  const path = trimLeadingSlashes(pattern.slice("pkg:".length));
  const typeEnd = path.includes("/") ? path.indexOf("/") : path.length;
  const type = lowercase(path.slice(0, typeEnd));
  const text = trimLeadingSlashes(path.slice(typeEnd));
  if (!Object.hasOwn(TYPE_RULES_SOURCE, type)) {
    return { problem: "E_PATTERN_UNKNOWN_TYPE" };
  }
  if (text === "") {
    return { problem: "E_PATTERN_MISSING_NAME" };
  }
  if (hasExtraParts(type, text)) {
    return { problem: "E_PATTERN_EXTRA_PARTS" };
  }
  if (text.includes("//")) {
    return { problem: "E_PATTERN_DOUBLE_SLASH" };
  }

  const written = text.split("*");
  const decoded = written.map(decodeEscapes);
  if (decoded.includes(undefined) || (type === "golang" && decoded.some((part) => /!(?![a-z])/.test(part)))) {
    return { problem: "E_PATTERN_BAD_ESCAPE" };
  }
  const parts = foldParts(type, type === "npm" ? written : decoded);
  return parts === undefined ? { problem: "E_PATTERN_EMPTY" } : { type, parts };
}

function readPattern(pattern) {
  if (typeof pattern !== "string") {
    return { problem: "E_PATTERN_NOT_STRING" };
  }
  if (pattern === "") {
    return { problem: "E_PATTERN_EMPTY" };
  }
  if (hasStrayWhitespace(pattern)) {
    return { problem: "E_PATTERN_WHITESPACE" };
  }
  if (/^pkg:/i.test(pattern)) {
    return readTypedPattern(pattern);
  }
  if (hasExtraParts(OTHER_TYPES, pattern)) {
    return { problem: "E_PATTERN_EXTRA_PARTS" };
  }
  if (pattern.includes("//")) {
    return { problem: "E_PATTERN_DOUBLE_SLASH" };
  }
  return { type: OTHER_TYPES, parts: pattern.split("*") };
}

function warningCodes(type, parts) {
  const codes = [];
  if (Array.from(foldParts(type, parts).join("")).length < MIN_PATTERN_LENGTH) {
    codes.push("W_PATTERN_SHORT");
  }
  if ((type === OTHER_TYPES || type === "golang") && parts[0] === "") {
    codes.push("W_PATTERN_ALL_GO_MODULES");
  }
  return codes;
}

function readCompiled(compiled) {
  const patterns = HIDDEN_PATTERNS.get(compiled);
  if (patterns === undefined) {
    throw createPatternError("E_PATTERNS_NOT_COMPILED", "Patterns must come from compilePurlPatterns()");
  }
  return patterns;
}

function patternsForType(patterns, type) {
  return [...(patterns.typed.get(type) ?? []), ...(patterns.untyped.get(type) ?? patterns.untyped.get(OTHER_TYPES))];
}

function matchesParts(parts, name) {
  const first = parts[0];
  if (!name.startsWith(first)) {
    return false;
  }
  if (parts.length === 1) {
    return true;
  }

  let position = first.length;
  for (const part of parts.slice(1, -1)) {
    const found = name.indexOf(part, position);
    if (found < 0) {
      return false;
    }
    position = found + part.length;
  }
  const last = parts.at(-1);
  return name.length - last.length >= position && name.endsWith(last);
}

// The same rule as splitDockerDomain in github.com/distribution/reference.
function startsWithRegistry(repository) {
  const slash = repository.indexOf("/");
  const first = repository.slice(0, slash);
  return (
    slash > 0 && (first === "localhost" || first.includes(".") || first.includes(":") || first !== first.toLowerCase())
  );
}

function splitRegistry(repository) {
  const slash = repository.indexOf("/");
  return { registry: repository.slice(0, slash), image: repository.slice(slash + 1) };
}

function imageSpellings({ registry, image }) {
  if (!DOCKER_HUB_HOSTS.includes(registry)) {
    return [image, `${registry}/${image}`];
  }

  const short = image.startsWith(DOCKER_OFFICIAL_PREFIX) ? image.slice(DOCKER_OFFICIAL_PREFIX.length) : image;
  const spellings = short.includes("/") ? [image] : [short, `${DOCKER_OFFICIAL_PREFIX}${short}`];
  return spellings.flatMap((spelling) => [spelling, ...DOCKER_HUB_HOSTS.map((host) => `${host}/${spelling}`)]);
}

function withDefaultRegistry(location) {
  const isOnDockerHub = location.includes("/") && !startsWithRegistry(location);
  return isOnDockerHub ? `${DOCKER_HUB_HOSTS[0]}/${location}` : location;
}

function imageNames(path, name, registry) {
  const schemeEnd = registry.indexOf("://");
  const written = (schemeEnd < 0 ? registry : registry.slice(schemeEnd + 3)).split("/").filter(Boolean).join("/");
  const location = withDefaultRegistry(written);
  const repositories = startsWithRegistry(path) ? [splitRegistry(path)] : [];
  if (location !== "") {
    repositories.push(splitRegistry(`${location}/${path}`));
  }
  if (lowercase(location).endsWith(lowercase(`/${name}`))) {
    repositories.push(splitRegistry(location));
  }
  if (repositories.length === 0) {
    repositories.push({ registry: DOCKER_HUB_HOSTS[0], image: path });
  }
  return [path, ...repositories.flatMap(imageSpellings)];
}

function canonicalNames({ type, namespace, name, registry }) {
  const prefix = namespace.split("/").filter(Boolean).join("/");
  const path = prefix === "" ? name : `${prefix}/${name}`;
  if (type === "docker" || type === "oci") {
    return imageNames(path, name, registry).map((image) => foldText(type, image));
  }
  if (type === "pypi") {
    return [foldText(type, dropPypiExtras([path])[0])];
  }

  const folded = foldText(type, path);
  return type === "npm" && prefix !== "" && !folded.startsWith("@") ? [folded, `@${folded}`] : [folded];
}

function readRegistry(identifier) {
  const registry = identifier?.registry ?? "";
  return registry === "" ? (identifier?.qualifiers?.repository_url ?? "") : registry;
}

function readIdentifier(identifier) {
  const { type, name } = identifier ?? {};
  const namespace = identifier?.namespace ?? "";
  const registry = readRegistry(identifier);
  if (![type, namespace, name, registry].every((value) => typeof value === "string") || type === "" || name === "") {
    throw createPatternError(
      "E_INVALID_IDENTIFIER",
      "An identifier needs a type and a name. Its namespace, registry and repository_url must be strings if set"
    );
  }
  return { type: lowercase(type), namespace, name, registry };
}

function toGoPrivateGlob(text) {
  if (text === "") {
    return "*";
  }
  // No Go module path has other characters or starts with a slash.
  if (!/^[a-z0-9\-._~][a-z0-9\-._~/]*$/.test(text)) {
    return undefined;
  }

  const closed = text.endsWith("/");
  const [host, ...elements] = (closed ? text.slice(0, -1) : text).split("/");
  // GOPRIVATE is case-sensitive, and only the host is always lowercase.
  const anyCase = elements.map((element) =>
    element.replace(/[a-z]/g, (letter) => `[${letter}${letter.toUpperCase()}]`)
  );
  return `${[host, ...anyCase].join("/")}${closed ? "" : "*"}`;
}

/**
 * Compile patterns for package names.
 *
 * A pattern is a prefix such as `acme-`, or has to match the whole name when
 * it contains `*`, which matches any characters, `/` included. `pkg:npm/@acme/`
 * applies to npm only and a pattern without `pkg:` to every type. Case and the
 * differences that a package registry ignores are ignored.
 *
 * @param {string[]} patterns
 * @returns {{ warnings: ReadonlyArray<{ index: number, code: string }> }} Compiled
 *   patterns for `matchesPurlPattern` and `toGoPrivateGlobs`.
 * @throws {Error} PurlError with code `E_PATTERNS_NOT_ARRAY`, or with code
 *   `E_INVALID_PATTERNS` and every problem as `{ index, code }` in `problems`. No
 *   error contains the text of a pattern.
 */
export function compilePurlPatterns(patterns) {
  if (!Array.isArray(patterns)) {
    throw createPatternError("E_PATTERNS_NOT_ARRAY", "Purl patterns must be an array of strings");
  }

  const typed = new Map();
  const untyped = new Map([OTHER_TYPES, ...FOLD_BY_TYPE.keys()].map((type) => [type, []]));
  const problems = [];
  const warnings = [];
  for (const [index, pattern] of patterns.entries()) {
    const { type, parts, problem } = readPattern(pattern);
    if (problem !== undefined) {
      problems.push({ index, code: problem });
      continue;
    }

    if (type === OTHER_TYPES) {
      for (const [ruleType, compiledParts] of untyped) {
        const folded = foldParts(ruleType, parts);
        if (folded !== undefined) {
          compiledParts.push(folded);
        }
      }
    } else if (typed.has(type)) {
      typed.get(type).push(parts);
    } else {
      typed.set(type, [parts]);
    }
    warnings.push(...warningCodes(type, parts).map((code) => Object.freeze({ index, code })));
  }
  if (problems.length > 0) {
    const error = createPatternError(
      "E_INVALID_PATTERNS",
      problems.map(({ index, code }) => `Pattern at index ${index} ${PROBLEM_ADVICE[code]} (${code})`).join("; ")
    );
    error.problems = problems;
    throw error;
  }

  const compiled = Object.freeze({ warnings: Object.freeze(warnings) });
  HIDDEN_PATTERNS.set(compiled, { typed, untyped });
  return compiled;
}

/**
 * Check whether any compiled pattern matches a package name.
 *
 * The name does not have to be valid in a purl. For npm, an untyped pattern
 * without a leading `@` is also compared with the scope.
 *
 * @param {{ warnings: ReadonlyArray<{ index: number, code: string }> }} compiled
 * @param {{
 *   type: string,
 *   namespace?: string | null,
 *   name: string,
 *   registry?: string | null,
 *   qualifiers?: Record<string, string> | null
 * }} identifier
 *   `registry` is only used for `docker` and `oci`. It is the registry, or the
 *   whole repository as in the `repository_url` of an `oci` purl. When it is
 *   empty or not set, the `repository_url` qualifier is used instead. A purl
 *   from `parse` can be passed as it is.
 * @returns {boolean}
 * @throws {Error} PurlError with code `E_PATTERNS_NOT_COMPILED` or `E_INVALID_IDENTIFIER`.
 */
export function matchesPurlPattern(compiled, identifier) {
  const patterns = readCompiled(compiled);
  const { type, ...fields } = readIdentifier(identifier);
  const names = canonicalNames({ type, ...fields });
  if (patternsForType(patterns, type).some((parts) => names.some((name) => matchesParts(parts, name)))) {
    return true;
  }
  const scoped = names.find((name) => name.startsWith("@") && name.includes("/"));
  if (type !== "npm" || scoped === undefined) {
    return false;
  }

  const scope = scoped.slice(1, scoped.indexOf("/"));
  return patterns.untyped.get("npm").some((parts) => !parts[0].startsWith("@") && matchesParts(parts, scope));
}

/**
 * Convert compiled patterns to globs for Go's `GOPRIVATE`.
 *
 * The globs match at least every module that the patterns match, and often
 * more, because `*` in `GOPRIVATE` stops at `/`. A pattern that starts with `*`
 * becomes `*`, which makes every module private.
 *
 * @param {{ warnings: ReadonlyArray<{ index: number, code: string }> }} compiled
 * @returns {string[]}
 * @throws {Error} PurlError with code `E_PATTERNS_NOT_COMPILED`.
 */
export function toGoPrivateGlobs(compiled) {
  const globs = patternsForType(readCompiled(compiled), "golang").map((parts) => toGoPrivateGlob(parts[0]));
  return [...new Set(globs)].filter((glob) => glob !== undefined);
}
