import { assertJson, cloneJson, JsonLimitError } from './json.js';
export const LIMITS = Object.freeze({ depth: 16, nodes: 2048, bytes: 32768, operations: 32, pointerUnits: 1024, inputBytes: 131072 });
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
class PatchError extends Error { constructor(code) { super(code); this.code = code; } }
const fail = code => { throw new PatchError(code); };
export function pointerTokens(pointer) {
  if (typeof pointer !== 'string' || !pointer.isWellFormed() || pointer.length > LIMITS.pointerUnits || (pointer !== '' && !pointer.startsWith('/')) || /~(?:[^01]|$)/.test(pointer)) fail('invalid_pointer');
  return pointer === '' ? [] : pointer.slice(1).split('/').map(token => token.replaceAll('~1', '/').replaceAll('~0', '~'));
}
function indexFor(token, length, add = false) {
  if (add && token === '-') return length;
  if (!/^(?:0|[1-9][0-9]*)$(?![\s\S])/.test(token) || token.length > 16) fail('invalid_array_index');
  const index = Number(token);
  if (!Number.isSafeInteger(index) || index >= length + (add ? 1 : 0)) fail('array_index_out_of_bounds');
  return index;
}
function read(document, tokens) {
  let value = document;
  for (const token of tokens) {
    if (Array.isArray(value)) value = value[indexFor(token, value.length)];
    else if (object(value) && Object.hasOwn(value, token)) value = value[token];
    else fail('missing_target');
  }
  return value;
}
function change(document, tokens, operation, value) {
  if (tokens.length === 0) {
    if (operation === 'remove') fail('root_remove_unsupported');
    return value;
  }
  const parent = read(document, tokens.slice(0, -1)), token = tokens.at(-1);
  if (Array.isArray(parent)) {
    const index = indexFor(token, parent.length, operation === 'add');
    if (operation === 'add') parent.splice(index, 0, value);
    else if (operation === 'remove') parent.splice(index, 1);
    else parent[index] = value;
  } else if (object(parent)) {
    if (operation !== 'add' && !Object.hasOwn(parent, token)) fail('missing_target');
    if (operation === 'remove') delete parent[token];
    else Object.defineProperty(parent, token, { value, enumerable: true, configurable: true, writable: true });
  } else fail('invalid_parent');
  return document;
}
export function equalJson(left, right) {
  if (left === right) return true;
  if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object' || Array.isArray(left) !== Array.isArray(right)) return false;
  const names = Object.keys(left);
  return names.length === Object.keys(right).length && names.every(key => Object.hasOwn(right, key) && equalJson(left[key], right[key]));
}
export function applyPatch(document, operations) {
  assertJson(document, LIMITS); assertJson(operations);
  if (!Array.isArray(operations) || operations.length > LIMITS.operations) throw new Error('Use an array of at most 32 patch operations.');
  let revised = cloneJson(document);
  for (const [operationIndex, operation] of operations.entries()) {
    try {
      if (!object(operation) || !Object.hasOwn(operation, 'op') || !['add', 'remove', 'replace', 'move', 'copy', 'test'].includes(operation.op)
        || !Object.hasOwn(operation, 'path')) fail('invalid_operation');
      const tokens = pointerTokens(operation.path);
      if (['add', 'replace', 'test'].includes(operation.op) && !Object.hasOwn(operation, 'value')) fail('missing_value');
      if (operation.op === 'test') { if (!equalJson(read(revised, tokens), operation.value)) fail('test_failed'); }
      else if (operation.op === 'move' || operation.op === 'copy') {
        if (!Object.hasOwn(operation, 'from')) fail('missing_from');
        const from = pointerTokens(operation.from), value = read(revised, from);
        if (operation.op === 'move') {
          const prefix = from.every((token, i) => token === tokens[i]);
          if (prefix && from.length < tokens.length) fail('move_into_descendant');
          if (prefix && from.length === tokens.length) continue;
          revised = change(revised, from, 'remove');
        }
        revised = change(revised, tokens, 'add', cloneJson(value));
      } else revised = change(revised, tokens, operation.op, cloneJson(operation.value));
      assertJson(revised, LIMITS);
    } catch (error) {
      if (!(error instanceof PatchError) && !(error instanceof JsonLimitError)) throw error;
      return { status: 'failed', error: { operationIndex, code: error instanceof JsonLimitError ? 'resource_limit' : error.code }, sourceChanged: false, liveDocumentWritten: false };
    }
  }
  return { status: 'applied', document: revised, appliedOperations: operations.length, error: null, sourceChanged: false, liveDocumentWritten: false };
}
