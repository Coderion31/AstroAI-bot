const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const source = {mod:{'-1001234567890':{enabled:false,adsEnabled:true,words:['synthetic'],users:{'12345678':{warn:1,ads:0}}}},music_pending:{secret:'never copy'}};
const bytes = Buffer.from(JSON.stringify(source));
const digest = createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
const env = { VERCEL_ENV:'production', BLOB_READ_WRITE_TOKEN:'vercel_blob_rw_synthetic_token',
  MOD_STATE_BLOB_STORE_ID:'store_synthetic', MOD_STATE_LEGACY_SNAPSHOT:'a'.repeat(40)+':'+digest };
async function fixture(overrides={}) {
  const {createModerationStore,BotStateError}=require('../lib/mod-state.cjs');
  const {BlobPreconditionFailedError}=require('@vercel/blob');
  let body=null, rev=0, reads=0, writes=0, legacy=0, logs=[];
  const f={
    env,
    logger: msg=>logs.push(msg),
    fetchImpl:async(url,opts)=>{
      legacy++;
      assert.equal(url,'https://api.github.com/repos/Coderion31/AstroAI-bot-state/contents/state.json?ref='+'a'.repeat(40));
      assert.equal(opts.headers.Authorization,undefined);
      return Response.json({encoding:'base64',sha:digest,content:bytes.toString('base64')});
    },
    blobGet:async(path,opts)=>{
      reads++; assert.equal(path,'moderation/state-v1.json'); assert.equal(opts.access,'private'); assert.equal(opts.useCache,false);
      if(body===null)return null;
      return {statusCode:200,blob:{etag:'v'+rev,size:Buffer.byteLength(body)},stream:new Response(body).body};
    },
    blobPut:async(path,newBody,opts)=>{
      writes++;assert.equal(path,'moderation/state-v1.json');assert.equal(opts.access,'private');
      if(opts.allowOverwrite===false && body!==null)throw new Error('Already exists');
      if(opts.ifMatch && opts.ifMatch!=='v'+rev)throw new BlobPreconditionFailedError();
      body=newBody;rev++;return {etag:'v'+rev};
    }
  };
  return {store:createModerationStore({...f,...overrides}),options:f,BotStateError, stats:()=>({reads,writes,legacy,logs,body,rev})};
}

test('imports pinned old moderation state once without stale music requests',async()=>{
  const f=await fixture(); const state=await f.store.read();
  assert.deepEqual(JSON.parse(JSON.stringify(state)),{mod:source.mod});
  assert.equal(f.stats().legacy,1);assert.equal(f.stats().writes,1);assert.equal(f.stats().logs.length,1);
  assert.doesNotMatch(f.stats().body,/music_pending|never copy/);
  await f.store.read();assert.equal(f.stats().legacy,1);
});
test('state persists settings and warning count with compare-and-set',async()=>{
  const f=await fixture();const one=await f.store.read();const two=await f.store.read();
  one.mod['-1001234567890'].enabled=true;await f.store.write(one);
  two.mod['-1001234567890'].enabled=false;
  await assert.rejects(f.store.write(two),e=>e.status===409);
  assert.equal((await f.store.read()).mod['-1001234567890'].enabled,true);
  assert.equal((await f.store.read()).mod['-1001234567890'].users['12345678'].warn,1);
});
test('missing config / preview / mismatched storage never reads GitHub or Blob',async()=>{
  for(const settings of [{...env,VERCEL_ENV:'preview'},{...env,BLOB_READ_WRITE_TOKEN:''},{...env,MOD_STATE_BLOB_STORE_ID:'store_another'}]){
    const f=await fixture({env:settings});await assert.rejects(f.store.read(),/Cannot connect private/);
    assert.equal(f.stats().reads,0);assert.equal(f.stats().legacy,0);
  }
});
test('missing state with disabled migration fails closed, never creates default state',async()=>{
  const f=await fixture({env:{...env,MOD_STATE_LEGACY_SNAPSHOT:'disabled'}});
  await assert.rejects(f.store.read(),/Cannot read/);assert.equal(f.stats().writes,0);assert.equal(f.stats().legacy,0);
});
test('corrupt legacy blob hash or storage denial do not create an empty state',async()=>{
  const f=await fixture({fetchImpl:async()=>Response.json({encoding:'base64',sha:digest,content:Buffer.from('{}').toString('base64')})});
  await assert.rejects(f.store.read(),/Cannot read/);assert.equal(f.stats().writes,0);
  const denied=await fixture({blobGet:async()=>{throw Error('private credential must never reach logs');}});
  await assert.rejects(denied.store.read(),e=>e.message==='Cannot read private moderation state');assert.equal(denied.stats().legacy,0);
});
test('unversioned writes and wrong user key fail closed',async()=>{
  const f=await fixture();await assert.rejects(f.store.write({mod:{}}),/Cannot save/);
  const state=await f.store.read();state.mod['-1001234567890'].users['__proto__']={warn:2};
  await assert.rejects(f.store.write(state),/Cannot save/);assert.equal(f.stats().writes,1);
});

test('real webhook: admin lists migrated state, persists changes and rejects non-admin', async()=>{
  const {default:handler}=await import('../api/webhook.js');
  const settings={...env,TELEGRAM_TOKEN:'987654:synthetic',BOT_WEBHOOK_SECRET:'mod-test-secret',GINT_ACTIVATION:'',
    VERCEL_ENV:'production',VERCEL_URL:'astroai-example.vercel.app',VERCEL_GIT_COMMIT_REF:'feature/show-build',
    VERCEL_GIT_COMMIT_SHA:'abc123def456',VERCEL_GIT_COMMIT_AUTHOR_NAME:'Synthetic Author',
    VERCEL_GIT_COMMIT_MESSAGE:'Add build info <safe>',VERCEL_REGION:'iad1',VERCEL_DEPLOYMENT_ID:'dpl_synthetic',
    VERCEL_PROJECT_PRODUCTION_URL:'astroai.vercel.app'};
  const old=Object.fromEntries(Object.keys(settings).map(k=>[k,process.env[k]]));
  Object.assign(process.env,settings);
  const oldFetch=globalThis.fetch, sent=[];
  let body=JSON.stringify({mod:source.mod}), rev=1, admin=true, writes=0;
  globalThis.fetch=async (url, opts={})=>{
    const u=String(url);
    if(u.startsWith('https://synthetic.private.blob.vercel-storage.com/moderation/state-v1.json')) {
      assert.equal(new URL(u).searchParams.get('cache'),'0');
      return new Response(body,{status:200,headers:{etag:'"v'+rev+'"','content-type':'application/json'}});
    }
    if(u.startsWith('https://vercel.com/api/blob/?pathname=moderation%2Fstate-v1.json')) {
      const h=new Headers(opts.headers);
      assert.equal(h.get('x-if-match'),'"v'+rev+'"');
      assert.equal(h.get('x-vercel-blob-access'),'private');
      body=opts.body;rev++;writes++;
      return Response.json({etag:'"v'+rev+'"',pathname:'moderation/state-v1.json'});
    }
    if(u.endsWith('/getChatAdministrators'))return Response.json({ok:true,result:admin?[{user:{id:12345678}}]:[]});
    if(u.endsWith('/sendMessage')) {sent.push(JSON.parse(opts.body));return Response.json({ok:true,result:{message_id:123}});}
    throw new Error('Unexpected mocked endpoint');
  };
  async function run(text){
    let status;
    await handler({method:'POST',headers:{'x-telegram-bot-api-secret-token':'mod-test-secret'},body:{update_id:1,
      message:{chat:{id:-1001234567890,type:'supergroup'},from:{id:12345678},message_id:1,text}}},
      {status(c){status=c;return this;},json(x){return x;}});
    assert.equal(status,200);
  }
  try{
    const beforeHelp=sent.length;
    await run('/AstroAI help');
    assert.equal(sent.length,beforeHelp+1);
    assert.match(sent.at(-1).text,/\/AstroAI admin/);
    assert.doesNotMatch(sent.at(-1).text,/show_build/, 'приветствие не показывает скрытую команду show_build');
    const beforeShow=sent.length;
    await run('/AstroAI show_build');
    assert.equal(sent.length,beforeShow+1, 'show_build отвечает администратору');
    const buildInfo=sent.at(-1).text;
    assert.match(buildInfo,/Текущая сборка Vercel/);
    assert.match(buildInfo,/feature\/show-build/);
    assert.match(buildInfo,/abc123def456/);
    assert.match(buildInfo,/Add build info &lt;safe&gt;/, 'сообщение коммита экранировано');
    assert.match(buildInfo,/astroai\.vercel\.app/);
    assert.match(buildInfo,/dpl_synthetic/);
    await run('/AstroAI admin');assert.match(sent.at(-1).text,/Админ-модерация/);
    await run('/AstroAI admin list');assert.match(sent.at(-1).text,/Модерация выключена/);
    await run('/AstroAI admin on');assert.match(sent.at(-1).text,/Модерация включена/);
    assert.equal(JSON.parse(body).mod['-1001234567890'].enabled,true);
    await run('/AstroAI admin ads off');assert.equal(JSON.parse(body).mod['-1001234567890'].adsEnabled,false);
    assert.equal(JSON.parse(body).mod['-1001234567890'].users['12345678'].warn,1);
    admin=false;
    const beforeNonAdmin=sent.length;
    await run('/AstroAI show_build');
    assert.equal(sent.length,beforeNonAdmin+1);
    assert.match(sent.at(-1).text,/только для админов группы/);
    assert.doesNotMatch(sent.at(-1).text,/Текущая сборка Vercel/, 'сведения о сборке не раскрываются не-админу');
    await run('/AstroAI admin off');assert.match(sent.at(-1).text,/только для админов/);
    assert.equal(writes,2);
  }finally{
    globalThis.fetch=oldFetch;
    for(const [k,v] of Object.entries(old))if(v===undefined)delete process.env[k];else process.env[k]=v;
  }
});

test('production loader can require moderation module and Blob SDK synchronously',()=>{const m=require('../lib/mod-state.cjs');assert.equal(typeof m.createModerationStore,'function');assert.equal(typeof m.BotStateError,'function');});
