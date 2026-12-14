import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {rank,server,sessionHealth} from './server.mjs'
const hash='a'.repeat(40)
const p={infoHash:hash,fileIdx:0,title:'4K'}
const d={url:'https://example.org/a.mp4',title:'720p'}
test('profiles and validation',()=>{
 assert.equal(rank([p,d],'balanced')[0].url,d.url)
 assert.equal(rank([p,d],'quality')[0].fileIdx,0)
 assert.equal(rank([p,d,{url:'javascript:x'},null],'direct').length,1)
 assert.equal(rank([{infoHash:'invalid'},{...p,fileIdx:-1}],'quality').length,0)
})
test('Stremio cards emit only one display text field for direct and torrent sources',()=>{
 const cards=rank([p,d],'torrent')
 assert.equal(cards.length,2)
 for(const card of cards){
  assert.ok(card.title.length)
  assert.equal(Object.hasOwn(card,'description'),false)
 }
})
test('merge trackers and preserve distinct episodes',()=>{
 const r=rank([{...p,sources:['tracker:a']},{...p,infoHash:hash.toUpperCase(),sources:['tracker:b']},{...p,fileIdx:1}],'quality')
 assert.equal(r.length,2)
 assert.deepEqual(r[0].sources,['tracker:a','tracker:b'])
})
test('public DHT-only streams use Stremio defaults, custom sites keep their sources',()=>{
 const row={...p,source:'YTS',sources:['dht:'+hash]}
 assert.equal(rank([row],'torrent')[0].sources,undefined)
 const explicit={...row,sources:['tracker:udp://example.org:80/announce']}
 const merged=rank([row,explicit],'torrent')[0].sources
 assert.ok(merged.includes(explicit.sources[0]))
 assert.ok(merged.includes('tracker:udp://explodie.org:6969/announce'))
 assert.equal(merged.length,new Set(merged).size)
 assert.deepEqual(rank([{...explicit,source:'Custom'}],'torrent')[0].sources,explicit.sources)
})
test('public tracker discovery shares trackers by torrent, not across other hashes or private rows',()=>{
 const one='tracker:udp://one.example:80/announce',two='tracker:udp://two.example:80/announce'
 const rows=[{...p,source:'YTS',sources:[one]},{...p,fileIdx:1,source:'EZTV',sources:[two]},
  {...p,fileIdx:2,source:'Custom',sources:['tracker:private']},{...p,source:'YTS',infoHash:'b'.repeat(40)}]
 const cards=rank(rows,'torrent')
 for(const card of cards.filter(x=>x.infoHash===hash&&x.fileIdx<2)){
  assert.ok(card.sources.includes(one)&&card.sources.includes(two))
  assert.ok(card.sources.includes('tracker:udp://tracker.gmi.gd:6969/announce'))
  assert.ok(!card.sources.includes('tracker:private'))
 }
 assert.deepEqual(cards.find(x=>x.fileIdx===2).sources,['tracker:private'])
 assert.equal(cards.find(x=>x.infoHash!==hash).sources,undefined)
})
test('a stalled partial transfer is demoted only after repeated attempts and no throughput',async()=>{
 const s={infoHash:hash,files:[{}],selections:[{}],downloaded:776192,downloadSpeed:0,peers:0,connectionTries:62,peerSearchRunning:true,sources:[{numRequests:3}]}
 const check=async changes=>(await sessionHealth(async()=>Response.json([{...s,...changes}]))).get(hash)
 assert.equal(await check({}),0)
 assert.equal(await check({selections:[]}),undefined)
 assert.equal(await check({downloadSpeed:5000}),undefined)
 assert.equal(await check({sources:[{numRequests:1}]}),undefined)
 assert.equal(await check({peers:5}),5)
})
test('connected swarms lead, compact files beat large ones and stalled hashes follow direct links',()=>{
 const row=(k,title,seeders,gb)=>({infoHash:k.repeat(40),title,seeders,behaviorHints:{videoSize:gb*1024**3}})
 const rows=[row('a','4K',50,30),row('b','720p',47,0.5),row('c','720p',1,1),row('d','4K',500,2),d]
 const health=new Map([['c'.repeat(40),4],['d'.repeat(40),0]])
 const list=rank(rows,'torrent',health)
 assert.deepEqual(list.map(s=>s.infoHash?.[0]),['c','b','a',undefined,'d'])
 assert.match(list[0].title,/4 connected peers/)
 assert.match(list.at(-1).title,/No peers connected/)
 assert.equal(rank(rows,'direct',health).length,1)
 assert.equal(rank(rows,'quality',health)[0].name,'Clearstream\n4k')
})
test('only report observed peer status and ignore unavailable local stats',async()=>{
 const sample=(k,props)=>({infoHash:k.repeat(40),peers:0,peerSearchRunning:true,...props})
 const entries=[sample('a',{peers:2,files:[{}]}),sample('b',{connectionTries:3}),sample('c',{}),sample('d',{swarmPaused:true,connectionTries:1})]
 const health=await sessionHealth(async()=>Response.json(entries))
 assert.deepEqual([...health],[['a'.repeat(40),2],['b'.repeat(40),0]])
 assert.equal((await sessionHealth(async()=>{throw Error('offline')})).size,0)
})
async function listen(t,s){
 await new Promise(resolve=>s.listen(0,'127.0.0.1',resolve))
 t.after(()=>{s.close();s.closeAllConnections()})
 return 'http://127.0.0.1:'+s.address().port
}
test('routes and CORS',async t=>{
 const base=await listen(t,server({entries:{tt1254207:[p]}}))
 const res=await fetch(base+'/manifest.json')
 assert.equal(res.headers.get('access-control-allow-origin'),'*')
 assert.deepEqual((await res.json()).resources,['stream'])
 for(const path of ['/stream/movie/tt1254207:1:2.json','/%ZZ','/stream/series/tt1254207.json','/missing']) assert.ok((await fetch(base+path)).status>=400)
 assert.deepEqual(await (await fetch(base+'/direct/stream/movie/tt1254207.json')).json(),{streams:[]})
})
test('parallel provider failure, timeout, encoded episode, coalescing and cache',async t=>{
 let hits=0
 const base=await listen(t,createServer((req,res)=>{
 if(req.url.startsWith('/slow'))return
 if(req.url.startsWith('/bad'))return res.end('invalid')
 hits++
 assert.equal(req.url,'/stream/series/tt1234567:2:3.json')
 res.end(JSON.stringify({streams:[p,d]}))
 }))
 const app=await listen(t,server({providers:[base+'/manifest.json',base+'/slow',base+'/bad']},350))
 const get=async profile=>(await (await fetch(app+'/'+profile+'/stream/series/tt1234567%3A2%3A3.json')).json()).streams
 const [a,b]=await Promise.all([get('quality'),get('direct')])
 assert.equal(a.length,2)
 assert.equal(b.length,1)
 assert.equal((await get('balanced')).length,2)
 assert.equal(hits,1)
})

import {decodeTorrent} from './archive.mjs'
import {createHash} from 'node:crypto'
test('hash raw info bytes and preserve torrent file order',()=>{
 const info='d5:filesld6:lengthi42e4:pathl5:a.mp4eeee'
 const r=decodeTorrent(Buffer.from('d8:announce8:http://a4:info'+info+'e'))
 assert.equal(r.infoHash,createHash('sha1').update(info).digest('hex'))
 assert.equal(r.files[0].path.join('/'),'a.mp4')
 assert.throws(()=>decodeTorrent(Buffer.from('d4:info999:x')))
})
