import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parseStrictJson, assertJson, JSON_LIMITS } from '../src/json.js';
import { applyPatch, pointerTokens, equalJson } from '../src/patch.js';
import { validateInput, requestFor, patchPlan, hash, POLICY_HASH } from '../src/model.js';
import { CONFIG, id } from '../src/mock.js';
const example = JSON.parse(await readFile(new URL('../examples/patch.json', import.meta.url), 'utf8'));
const plain = value => JSON.parse(JSON.stringify(value));
const op = (op, path, value) => ({ op, path, value });
const applied = (document, operations, expected) => {
  const before = JSON.stringify(document), originalPatch = JSON.stringify(operations), result = applyPatch(document, operations);
  assert.equal(result.status, 'applied'); assert.deepEqual(result.document, expected);
  assert.equal(JSON.stringify(document), before); assert.equal(JSON.stringify(operations), originalPatch); return result;
};
const failed = (document, operations, code, operationIndex = 0) => {
  const before = JSON.stringify(document), result = applyPatch(document, operations);
  assert.deepEqual(result.error, { operationIndex, code }); assert.equal(result.status, 'failed');
  assert.equal(Object.hasOwn(result, 'document'), false); assert.equal(JSON.stringify(document), before); return result;
};
test('six operations compose, preserve the input and produce independent copy values', () => {
  applied(example.snapshots[0].document, example.operations, { items: ['blue', 'gold', 'red'], active: true, previous: ['red', 'blue'] });
  applied({ a: { x: 1 } }, [{ op: 'copy', from: '/a', path: '/b' }, op('replace', '/a/x', 2)], { a: { x: 2 }, b: { x: 1 } });
  applied({ a: [1, 2] }, [{ op: 'copy', from: '/a', path: '/a/-' }], { a: [1, 2, [1, 2]] });
});
test('array edits and move destinations use the post-removal index space', () => {
  applied(['a', 'b', 'c', 'd'], [{ op: 'move', from: '/1', path: '/3' }], ['a', 'c', 'd', 'b']);
  applied([1, 2, 3], [{ op: 'move', from: '/0', path: '/-' }], [2, 3, 1]);
  failed([1, 2], [{ op: 'move', from: '/0', path: '/2' }], 'array_index_out_of_bounds');
  applied([1, 3], [op('add', '/1', 2), op('replace', '/0', 0), { op: 'remove', path: '/2' }], [0, 2]);
  for (const path of ['/01', '/-1', '/1.0', '/+0', '/ 0', '/1e0', '/00', '/0\n']) failed([1], [op('add', path, 2)], 'invalid_array_index');
  failed([], [op('add', '/1', 2)], 'array_index_out_of_bounds');
  for (const action of ['remove', 'replace', 'test']) failed([1], [op(action, '/-', 2)], 'invalid_array_index');
  failed([1], [{ op: 'copy', from: '/-', path: '/0' }], 'invalid_array_index');
});
test('pointer escapes, empty keys, percent characters, Unicode and control keys stay exact', () => {
  const document = { '/': 9, '~1': 10, '': 11, 'a/b': 12, 'm~n': 13, '%20': 14, 'é': 15, 'é': 16, '\u0000': 17 };
  const paths = ['/~1', '/~01', '/', '/a~1b', '/m~0n', '/%20', '/é', '/é', '/\u0000'];
  applied(document, paths.map((path, index) => op('test', path, index + 9)), document);
  assert.deepEqual(pointerTokens('/~001/~01/~1'), ['~01', '~1', '/']);
  for (const pointer of ['#', '#/x', 'x', '/~', '/~2', '/~10~3', 1, null]) failed({}, [op('add', pointer, 1)], 'invalid_pointer');
  failed({}, [op('add', `/${'a'.repeat(1024)}`, 1)], 'invalid_pointer');
});
test('prototype-shaped keys are own data and inherited members never resolve', () => {
  const document = JSON.parse('{"__proto__":{"x":1},"constructor":{"prototype":{"safe":true}},"-":1}');
  const expected = JSON.parse('{"__proto__":{"x":2},"constructor":{"prototype":{"safe":true}},"-":2,"prototype":3}');
  applied(document, [op('replace', '/__proto__/x', 2), op('add', '/prototype', 3), op('replace', '/-', 2)], expected);
  applied({}, [op('add', '/__proto__', { safe: true })], JSON.parse('{"__proto__":{"safe":true}}'));
  for (const key of ['constructor', '__proto__', 'toString']) failed({}, [op('test', `/${key}`, 1)], 'missing_target');
  assert.equal(Object.prototype.x, undefined); assert.equal(Object.prototype.safe, undefined);
});
test('root null is a document; root add, replace, test, copy and move-to-root work', () => {
  applied(null, [], null); applied(null, [op('test', '', null)], null);
  applied(null, [op('add', '', { a: 1 })], { a: 1 }); applied(null, [op('replace', '', false)], false);
  applied({ a: 1 }, [{ op: 'copy', from: '', path: '/previous' }], { a: 1, previous: { a: 1 } });
  applied({ a: [1] }, [{ op: 'copy', from: '/a', path: '' }], [1]);
  applied({ a: null }, [{ op: 'move', from: '/a', path: '' }], null);
  applied(null, [{ op: 'move', from: '', path: '' }], null);
  failed(null, [{ op: 'remove', path: '' }], 'root_remove_unsupported');
  failed({ a: 1 }, [{ op: 'move', from: '', path: '/x' }], 'move_into_descendant');
});
test('identical move paths require existence; decoded ancestors cannot move into descendants', () => {
  applied({ a: [1] }, [{ op: 'move', from: '/a', path: '/a' }], { a: [1] });
  failed({}, [{ op: 'move', from: '/a', path: '/a' }], 'missing_target');
  failed({ 'a/b': { c: 1 } }, [{ op: 'move', from: '/a~1b', path: '/a~1b/c/d' }], 'move_into_descendant');
  applied({ a: 1, ab: {} }, [{ op: 'move', from: '/a', path: '/ab/c' }], { ab: { c: 1 } });
});
test('test equality ignores object order but preserves JSON types, array order and exact strings', () => {
  assert.equal(equalJson({ a: [null, true, 1], b: 2 }, { b: 2, a: [null, true, 1] }), true);
  for (const [left, right] of [[1, '1'], [0, false], [null, false], [[1, 2], [2, 1]], [{}, []], ['é', 'é'], [{ a: 1 }, { a: 1, b: null }]]) failed(left, [op('test', '', right)], 'test_failed');
  applied({ a: 1, b: 2 }, [op('test', '', { b: 2, a: 1 })], { a: 1, b: 2 });
});
test('first failure rolls back preceding edits; missing ancestors are never created', () => {
  failed({ a: 1 }, [op('replace', '/a', 2), op('test', '/a', 1), op('add', '/b', 3)], 'test_failed', 1);
  failed({}, [op('add', '/a/b', 1)], 'missing_target'); failed({ a: 1 }, [op('add', '/a/b', 1)], 'invalid_parent');
  failed({}, [op('replace', '/a', 1)], 'missing_target'); failed({}, [{ op: 'remove', path: '/a' }], 'missing_target');
});
test('malformed operations fail in sequence; unrelated members are ignored under outer bounds', () => {
  for (const operation of [null, [], {}, { op: 'merge', path: '' }, { op: 'ADD', path: '' }, { op: 'add', value: 1 }]) failed({}, [operation], 'invalid_operation');
  for (const action of ['add', 'replace', 'test']) failed({}, [{ op: action, path: '' }], 'missing_value');
  for (const action of ['copy', 'move']) failed({}, [{ op: action, path: '' }], 'missing_from');
  applied({}, [{ op: 'add', path: '/x', value: null, from: false, note: { anything: [1] } }], { x: null });
  applied({ a: 1 }, [{ op: 'remove', path: '/a', value: { ignored: 2 }, from: '#bad' }], {});
  assert.throws(() => applyPatch({}, Array(33).fill(op('test', '', {}))), /32/); assert.throws(() => applyPatch({}, {}), /array/);
});
test('growth is checked after every operation; over-budget intermediate values cannot be exported', () => {
  const full = Array(2047).fill(null); applied(full, [], full);
  failed(full, [op('add', '/-', null), { op: 'remove', path: '/0' }], 'resource_limit');
  const text = 'x'.repeat(32766); applied(text, [], text); failed({}, [op('add', '/a', text), { op: 'remove', path: '/a' }], 'resource_limit');
  let nested = null; for (let i = 0; i < 16; i++) nested = { a: nested };
  applied(nested, [], nested); failed(nested, [{ op: 'copy', from: '', path: '/extra' }], 'resource_limit');
  assert.throws(() => applyPatch({ a: nested }, []), /limits/); assert.throws(() => applyPatch(Array(2048).fill(null), []), /limits/);
  assert.throws(() => applyPatch('x'.repeat(32767), []), /limits/);
});
test('strict parser preserves decoded keys and supports integer boundaries and JSON string escapes', () => {
  const text = '{"__proto__":null,"constructor":{"a":1},"\\u0062":2,"s":"\\b\\f\\n\\r\\t\\/\\\\\\\"\\ud83d\\ude00","values":[-9007199254740991,9007199254740991,0,true,false,null]}';
  assert.deepEqual(plain(parseStrictJson(text)), JSON.parse(text)); assert.equal(Object.hasOwn(parseStrictJson(text), '__proto__'), true);
  assert.deepEqual(plain(parseStrictJson(' \t\r\n [1, 2] \n')), [1, 2]);
});
test('strict parser rejects duplicate decoded keys instead of keeping the last', () => {
  for (const text of ['{"a":1,"a":2}', '{"a":1,"\\u0061":2}', '{"x":{"op":"add","op":"remove"}}', '{"__proto__":1,"__proto__":2}', '{"a/b":1,"a\\/b":2}']) assert.throws(() => parseStrictJson(text), /Invalid bounded JSON/);
});
test('strict parser rejects rounded number tokens, negative zero, fractions and exponents', () => {
  for (const text of ['9007199254740992', '-9007199254740992', '9007199254740993', '1.0000000000000001', '1.0', '1e0', '1E+2', '-0', '-0.0', '01', '-01', '+1', '.1', '1.', 'NaN', 'Infinity']) assert.throws(() => parseStrictJson(text), /Invalid bounded JSON/);
});
test('strict parser rejects malformed structure, escapes, lone surrogates and trailing content', () => {
  for (const text of ['', ' ', '[1,]', '{"a":1,}', '{a:1}', '{"a" 1}', '[1 2]', '[truefalse]', 'nullx', '{}{}', '"unterminated', '"\\x20"', '"\\u00xz"', '"\\ud800"', '"\\udc00"', '"a\nb"', '\ufeff{}', 'true // note']) assert.throws(() => parseStrictJson(text));
});
test('parser bounds and programmatic JSON checks reject non-data objects', () => {
  assert.throws(() => parseStrictJson('['.repeat(25) + '0' + ']'.repeat(25)), /limits/);
  assert.throws(() => parseStrictJson('[' + '0,'.repeat(16384) + '0]'), /limits/);
  assert.throws(() => parseStrictJson(' '.repeat(JSON_LIMITS.bytes + 1)), /limits/);
  const cycle = {}; cycle.a = cycle;
  const getter = {}; Object.defineProperty(getter, 'a', { get() { throw new Error('Do not execute'); }, enumerable: true });
  const extras = []; extras.note = 1;
  for (const value of [undefined, NaN, 1.2, -0, 9007199254740992, 1n, () => {}, new Date(), cycle, getter, extras, Array(1), { [Symbol('x')]: 1 }, { a: '\ud800' }]) assert.throws(() => assertJson(value));
});
test('model binds selected baseline hashes; Unknown and missing answers withhold patch execution', () => {
  const input = validateInput(example), request = requestFor(input, CONFIG, 'baseline', id(1));
  assert.equal(request.options.length, 3); assert.equal(request.data.snapshot_hashes['snapshot-a'], hash(input.snapshots[0].document));
  assert.equal(request.data.operations_hash, hash(input.operations)); assert.equal(request.data.policy_hash, POLICY_HASH);
  assert.equal(patchPlan(input, 'snapshot-a').status, 'complete'); assert.equal(patchPlan(input, 'snapshot-b').status, 'failed');
  for (const choice of [null, 'unknown']) assert.equal(patchPlan(input, choice).analysis, null);
  assert.throws(() => patchPlan(input, 'not-retained')); assert.throws(() => requestFor(input, CONFIG, 'other', id(1)));
});
test('model rejects ambiguous buttons, missing documents, repeated IDs and invalid metadata', () => {
  for (const mutate of [x => { x.snapshots[1].id = x.snapshots[0].id; }, x => { x.snapshots[1].label = x.snapshots[0].label.toLowerCase(); }, x => { x.snapshots[0].label = 'uNkNoWn'; }, x => { x.snapshots[0].id = 'unknown'; }, x => { delete x.snapshots[0].document; }, x => { x.extra = 1; }, x => { x.snapshots = []; }, x => { x.title = 'bad\n'; }]) {
    const input = structuredClone(example); mutate(input); assert.throws(() => validateInput(input));
  }
});

// Independent oracle: rebuild ancestors immutably, without production pointer or mutation helpers.
function reference(document, operations) {
  const decode = pointer => {
    if (typeof pointer !== 'string' || (pointer && pointer[0] !== '/')) throw new Error('pointer');
    if (!pointer) return [];
    return pointer.slice(1).split('/').map(part => {
      let result = '';
      for (let i = 0; i < part.length; i++) {
        if (part[i] !== '~') result += part[i];
        else { const code = part[++i]; if (code !== '0' && code !== '1') throw new Error('escape'); result += code === '0' ? '~' : '/'; }
      }
      return result;
    });
  };
  const position = (node, key, insert = false) => {
    if (!Array.isArray(node)) { if (node === null || typeof node !== 'object') throw new Error('parent'); return key; }
    if (insert && key === '-') return node.length;
    if (!key || key.length > 1 && key[0] === '0' || [...key].some(character => character < '0' || character > '9')) throw new Error('index');
    const number = Number(key); if (!Number.isSafeInteger(number) || number >= node.length + (insert ? 1 : 0)) throw new Error('range'); return number;
  };
  const lookup = (node, path) => {
    if (!path.length) return node;
    const key = position(node, path[0]); if (!Object.hasOwn(node, key)) throw new Error('missing'); return lookup(node[key], path.slice(1));
  };
  const edit = (node, path, action, value) => {
    if (!path.length) { if (action === 'remove') throw new Error('root remove'); return plain(value); }
    const last = path.length === 1, key = position(node, path[0], last && action === 'add');
    if ((!last || action !== 'add') && !Object.hasOwn(node, key)) throw new Error('missing');
    const next = last ? value : edit(node[key], path.slice(1), action, value);
    if (Array.isArray(node)) return last && action === 'add' ? [...node.slice(0, key), plain(next), ...node.slice(key)] : last && action === 'remove' ? node.filter((_, index) => index !== key) : node.map((item, index) => index === key ? plain(next) : item);
    const entries = Object.entries(node).filter(([name]) => name !== key);
    if (!last || action !== 'remove') entries.push([key, plain(next)]);
    return Object.fromEntries(entries);
  };
  const ordered = value => Array.isArray(value) ? value.map(ordered) : value !== null && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, ordered(value[key])])) : value;
  let current = plain(document);
  for (let index = 0; index < operations.length; index++) {
    try {
      const operation = operations[index], path = decode(operation.path);
      if (operation.op === 'test') { if (JSON.stringify(ordered(lookup(current, path))) !== JSON.stringify(ordered(operation.value))) throw new Error('test'); }
      else if (operation.op === 'move' || operation.op === 'copy') {
        const from = decode(operation.from), value = plain(lookup(current, from));
        if (operation.op === 'move') {
          if (path.length > from.length && from.every((key, i) => path[i] === key)) throw new Error('descendant');
          if (JSON.stringify(path) === JSON.stringify(from)) continue;
          current = edit(current, from, 'remove');
        }
        current = edit(current, path, 'add', value);
      } else current = edit(current, path, operation.op, operation.value);
    } catch { return { status: 'failed', index }; }
  }
  return { status: 'applied', document: current };
}
test('independent immutable interpreter agrees on 1,000 deterministic mixed patch sequences', () => {
  let seed = 69026901;
  const random = length => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % length; };
  const paths = ['', '/items', '/items/0', '/items/1', '/items/2', '/items/3', '/items/-', '/nested', '/nested/a', '/other', '/other/0', '/missing', '/a~1b', '/~01', '/__proto__', '/constructor'];
  const values = [null, true, false, 0, 1, 2, '1', ['x', 'y'], { a: 1 }, { b: 2, a: 1 }];
  for (let run = 0; run < 1000; run++) {
    const document = { items: [0, 1, 2], nested: { a: 1 }, other: [], 'a/b': 3, '~1': 4 }, operations = [];
    for (let i = 0, length = 1 + random(6); i < length; i++) {
      const action = ['add', 'remove', 'replace', 'move', 'copy', 'test'][random(6)], operation = { op: action, path: paths[random(paths.length)] };
      if (action === 'move' || action === 'copy') operation.from = paths[random(paths.length)];
      else if (action !== 'remove') operation.value = values[random(values.length)];
      operations.push(operation);
    }
    const expected = reference(document, operations), actual = applyPatch(document, operations);
    assert.equal(actual.status, expected.status, JSON.stringify(operations));
    if (expected.status === 'applied') assert.deepEqual(actual.document, expected.document);
    else { assert.equal(actual.error.operationIndex, expected.index); assert.equal(Object.hasOwn(actual, 'document'), false); }
  }
});
