import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, cp, symlink, writeFile, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const source = fileURLToPath(new URL('..', import.meta.url));
const preload = String.raw`
import { existsSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
const store = process.env.PROBE_STORE;
const questions = existsSync(store) ? JSON.parse(readFileSync(store, 'utf8')) : [];
const save = () => writeFileSync(store, JSON.stringify(questions));
globalThis.fetch = async (raw, init) => {
  if (process.env.PROBE_OFFLINE === 'yes') throw new Error('Unexpected network operation');
  const url = new URL(raw), path = url.pathname;
  if (url.origin !== 'https://api.pingroom.io') throw new Error('Unexpected mock origin');
  appendFileSync(process.env.PROBE_LOG, JSON.stringify({method:init.method,path}) + '\n');
  const participant = '11111111-1111-4111-8111-111111111111';
  if (init.method === 'GET' && path === '/api/agent/rooms') return Response.json([
    {invite_code:'DEMO12345678',type:'standard',is_public:false,members:[{user_id:participant}]}
  ]);
  if (init.method === 'POST' && path === '/api/agent/rooms/DEMO12345678/questions') {
    const body = JSON.parse(init.body), now = new Date().toISOString();
    const question = {id:'01990000-0000-7000-8000-' + String(questions.length+1).padStart(12,'0'),
      kind:'question',is_handoff:false,prompt:body.prompt,context:body.context,
      options:body.options.map(({value,label})=>({value,label,primary:false,destructive:false})),
      text_input:null,responder_scope:'direct',target_user_id:participant,resolution_policy:'first',
      state:'pending',results:null,answer:null,expires_at:new Date(Date.parse(now)+900000).toISOString(),
      resolved_at:null,correlation_id:body.correlation_id,reply_to:null,data:body.data,created_at:now,
      room_code:'DEMO12345678',room:{code:'DEMO12345678'},asker:{type:'agent',id:'33333333-3333-4333-8333-333333333333'}};
    questions.push(question); save();
    if(process.env.PROBE_LOST === 'yes') throw new Error('Lost response after POST');
    return Response.json(question,{status:201});
  }
  if (init.method === 'GET' && path === '/api/agent/questions') return Response.json({questions});
  const q = questions.find(q=>path === '/api/agent/questions/' + q.id);
  if (init.method === 'GET' && q) {
    const value = process.env.PROBE_ANSWER;
    if (value && q.state === 'pending') {
      q.state='answered';q.resolved_at=new Date().toISOString();
      q.answer={value,label:q.options.find(option=>option.value===value)?.label,text:null,responder:{id:process.env.PROBE_BAD_ATTR==='yes'?'22222222-2222-4222-8222-222222222222':participant},answered_at:q.resolved_at};save();
    }
    if(process.env.PROBE_CANCEL==='yes'){q.state='cancelled';q.resolved_at=new Date().toISOString();q.answer=null;save();}
    return Response.json(q);
  }
  throw new Error('Unexpected mock request');
};
`;

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(),'patch-cli-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  await cp(join(source,'src'),join(directory,'src'),{recursive:true});
  await cp(join(source,'package.json'),join(directory,'package.json'));
  await cp(join(source,'config.example.json'),join(directory,'config.json'));
  const input=JSON.parse(await readFile(join(source,'examples/patch.json'),'utf8'));
  await writeFile(join(directory,'patch.json'),JSON.stringify(input));
  await symlink(join(source,'node_modules'),join(directory,'node_modules'));
  await writeFile(join(directory,'preload.mjs'),preload);
  return directory;
}
function cli(directory,command='run',{answer='',lost=false,offline=false,argument,envOverride={}}={}) {
  const env={...process.env,PINGROOM_TOKEN:'offline-fixture-token',PINGROOM_ROOM:'DEMO12345678',
    PROBE_STORE:join(directory,'questions.json'),PROBE_LOG:join(directory,'requests.jsonl'),
    PROBE_ANSWER:answer,PROBE_LOST:lost?'yes':'no',PROBE_OFFLINE:offline?'yes':'no'};
  Object.assign(env,envOverride);
  for(const key of Object.keys(env))if(env[key]===undefined)delete env[key];
  delete env.NODE_OPTIONS;
  return new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,['--import',join(directory,'preload.mjs'),join(directory,'src/cli.js'),command,...(argument?[argument]:[])],{cwd:tmpdir(),env,stdio:['ignore','pipe','pipe']});
    let stdout='',stderr='';
    child.stdout.on('data',x=>{stdout+=x;});child.stderr.on('data',x=>{stderr+=x;});
    const timer=setTimeout(()=>child.kill('SIGKILL'),8000);
    child.once('error',error=>{clearTimeout(timer);reject(error);});
    child.once('close',(code,signal)=>{clearTimeout(timer);resolve({code,signal,stdout,stderr,json:stdout.trim().startsWith('{')?JSON.parse(stdout):null});});
  });
}
const requests=async directory=>(await readFile(join(directory,'requests.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);
const posts=async directory=>(await requests(directory)).filter(c=>c.method==='POST').length;

async function expect(directory,command,options,code,status) {
  const result=await cli(directory,command,options);
  assert.equal(result.code,code,result.stderr||result.stdout);assert.equal(result.json.status,status);return result.json;
}

async function complete(directory, value='snapshot-a', status=value==='unknown'?'unknown':value==='snapshot-b'?'failed':'complete') {
  await expect(directory,'run',{},3,'pending');
  return expect(directory,'run',{answer:value},status==='complete'?0:2,status);
}
test('CLI selects a retained baseline and exports the revised document privately, offline and without changing input', async t => {
  const directory = await fixture(t), original = await readFile(join(directory, 'patch.json'), 'utf8');
  const preview = await cli(directory, 'preview', { offline: true });
  assert.equal(preview.code, 0, preview.stderr); assert.equal(preview.json.source.patchId, 'catalog-edit');
  assert.match(preview.json.question.prompt, /retained baseline/); assert.equal(preview.json.question.options.length, 3);
  const result = await complete(directory); assert.equal(result.analysis.status, 'applied');
  assert.deepEqual(result.analysis.document, { items: ['blue', 'gold', 'red'], active: true, previous: ['red', 'blue'] });
  await expect(directory, 'run', { offline: true }, 0, 'complete');
  const report = await expect(directory, 'report', { offline: true }, 0, 'complete');
  assert.deepEqual(JSON.parse(await readFile(join(directory, '.patch/report.json'), 'utf8')), report);
  const exported = await expect(directory, 'export', { offline: true, envOverride: { PINGROOM_TOKEN: undefined, PINGROOM_ROOM: undefined } }, 0, 'complete');
  const path = join(directory, '.patch/result.json'); assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), exported);
  assert.equal((await stat(path)).mode & 0o777, 0o600); assert.equal(await posts(directory), 1);
  assert.equal(await readFile(join(directory, 'patch.json'), 'utf8'), original);
});
test('CLI exports the first failure without any partial revised document', async t => {
  const directory = await fixture(t), result = await complete(directory, 'snapshot-b');
  assert.equal(result.analysis.status, 'failed'); assert.deepEqual(result.analysis.error, { operationIndex: 0, code: 'test_failed' });
  const exported = await expect(directory, 'export', { offline: true }, 2, 'failed');
  assert.equal(Object.hasOwn(exported.analysis, 'document'), false); assert.equal(await posts(directory), 1);
});
test('CLI Unknown exits 2 and refuses export', async t => {
  const directory = await fixture(t); assert.equal((await cli(directory, 'export', { offline: true })).code, 1);
  const result = await complete(directory, 'unknown'); assert.equal(result.analysis, null); assert.equal(result.answers[0].choice, 'unknown');
  assert.equal((await cli(directory, 'export', { offline: true })).code, 1); assert.equal(await posts(directory), 1);
});
test('CLI uncertain creation recovers the exact original Question without resend', async t => {
  const directory = await fixture(t); await expect(directory, 'run', { lost: true }, 4, 'create_unknown'); await expect(directory, 'run', {}, 4, 'create_unknown');
  const found = await expect(directory, 'find', {}, 4, 'create_unknown'); assert.equal(found.candidates.length, 1);
  await expect(directory, 'recover', { answer: 'snapshot-a', argument: found.candidates[0].id }, 0, 'complete'); assert.equal(await posts(directory), 1);
});
test('CLI invalid attribution and cancellation block export without replacement', async t => {
  for (const options of [{ answer: 'snapshot-a', envOverride: { PROBE_BAD_ATTR: 'yes' } }, { envOverride: { PROBE_CANCEL: 'yes' } }]) {
    const directory = await fixture(t); await expect(directory, 'run', {}, 3, 'pending');
    const result = await expect(directory, 'run', options, 2, 'incomplete'); assert.equal(result.analysis, null);
    await expect(directory, 'run', { offline: true }, 2, 'incomplete'); assert.equal(await posts(directory), 1);
    assert.equal((await cli(directory, 'export', { offline: true })).code, 1);
  }
});
test('CLI rejects partial environment pairs and accepts a complete dotenv connection', async t => {
  const directory = await fixture(t); await writeFile(join(directory, '.env'), 'PINGROOM_TOKEN=dotenv-fixture\nPINGROOM_ROOM=DEMO12345678\n');
  const partial = await cli(directory, 'run', { envOverride: { PINGROOM_TOKEN: 'external-fixture', PINGROOM_ROOM: undefined } });
  assert.equal(partial.code, 1); assert.match(partial.stderr, /complete PINGROOM_TOKEN/);
  await assert.rejects(readFile(join(directory, 'requests.jsonl')), { code: 'ENOENT' });
  await expect(directory, 'run', { envOverride: { PINGROOM_TOKEN: undefined, PINGROOM_ROOM: undefined } }, 3, 'pending');
});
test('CLI rejects input drift and arbitrary export paths before network', async t => {
  const directory = await fixture(t); await complete(directory); const before = (await requests(directory)).length;
  assert.equal((await cli(directory, 'export', { argument: 'elsewhere.json', offline: true })).code, 1);
  const input = JSON.parse(await readFile(join(directory, 'patch.json'), 'utf8')); input.snapshots[0].document.active = true;
  await writeFile(join(directory, 'patch.json'), JSON.stringify(input));
  assert.equal((await cli(directory, 'run')).code, 1); assert.equal((await cli(directory, 'export', { offline: true })).code, 1);
  assert.equal((await requests(directory)).length, before);
});
test('CLI raw JSON parser rejects duplicate keys, rounded numbers, fractions, exponents, negative zero and invalid Unicode before sending', async t => {
  for (const document of ['{"a":1,"\\u0061":2}', '9007199254740993', '1.0000000000000001', '1e0', '-0', '01', '"\\ud800"', '{} trailing']) {
    const directory = await fixture(t), input = JSON.parse(await readFile(join(directory, 'patch.json'), 'utf8'));
    input.snapshots[0].document = 'PLACEHOLDER';
    await writeFile(join(directory, 'patch.json'), JSON.stringify(input).replace('"PLACEHOLDER"', document));
    const result = await cli(directory, 'run', { offline: true }); assert.equal(result.code, 1, document);
    await assert.rejects(readFile(join(directory, 'requests.jsonl')), { code: 'ENOENT' });
  }
});
test('CLI root null baseline is a document and an empty patch succeeds', async t => {
  const directory = await fixture(t), input = JSON.parse(await readFile(join(directory, 'patch.json'), 'utf8'));
  input.snapshots[0].document = null; input.operations = []; await writeFile(join(directory, 'patch.json'), JSON.stringify(input));
  const result = await complete(directory); assert.equal(result.analysis.status, 'applied'); assert.equal(result.analysis.document, null);
  const exported = await expect(directory, 'export', { offline: true }, 0, 'complete'); assert.equal(Object.hasOwn(exported.analysis, 'document'), true);
});
test('CLI three named snapshots plus Unknown bind the selected retained document', async t => {
  const directory = await fixture(t), input = JSON.parse(await readFile(join(directory, 'patch.json'), 'utf8'));
  input.snapshots.push({ id: 'snapshot-c', label: 'Export C', reference: 'retained-c', document: { version: 1, items: ['amber'], active: false } });
  await writeFile(join(directory, 'patch.json'), JSON.stringify(input));
  const preview = await cli(directory, 'preview', { offline: true }); assert.equal(preview.code, 0, preview.stderr); assert.equal(preview.json.question.options.length, 4);
  const result = await complete(directory, 'snapshot-c', 'failed'); assert.equal(result.analysis.snapshotId, 'snapshot-c');
  assert.equal(result.analysis.status, 'failed'); assert.equal(result.analysis.error.operationIndex, 3);
  assert.equal(Object.hasOwn(result.analysis, 'document'), false);
});
