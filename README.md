# JSON Patch baseline selection with PingRoom

Apply an authored JSON Patch to the retained document it was intended for. PingRoom asks the document owner to identify one of up to three snapshots. The starter applies the operations to a clone and returns either the revised JSON or the first failure, with no partial revised document.

Use this between a document exporter and a local change preview. It does not write to a live document, send HTTP PATCH requests or deploy anything.

## Try it offline

Choose **Use this template**, clone your copy and use Node.js 22 or newer:

```sh
npm ci
npm test
npm run demo
```

The demo covers a successful patch, a failed precondition on another baseline, and Unknown. Tests and demos use published `@pingroom/sdk` **0.9.0** with local mock transports. After installation they need no credentials or network and send no live pings. Dependencies are pinned in the lockfile; `.npmrc` requests a 14-day release age where npm supports it.

## Prepare retained snapshots and operations

```sh
cp examples/patch.json patch.json
cp config.example.json config.json
npm run preview
```

`patch.json` has exactly these fields:

| Field | Contract |
| --- | --- |
| `patchId` | 1–40 characters: lowercase letter first, then lowercase letters, digits, `_` or `-`. |
| `title`, `context` | Nonempty trimmed single lines, at most 40 and 60 UTF-16 units. |
| `snapshots` | One to three objects with exactly `id`, `label`, `reference`, `document`. IDs follow the `patchId` rule, are unique and cannot be `unknown`. Labels are at most 30 units, unique ignoring case, and cannot be Unknown in any case. References are at most 40 units. |
| `operations` | An ordered array of zero to 32 JSON Patch operations. |

Labels and references are nonempty trimmed single lines. Metadata rejects control and formatting characters. Each reference should identify a retained export the owner can consult. Supply its exact JSON value as `document`; null, arrays and scalars are supported. References are descriptive; the starter never fetches them.

The Question includes each snapshot's ID, label, reference and 12-character SHA-256 prefix. Full canonical JSON hashes accompany the request. Shorten metadata if the Question exceeds 500 UTF-16 units. Input documents and operations stay local; metadata, owner UUID and input/snapshot/operation/policy hashes go to PingRoom. Keep private document content out of metadata. Hashes do not make guessable data confidential. Preview and local reports contain the full input.

## Supported patch subset

Operations follow [RFC 6902](https://www.rfc-editor.org/rfc/rfc6902) and string-form [JSON Pointer](https://www.rfc-editor.org/rfc/rfc6901), subject to these explicit bounds:

- All six operations are supported: `add`, `remove`, `replace`, `move`, `copy`, `test`. Undefined operation members are ignored semantically, but their values still count toward input limits. Missing or invalid required members, unrecognized operation names and invalid paths produce a diagnostic at their operation index.
- `~1` decodes to `/`, then `~0` to `~`; `~01` therefore names `~1`. Keys remain exact, including empty keys, Unicode, `__proto__` and `constructor`. URI fragments such as `#/x` are unsupported.
- Array indices have no leading zeros. `-` appends only at an add destination, including copy/move destinations. Move resolves its destination after removal; moving into a descendant fails. A move to itself still requires an existing source. Copy creates independent values.
- Empty pointer `""` addresses the root, including a null document. Root add, replace, test, copy and move-to-root work. Root removal is explicitly unsupported.
- Test compares JSON types and values without coercion. Object member order is irrelevant; array order and string contents are exact.

Raw input uses a strict parser that rejects duplicate decoded keys, malformed JSON, invalid UTF-8 and lone Unicode surrogates. Numeric tokens must be decimal integers from **−9007199254740991 to 9007199254740991**. Fractions, exponent notation, leading zeros and negative zero are rejected, even when they could represent an integer. This is a bounded implementation, not complete support for every JSON number accepted by the RFCs.

Each snapshot and intermediate revised document is limited to depth 16, 2,048 values and 32 KiB of compact JSON. Root depth is zero; containers count as values. Pointers are at most 1,024 UTF-16 units. The whole input is limited to depth 24, 16,384 values and 128 KiB; the raw file must also fit 128 KiB. Growth is checked after each operation, so a later removal cannot rescue an oversized intermediate result.

## Connect and identify the baseline

Install [PingRoom](https://pingroom.io/i), then run:

```sh
npm run connect
npm run inspect
```

Approve pairing and grant a standard private room containing the document owner, with room-list and Question create/read permissions. Verify the person in the app, then put their exact member UUID and a label in `config.json`. Names alone do not establish identity.

Alternatively, copy `.env.example` to `.env` and set **both** `PINGROOM_TOKEN` and `PINGROOM_ROOM` for an existing granted connection. Blank or partial pairs cannot borrow values from another credential source.

```sh
npm run preview
npm start
# After the owner answers:
npm start
npm run report
npm run export
```

Each invocation creates at most one direct, 15-minute Question or reads the original once. The owner selects the retained baseline or Unknown. Missing, Unknown, expired, cancelled, invalid or misattributed answers withhold evaluation and export. There is no background polling or replacement Question.

## Consume the result

`status`, `report` and `export` use local state without credentials. `report` writes private `.patch/report.json`, including incomplete evidence. After a verified baseline choice, `export` writes `.patch/result.json` with the original input, hashes, attributed answer and analysis.

On success, outer `status` is `complete`, `analysis.status` is `applied`, and `analysis.document` is the revised value. On failure, both statuses are `failed`; `analysis.error` contains zero-based `operationIndex` and `code`, and **`analysis.document` is absent**. The original snapshots remain unchanged. A failed patch is an exportable diagnostic, not an applied result.

Run/export exit codes: `0` applied result; `1` invalid setup/evidence or refused export; `2` failed patch or incomplete/Unknown/failed answer; `3` ready/pending/interrupted; `4` uncertain creation. Local status/report return 0 even for incomplete or failed states; inspect their JSON.

## Adapt and resume

`applyPatch(document, operations)` in `src/patch.js` is the pure interpreter. `parseStrictJson(text)` in `src/json.js` validates raw number tokens and rejects duplicate keys. Parse raw exports with it before calling the interpreter; once another parser has rounded numbers or erased duplicate keys, that information is lost. `patchPlan(input, choice)` adds baseline selection states. Pure calls bypass the human workflow; CLI export requires the owner's verified answer. Feed only successful revised documents to your preview or downstream integration. Supply your own adapter for live writes or deployment.

Keep `patch.json`, config, credentials, `.patch/` and `.pingroom/` private on persistent storage; Git ignores them. Writes use a local lock and atomic replacement with a 1 MiB output limit. Changed input, owner, room or credentials cannot reuse a session. Refused exports preserve older files; consume output only after the expected successful export and hash checks.

A lost creation response leaves `create_unknown` without automatic resend:

```sh
npm run status
npm run find-id
npm run recover -- EXACT-QUESTION-UUID
```

Recover only the original Question; an empty bounded search does not prove creation failed. Resolve or revoke uncertain/expired pairing in Connected Agents before archiving its pending record. Remove a stale `.lock` only after confirming its process stopped. Run commands serially and retain the original input while resolving uncertainty.

Tests cover all six operations, strict parsing, resource bounds, an independent immutable interpreter, recovery, provenance, pairing and real CLI subprocesses. GitHub Actions checks Node.js 22 and 24. Live phone delivery is not tested. MIT licensed.
