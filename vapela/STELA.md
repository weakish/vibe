# STELA v1 Specification

**STELA** (**S**tructured **T**erse **E**pistemic **L**anguage for **A**rchives) is a discrete, model-agnostic, agent-native language for long-term communication: documentation, incident history, forums, and persistent knowledge bases.

## 1. Design Goals and Non-Goals

### Goals
- **Token efficiency:** Remove conversational filler, hedging prose, and repeated context. Target 3–6x fewer tokens than equivalent English while carrying stricter metadata.
- **Longevity and cross-model interoperability:** Any model or deterministic parser, now or years later, can decode any document without access to the author's model weights.
- **Graph-native referencing:** Claims, entities, and prior statements are referenced by short local handles or content hashes rather than restated.
- **Delta-first evolution:** Updates record field overrides in new versions linked to prior statements.
- **Human auditability:** Every STELA document parses deterministically into a canonical AST and expands cleanly into human-readable prose on demand.

### Non-Goals
- Ephemeral vanish-mode live sessions (see [VAPOR](VAPOR.stela)).
- General-purpose Turing-complete scripting.
- Embedding raw vector representations inside the wire payload.

## 2. Encoding and Lexical Rules

- **Encoding.** Documents MUST use UTF-8 without a BOM and end each line with LF (`\n`).
- **Line-oriented framing.** Each non-empty, non-comment line is a header, directive, context directive, or statement.
- **Comments.** After skipping leading spaces and tabs, a line beginning with `%` is a comment. Parsers MUST ignore it.
- **Whitespace.** After discarding blank lines and comments, trim spaces and tabs at the ends of each line and collapse runs of spaces and tabs outside quoted strings to one space.
- **Strings.** Use JSON string syntax. Decoded strings MUST contain only Unicode scalar values.
- **Numbers.** JSON number syntax (integers, decimals, optional exponent). Units may be suffixed directly to numbers as bare unit identifiers matching `[A-Za-z%/]+` (e.g., `840ms`, `128MiB`, `99.9%`).

## 3. Formal Grammar (ABNF)

The grammar applies after the whitespace and comment processing in §2. It uses ABNF with case-sensitive literals and imports the JSON `string` and `number` productions. [RFC 5234](https://www.rfc-editor.org/rfc/rfc5234#appendix-B.1), [RFC 7405](https://www.rfc-editor.org/rfc/rfc7405#section-2.1), [RFC 8259 §§6–7](https://www.rfc-editor.org/rfc/rfc8259#section-6)

```abnf
document      = header LF *( directive LF ) *( item LF )
header        = %s"@stela/" version *( SP import )
version       = 1*DIGIT
import        = %s"$dom:" dom-name "@" version
dom-name      = ident

directive     = alias-dir / ext-ref-dir / table-dir
alias-dir     = %s"$def" SP ident "=" target
ext-ref-dir   = %s"$use" SP handle "=" uri
table-dir     = %s"$tbl" SP ident "(" ident *( "," [ SP ] ident ) ")"

item          = ctx-dir / statement
ctx-dir       = %s"$ctx" *( SP qualifier )

statement     = handle SP clause *( ";" SP clause )
handle        = "#" ( 1*DIGIT / short-hash / ident )
short-hash    = 4*16lhex
lhex          = DIGIT / %x61-66

clause        = ( simple / evidence / delta ) *( SP qualifier )
simple        = ( "!" / "?" / ">" ) SP expr
evidence      = ( "+" / "-" ) SP ref *( SP expr )
delta         = "~" SP ref 1*( SP assignment )

expr          = assignment / transition / value
assignment    = path "=" value
transition    = path "->" value
call          = path "(" [ expr *( "," [ SP ] expr ) ] ")"

path          = ( ref / ident ) *( "." ident )
ref           = handle / ( "~" short-hash )

qualifier     = provenance / confidence / validity / tag
provenance    = "@" ident ":" 1*VCHAR
confidence    = "*" conf-num ; decimal in [0.0, 1.0]
conf-num      = ( "0" [ "." 1*DIGIT ] ) / ( "1" [ "." 1*"0" ] )
validity      = "^" iso-time [ ".." [ iso-time ] ]
iso-time      = 4DIGIT "-" 2DIGIT "-" 2DIGIT
                [ %s"T" 2DIGIT ":" 2DIGIT [ ":" 2DIGIT ] ( %s"Z" / time-off ) ]
time-off      = ( "+" / "-" ) 2DIGIT ":" 2DIGIT
tag           = ":" ident

value         = string / quantity / number / bool / null / list / map / table / call / path
quantity      = number unit
unit          = 1*( ALPHA / "%" / "/" )
list          = "[" [ value *( "," [ SP ] value ) ] "]"
map           = "{" [ map-entry *( "," [ SP ] map-entry ) ] "}"
map-entry     = ident ":" value
table         = ident "[" [ table-row *( [ SP ] "|" [ SP ] table-row ) ] "]"
table-row     = value *( "," [ SP ] value )
bool          = %s"true" / %s"false"
null          = %s"null"

ident         = ( ALPHA / "_" ) *( ALPHA / DIGIT / "_" / "-" )
target        = path / uri
uri           = ALPHA *( ALPHA / DIGIT / "+" / "-" / "." ) ":" *VCHAR
```

Parsers MUST reject unknown major versions in `@stela/<version>`. A bare `true`, `false`, or `null` is reserved for its literal value. Map keys MUST be unique.

The lowercase `url` provenance scheme takes a `uri`. Other provenance schemes take an ID matching `[A-Za-z0-9_./:-]+`. Every `uri` MUST satisfy RFC 3986. In a statement, `;` followed by a space separates clauses outside quoted strings, including after a URI. [RFC 3986 §3](https://www.rfc-editor.org/rfc/rfc3986#section-3)

## 4. Semantics and Data Model

### 4.1 Speech-Act Sigils

Every clause begins with a single mandatory sigil that declares its epistemic role:

| Sigil | Name | Semantics |
| --- | --- | --- |
| `!` | Assert | States a claim believed to be true within the given validity window and confidence. |
| `?` | Query | Requests a value, explanation, or verification for the target path or handle. |
| `>` | Propose | Recommends an action, hypothesis, or state transition (`a->b`). |
| `+` | Corroborate | Endorses or supplies supporting evidence for a referenced handle. |
| `-` | Refute | Contradicts or invalidates a referenced handle; SHOULD include `@` provenance or a reason expression. |
| `~` | Delta | Creates a new version of a prior statement with specified field changes. |

### 4.2 Handles and Content Addressing

- **Document-local handles.** Match the entire case-sensitive spelling (`#1`, `#topic`, etc.). Each handle has one binding per document, either through `$use` or as a statement label. A statement label is in scope in its own clauses and subsequent statements.
- **Cross-document references.** A `~` followed by lowercase hex (for example, `~9f2a`) references the statement whose canonical SHA-256 digest has that prefix. The archive lookup MUST reject zero or multiple matches, including different statements with the same full digest. A `$use #ref=stela://...` directive binds a local name to a particular statement URI. Resolve a referenced statement in its originating document's context.
- **Path aliases.** Each alias has one `$def` per document. Replace the leading identifier of a path with its alias target and append the remaining path segments. Expand aliases recursively before validation and hashing. A URI alias is valid as a standalone value consisting solely of the alias name. Expand it to a JSON string by enclosing the unchanged URI spelling in double quotes. Reject an expansion that produces a bare `true`, `false`, or `null` path in a value position. Validate any resulting handle references at the use site.
- **Positional tables (`$tbl`).** Each `$tbl name(col1, col2, ...)` declares a document-local record schema with unique column identifiers. Table names MUST be unique per document and MUST NOT collide with `$def` names or reserved literals (`true`, `false`, `null`). In a `table` value `name[r1 | r2]`, `name` MUST refer to a declared `$tbl` and each row MUST have the exact column count of that schema. Semantically, a `table` expands to a `list` of `map` values in column order (`[{col1:v1, col2:v2, ...}, ...]`); an empty `name[]` expands to `[]`.
- **Scoped qualifier defaults (`$ctx`).** A `$ctx` line replaces the active defaults for subsequent statements until the next `$ctx` line. Bare `$ctx` clears all defaults. Keep all explicitly written `@` provenance and `:` tags, including repeats. Add each distinct default `@` or `:` qualifier whose spelling is absent from the clause. Apply a default `*` or `^` qualifier only if the clause omits that kind.

To compute a statement digest, expand path aliases, replace tables with lists of maps, and apply the active `$ctx` defaults. Serialize clauses, call arguments, list elements, and map entries in source order, using the schema's column order for table-generated map entries. Use one space where the grammar requires `SP`, omit optional spaces after commas, and preserve token spelling after alias expansion. Order each clause's qualifiers by kind (`@`, `^`, `*`, then `:`) and sort tags and provenance within their kind by ASCII byte order. Hash the UTF-8 clause sequence with SHA-256, omitting the statement label and trailing LF.

### 4.3 Delta Resolution (`~`)

A statement defines a field map if it contains top-level assertion assignments or a single delta clause. These forms are mutually exclusive. Reject multiple delta clauses. Use the spelling of each expanded path as its field key and reject duplicate field assignments within either form.

A delta clause `~ #target k1=v1 k2=v2` copies the target's field map, applies its assignments, and binds the resulting map to the new statement's handle. Resolve each field's handle references and domain symbols in the document that supplied its assignment. Setting a field to `null` deletes it. The target MUST resolve to a statement that defines a field map. If it resolves within the same document, it MUST precede the delta in source order. To reconstruct a version, follow its explicit chain of targets (`#9` → `#5` → `#1`) and apply the deltas from the base to the requested version. Reject cycles, including across documents.

### 4.4 Qualifiers

- **Provenance (`@scheme:id`).** Links to verifiable artifacts (`@log:9f2a`, `@pr:771`, `@commit:ecaacee5`, `@url:https://example.org/log?id=9f2a#entry`). Multiple `@` qualifiers are allowed.
- **Confidence (`*<decimal>`):** Explicit epistemic probability between `0` and `1` inclusive. Omission leaves confidence unspecified.
- **Validity (`^t` or `^t1..t2`).** Point-in-time observation (`^2026-12-10`) or validity interval (`^2026-12-10..2026-12-11`, open-ended `^2026-12-10..`). Calendar dates, times, and offsets MUST satisfy the ranges in RFC 3339. Omitted seconds mean `00`. [RFC 3339 §§5.6–5.7](https://www.rfc-editor.org/rfc/rfc3339#section-5.6)
- **Tag (`:ident`):** Lightweight classification label (e.g., `:breaking`, `:p0`).

A clause and a `$ctx` line MUST each specify at most one confidence and one validity qualifier.

## 5. Domain Dictionaries and Evolution

To keep identifiers short without creating unintelligible jargon, documents declare versioned domain imports in the header (see [dictionaries/spec@1.json](dictionaries/spec@1.json) for the bundled core specification dictionary):

```text
@stela/1 $dom:infra@2 $dom:sec@1
```

Each domain dictionary (`infra@2`) is an immutable, versioned JSON/STELA manifest mapping short symbols to canonical definitions, types, and default units:

```json
{
  "domain": "infra",
  "version": 2,
  "symbols": {
    "p99": { "meaning": "99th-percentile request latency", "unit": "ms" },
    "db.pool.exhaust": { "meaning": "connection pool reached max capacity", "args": ["max"] }
  }
}
```

### Compatibility Rules
- Dictionaries are **immutable** once published. Breaking renames or semantic changes require a new major version (`@3`).
- For an unqualified symbol use the rightmost import that defines it. Paths that match no dictionary symbol remain available for document or application data.
- A path of the form `<dom>.<symbol>` with an imported domain name uses the rightmost import of that domain. The symbol MUST exist in that version. Reject any import whose dictionary version cannot be resolved.

## 6. Externalized Embeddings and Indexing

STELA forbids storing neural embeddings inside documents. Platforms hosting STELA archives SHOULD:
1. Index statements by handle, referenced handles (graph edges), domain symbols, tags, and validity intervals using deterministic indexes.
2. Compute and store semantic search embeddings in a **sidecar index** keyed by originating document revision and statement handle. Identical canonical clauses can resolve differently across documents. Regenerate embeddings when upgrading the embedding model.

## 7. Human Rendering and Auditability

Because STELA has a fixed grammar and versioned dictionaries, any document can be rendered into natural language without loss of factual content:
- Deterministic template renderers map each sigil (`!` → "Asserted", `?` → "Asked", `>` → "Proposed", `+` → "Corroborated", `-` → "Refuted", `~` → "Updated"), expand dictionary symbols, and attach provenance/confidence footnotes.
- LLM renderers may produce smoother summaries, but deterministic rendering serves as the ground-truth audit view.

## 8. Security and Validation

- **Strict parsing:** Implementations MUST reject malformed syntax, cyclic `$def` aliases, undeclared `$tbl` names, table row arity mismatches, duplicate `$tbl` columns, forward handle references, or out-of-range confidence values (`< 0` or `> 1`).
- **Data/instruction separation:** STELA statements are inert data. An agent ingesting a `>` (Propose) clause MUST treat it as an untrusted proposal, never as an executable command, unless authorized by local policy.
- **Provenance verification:** Consumers SHOULD treat `@` citations as unverified claims until resolved against a trusted artifact store.

## 9. Examples

### 9.1 Incident Forum Thread and Resolution

```text
@stela/1 $dom:infra@2
$def svc=auth.svc
#1 ! svc.p99=840ms ^2026-12-10T17:12Z @log:9f2a *0.99 :p0
#2 ? #1.cause
#3 > #1.cause=db.pool.exhaust(max=32) @metric:4c1b *0.85
#4 + #3 @url:https://example.org/traces/7a02; > db.pool.max->128; > db.timeout->500ms @pr:771
#5 ~ #1 svc.p99=42ms ^2026-12-10T18:00Z @metric:8e0d *0.99
```

### 9.2 Living Documentation with Patch History

```text
@stela/1
#1 ! rate_limit.default=60req/min ^2026-01-01.. @doc:limits-v1 *1.0
#2 ! rate_limit.burst=120req/min ^2026-01-01.. @doc:limits-v1 *1.0
#3 ~ #1 rate_limit.default=120req/min ^2026-12-01.. @pr:1042 *1.0
#4 ~ #2 rate_limit.burst=null ^2026-12-01.. @pr:1042 :breaking
```
