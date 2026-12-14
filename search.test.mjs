import test from 'node:test'
import assert from 'node:assert/strict'
import {read,enabled,names,indexURL,indexRows} from './providers.mjs'
import {rank} from './server.mjs'
import {searchCache} from './search-cache.mjs'

const hash='a'.repeat(40)
test('old masks are stable and the default search accepts EXT and UIndex',()=>{
 const old=enabled(0x3fffff)
 assert.equal(old.length,22)
 assert.deepEqual(names.slice(22),['EXT','UIndex'])
 const rows=names.slice(22).map(source=>({infoHash:hash,source,title:'Movie'}))
 assert.equal(indexRows(rows,old).length,0)
 assert.equal(indexRows(rows,names).length,2)
 assert.equal(indexURL(names,'movie','tt1234567'),'https://torrentio.strem.fun/stream/movie/tt1234567.json')
 assert.match(indexURL(old,'movie','tt1234567'),/providers=yts,eztv/)
 assert.match(indexURL(names,'movie','tt1234567',true),/ext,uindex\//)
})
test('a transient failure gets one retry, explicit refusals do not',async()=>{
 const calls=[]
 const signal=AbortSignal.timeout(5000)
 const mock=async url=>{
  calls.push(url)
  return url==='first'?new Response('',{status:503}):new Response('ok')
 }
 assert.equal(await read('first',signal,mock,500,'retry'),'ok')
 assert.deepEqual(calls,['first','retry'])
 for(const status of [403,429,503]){
  let n=0
  await assert.rejects(read('url',signal,async()=>{
   n++
   return new Response('',{status,headers:status===503?{'retry-after':'60'}:{}})
  }),new RegExp('HTTP '+status))
  assert.equal(n,1)
 }
})
test('a stuck first attempt is aborted and retried within the parent deadline',async()=>{
 let tries=0
 const result=await read('url',AbortSignal.timeout(3000),async(url,{signal})=>{
  if(++tries===2)return new Response('done')
  return new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>reject(Error('lost deadline')),1000)
   signal.addEventListener('abort',()=>{clearTimeout(timer);reject(signal.reason)},{once:true})
  })
 },10)
 assert.equal(result,'done')
 assert.equal(tries,2)
})
test('the deadline holds even when a partial response ignores cancellation',async()=>{
 const slow=async()=>({ok:true,body:(async function*(){
  yield Buffer.from('partial')
  await new Promise(()=>{})
 })()})
 const timer=setTimeout(()=>{},1500)
 try{await assert.rejects(read('url',AbortSignal.timeout(30),slow),{name:'TimeoutError'})}
 finally{clearTimeout(timer)}
})
test('partial refresh retains only valid previous results for at most 15 minutes',async()=>{
 let time=0
 const search=searchCache({now:()=>time})
 const load=publish=>{publish('index',['a'],{matches:1,sources:['EXT']});publish('catalog',['b'],{matches:1})}
 const fail=publish=>{publish('index',[],{error:'Timeout'});publish('catalog',['c'],{matches:1})}
 await search('one',load)
 time=179999
 assert.deepEqual((await search('one',fail)).rows,['a','b'])
 time=180001
 const stale=await search('one',fail)
 assert.equal(stale.refreshing,true)
 assert.deepEqual(stale.rows,['a','b'])
 const cached=await search('one',fail,true)
 assert.deepEqual(cached.rows,['a','c'])
 assert.equal(cached.report.index.cached,true)
 assert.deepEqual(cached.report.index.sources,['EXT'])
 assert.deepEqual((await search('other',fail,true)).rows,['c'])
 time+=15001
 assert.deepEqual((await search('one',fail,true)).rows,['a','c'])
 time=900001
 assert.deepEqual((await search('one',fail,true)).rows,['c'])
})
test('early stream response and full preview share a single search',async()=>{
 const search=searchCache({grace:5})
 const gate=Promise.withResolvers()
 let runs=0
 const load=async publish=>{
  runs++
  publish('catalog',[],{matches:0})
  publish('index',[{infoHash:hash}],{matches:1})
  await gate.promise
  publish('extras',['extra'],{matches:1})
 }
 const full=search('key',load,true)
 const early=await search('key',load)
 assert.equal(early.rows.length,1)
 gate.resolve()
 assert.equal((await full).rows.length,2)
 assert.equal((await search('key',load)).rows.length,2)
 assert.equal(runs,1)
})
test('deduplicate automatic choices, retain trackers and cap only after merging',()=>{
 const item={infoHash:hash,source:'EXT',title:'Movie'}
 const all=rank([{...item,sources:['tracker:udp://test.example/announce']},{...item,fileIdx:0},{...item,fileIdx:2}],'torrent')
 assert.deepEqual(all.map(x=>x.fileIdx),[0,2])
 assert.ok(all[0].sources.includes('tracker:udp://test.example/announce'))
 const many=Array.from({length:160},(_,i)=>({...item,fileIdx:i}))
 assert.equal(rank([...many,...many],'torrent').length,150)
})
