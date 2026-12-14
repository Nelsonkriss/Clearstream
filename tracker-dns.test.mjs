import assert from 'node:assert/strict'
import test from 'node:test'
import {trackerResolver,trackerURLs,publicIPv4,applyAddresses,indexLookup} from './tracker-dns.mjs'
import {rank} from './server.mjs'

const reply=(target,data,ttl=30)=>Response.json({
  Status:0,Question:[{name:new URL(target).searchParams.get('name')+'.'}],
  Answer:[{type:1,data,TTL:ttl}]
})
test('index lookup uses local DNS first and restricts fallback to one hostname',async()=>{
 const name='torrentio.strem.fun',urls=[]
 const read=async url=>{urls.push(url);return reply(url,'93.158.213.92')}
 const run=(resolve,host=name)=>new Promise((res,rej)=>resolve(host,{},(err,ip)=>err?rej(err):res(ip)))
 assert.equal(await run(indexLookup(read,async()=>({address:'8.8.8.8'}))),'8.8.8.8')
 assert.equal(urls.length,0)
 const fallback=indexLookup(read,async()=>{throw Error('DNS error')})
 await assert.rejects(run(fallback,'other.example'),/Unexpected/)
 assert.equal(await run(fallback),'93.158.213.92')
 assert.equal(await run(fallback),'93.158.213.92')
 assert.deepEqual(urls,['https://dns.google/resolve?name='+name+'&type=A'])
 const stalled=indexLookup(read,()=>new Promise(()=>{}),10)
 assert.equal(await run(stalled),'93.158.213.92')
})
test('reject private, synthetic, local and malformed DNS answers',()=>{
  for(const value of ['127.0.0.1','169.254.169.254','192.168.1.1','100.64.0.1','10.2.3.4',
    '198.18.2.3','172.16.0.1','224.0.0.1','::1','1.2.3.4:80','0.0.0.0'])
    assert.equal(publicIPv4(value),false)
  assert.ok(publicIPv4('93.158.213.92'))
})
test('only resolve fixed hostnames, coalesce lookups and honor TTL',async()=>{
  let now=0,calls=0
  const resolve=trackerResolver(async target=>{
    calls++
    const u=new URL(target)
    assert.ok(trackerURLs.some(x=>new URL(x).hostname===u.searchParams.get('name')))
    assert.deepEqual([...u.searchParams.keys()],['name','type'])
    return reply(target,'93.158.213.92')
  },()=>now)
  const [a,b]=await Promise.all([resolve(),resolve()])
  assert.equal(a.size,trackerURLs.length)
  assert.deepEqual(a,b)
  await resolve()
  assert.equal(calls,trackerURLs.length)
  now=31000
  await resolve()
  assert.equal(calls,2*trackerURLs.length)
})
test('fall back after DNS errors and keep original sources if both fail',async()=>{
  const resolve=trackerResolver(async url=>reply(url,url.includes('dns.google')?'10.0.0.1':'93.158.213.92'))
  const answers=await resolve()
  assert.equal(answers.size,trackerURLs.length)
  const originals=['tracker:'+trackerURLs[0],'tracker:udp://example.org:80/announce']
  const result=applyAddresses(originals,answers)
  assert.ok(result.includes(originals[1])&&!result.includes(originals[0]))
  assert.equal(new Set(result).size,result.length)
  const offline=trackerResolver(async()=>{throw Error('offline')})
  assert.deepEqual(applyAddresses(originals,await offline()),originals)
})
test('only public index cards get the resolved addresses, including DHT-only cards',()=>{
  const hash='c'.repeat(40),row={infoHash:hash,title:'Test',sources:['dht:'+hash]}
  const address='tracker:udp://93.158.213.92:1337/announce'
  const answers=new Map([['tracker:'+trackerURLs[4],address]])
  const cards=source=>rank([{...row,source}],'torrent',new Map(),answers)
  assert.ok(cards('EZTV')[0].sources.includes(address))
  assert.deepEqual(cards('Custom')[0].sources,row.sources)
  assert.deepEqual(rank([{...row,source:'EZTV'}],'direct',new Map(),answers),[])
})
