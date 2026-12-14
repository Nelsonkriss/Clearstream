import {magnet, matches} from './scraper.mjs'
import {setTimeout as sleep} from 'node:timers/promises'
import {get} from 'node:https'
import {Readable} from 'node:stream'
import {indexLookup} from './tracker-dns.mjs'

// Order is permanent: bits in installed URLs refer to these positions.
export const names=Object.freeze('YTS EZTV RARBG 1337x ThePirateBay KickassTorrents TorrentGalaxy MagnetDL HorribleSubs NyaaSi TokyoTosho AniDex Rutor Rutracker Comando BluDV Torrent9 ilCorSaRoNeRo MejorTorrent Wolfmax4k Cinecalidad BestTorrents EXT UIndex'.split(' '))
export const direct=new Set(['YTS','EZTV','ThePirateBay','NyaaSi','Rutor','1337x','TokyoTosho','AniDex','Torrent9'])
export const fullMask=(1<<names.length)-1
export const enabled=mask=>names.filter((_,i)=>mask&(1<<i))
const norm=s=>String(s).toLowerCase().replace(/[^a-z0-9]/g,'')
const aliases=new Map(names.map(n=>[norm(n),n]))
for(const [k,v] of Object.entries({tpb:'ThePirateBay',nyaa:'NyaaSi',kat:'KickassTorrents',tgx:'TorrentGalaxy'}))aliases.set(k,v)
const clean=s=>String(s||'').replace(/<[^>]*>/g,' ').replace(/&amp;/gi,'&').replace(/&nbsp;/gi,' ').replace(/&quot;|&#34;/gi,'"').replace(/&#39;/g,"'").replace(/\s+/g,' ').trim().slice(0,350)
function size(s){
 const m=String(s).match(/([\d.]+)\s*([KMGT])i?B\b/i)
 return m?Math.round(Number(m[1])*1024**('KMGT'.indexOf(m[2].toUpperCase())+1)):undefined
}
const integer=n=>n!==undefined&&n!==''&&n!==null&&Number.isSafeInteger(Number(n))&&Number(n)>=0?Number(n):undefined
function row(source,hash,title,seeds,bytes,extra={}){
 if(!/^[a-f0-9]{40}$/i.test(hash)||/^0+$/.test(hash)||!title)return []
 const infoHash=hash.toLowerCase()
 return [{source,infoHash,title:clean(title),seeders:integer(seeds),sources:['dht:'+infoHash],
  behaviorHints:{videoSize:integer(bytes)},...extra}]
}
export function indexRows(streams,selected){
 if(!Array.isArray(streams))throw Error('Unexpected index response')
 return streams.slice(0,500).flatMap(s=>{
  if(!s?.infoHash)return []
  const lines=String(s.title||s.description||'').split('\n')
  const stats=lines.find(l=>l.includes('⚙'))||''
  const source=aliases.get(norm(stats.match(/⚙\uFE0F?\s*([a-z0-9._-]+)/i)?.[1]||s.source||''))
  if(!selected.includes(source))return []
  const hints=s.behaviorHints||{}
  const filename=typeof hints.filename==='string'?hints.filename.slice(0,350):undefined
  const title=lines.filter(l=>l!==stats&&l!==filename).join(' ')||filename
  return row(source,s.infoHash,title,stats.match(/👤\s*(\d+)/)?.[1],null,{
   fileIdx:s.fileIdx,qualityHint:String(s.name||'').split('\n').slice(1).join(' '),
   sources:Array.isArray(s.sources)?s.sources.slice(0,40):['dht:'+s.infoHash],
   behaviorHints:{filename,videoSize:integer(hints.videoSize)??size(stats),bingeGroup:hints.bingeGroup}
  })
 })
}
export function apiRows(source,j,q){
 if(source==='YTS'){
  if(j.status!=='ok'||!j.data)throw Error('Invalid YTS response')
  return (j.data.movies||[]).filter(m=>m.imdb_code===q.imdb).flatMap(m=>(m.torrents||[]).flatMap(t=>
   row(source,t.hash,[m.title_long||m.title,t.quality,t.type,t.video_codec,t.audio_channels].filter(Boolean).join(' '),t.seeds,t.size_bytes)))
 }
 if(source==='EZTV'){
  if(!Array.isArray(j.torrents)&&Number(j.torrents_count)!==0)throw Error('Invalid EZTV response')
  return (j.torrents||[]).filter(t=>Number(t.imdb_id||j.imdb_id)===Number(q.imdb.slice(2))&&Number(t.season)===q.season&&Number(t.episode)===q.episode)
    .flatMap(t=>row(source,t.hash,t.title||t.filename,t.seeds,t.size_bytes))
 }
 if(!Array.isArray(j))throw Error('Invalid movie list')
 return j.filter(t=>t.imdb===q.imdb&&Number(t.category)>=200&&Number(t.category)<300&&matches(t.name,q,true))
  .flatMap(t=>row(source,t.info_hash,t.name,t.seeders,t.size))
}
export function rssRows(xml,q){
 if(!/<rss\b/i.test(xml))throw Error('Invalid RSS')
 return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)].flatMap(([,body])=>{
  const tag=name=>clean(body.match(new RegExp('<'+name+'>([\\s\\S]*?)</'+name+'>','i'))?.[1])
  const title=tag('title')
  if(!matches(title,q))return []
  return row('NyaaSi',tag('nyaa:infoHash'),title,tag('nyaa:seeders'),size(tag('nyaa:size')))
 })
}
export function htmlRows(html,q,source){
 const rows=[]
 for(const [,tr] of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)){
  const href=tr.match(/href=["'](magnet:\?[^"']+)["']/i)?.[1]
  if(!href)continue
  const s=magnet(href.replaceAll('&amp;','&'))
  if(!s)continue
  const title=clean(tr.match(/<a\b[^>]*href=["']\/torrent\/[^>]+>([\s\S]*?)<\/a>/i)?.[1]||s.title||tr)
  if(!matches(title,q))continue
  const seeds=clean(tr.match(/class=["']green["'][^>]*>([\s\S]*?)<\/span>/)?.[1])
  rows.push({...s,source,title,seeders:integer(seeds),behaviorHints:{videoSize:size(clean(tr))||s.behaviorHints.videoSize}})
 }
 return rows
}
async function request(url,signal,fetcher){
 const r=await fetcher(url,{signal,redirect:'error'})
 if(!r.ok){
  await r.body?.cancel()
  const err=Error('HTTP '+r.status)
  const after=r.headers.get('retry-after')
  if(after)err.retryAfter=/^\d+$/.test(after)?Number(after)*1000:Date.parse(after)-Date.now()
  throw err
 }
 const chunks=[]
 let n=0
 for await(const c of r.body){
  n+=c.length
  if(n>4000000)throw Error('Response too large')
  chunks.push(c)
 }
 return Buffer.concat(chunks).toString()
}
function transient(error){
 return error.name==='TimeoutError'||/^HTTP (408|500|502|503|504)$/.test(error.message)||
  /^(ECONNRESET|ETIMEDOUT|EAI_AGAIN|UND_ERR_(CONNECT_TIMEOUT|HEADERS_TIMEOUT|SOCKET))$/.test(error.cause?.code||error.code)
}
// A partial response may still be unwinding its body stream after cancellation.
// Release the search deadline independently of that cleanup.
async function timedRequest(url,signal,fetcher){
 signal.throwIfAborted()
 const deadline=Promise.withResolvers()
 const abort=()=>deadline.reject(signal.reason)
 signal.addEventListener('abort',abort,{once:true})
 try{return await Promise.race([request(url,signal,fetcher),deadline.promise])}
 finally{signal.removeEventListener('abort',abort)}
}
export async function read(url,signal,fetcher=fetch,attemptMs=7800,retryURL=url){
 for(let attempt=0;;attempt++){
  signal.throwIfAborted()
  // Bound the first attempt so a stalled socket cannot consume the entire search.
  const budget=attempt?signal:AbortSignal.any([signal,AbortSignal.timeout(attemptMs)])
  try{
   return await timedRequest(attempt?retryURL:url,budget,fetcher)
  }catch(error){
   if(signal.aborted)throw signal.reason
   if(attempt||error.retryAfter>0||(!budget.aborted&&!transient(error)))throw error
   await sleep(180+Math.floor(Math.random()*180),undefined,{signal})
  }
 }
}
export function indexURL(selected,type,id,explicit=false){
 if(!explicit&&names.every(n=>selected.includes(n)))return 'https://torrentio.strem.fun/stream/'+type+'/'+id+'.json'
 const providers=selected.map(x=>x.toLowerCase()).join(',')
 return 'https://torrentio.strem.fun/providers='+providers+'/stream/'+type+'/'+id+'.json'
}
async function lookup(source,q,signal){
 const text=url=>read(url,signal)
 const term=encodeURIComponent([q.name,q.code].filter(Boolean).join(' '))
 if(source==='NyaaSi')return rssRows(await text('https://nyaa.si/?page=rss&q='+term),q)
 const pages={
  '1337x':'https://1337x.to/search/'+term+'/1/',
  Rutor:'https://rutor.info/search/0/0/100/0/'+term+'/',
  TokyoTosho:'https://www.tokyotosho.info/search.php?terms='+term,
  AniDex:'https://anidex.info/?q='+term,
  Torrent9:'https://www7.torrent9.to/search_torrent/'+term
 }
 const html=await text(pages[source])
 if(!/<table\b/i.test(html))throw Error('Unexpected page')
 const rows=htmlRows(html,q,source)
 if(!['1337x','Torrent9'].includes(source))return rows
 const details=[]
 for(const [,link,label] of html.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]{1,600}?)<\/a>/ig)){
  const u=new URL(link,pages[source])
  if(u.origin!==new URL(pages[source]).origin||!/^\/(?:torrent|detail|telecharger)\//i.test(u.pathname)||!matches(clean(label),q))continue
  details.push({url:u.href,title:clean(label)})
  if(details.length===3)break
 }
 const found=await Promise.allSettled(details.map(async d=>{
  const page=await text(d.url)
  const href=page.match(/href=["'](magnet:\?[^"']+)["']/i)?.[1]
  const s=href&&magnet(href.replaceAll('&amp;','&'))
  return s?[{...s,title:d.title,source}]:[]
 }))
 if(details.length&&found.every(x=>x.status==='rejected'))throw Error('Detail pages unavailable')
 return rows.concat(...found.map(x=>x.value||[]))
}
// Back off only on explicit refusal or rate limiting. An ordinary timeout
// on one title must not disable an index for every other title.
const failures=new Map()
async function eztv(url,q,signal){
 const rows=[]
 for(let page=1;page<=4;page++){
  try{
   const j=JSON.parse(await read(page===1?url:url+'&page='+page,signal))
   rows.push(...apiRows('EZTV',j,q))
   if(rows.length||!j.torrents?.length||Number(j.torrents_count)<=page*100||Number(j.page)<page)break
  }catch(e){if(rows.length)break;throw e}
 }
 return rows
}
async function readTorrentio(url,signal,fallback){
 return read(url,signal,fetch,7800,fallback)
}
export function indexReader(){
 const lookup=indexLookup()
 function fetchIndex(url,{signal}){
  return new Promise((resolve,reject)=>{
   if(new URL(url).origin!=='https://torrentio.strem.fun')throw Error('Unexpected index origin')
   get(url,{signal,lookup,family:4,headers:{accept:'application/json','accept-encoding':'gzip'}},res=>{
    // No redirect following. Keep the same body limit and rate-limit handling as fetch.
    const ok=res.statusCode===200
    if(!ok)res.destroy()
    const body=ok&&res.headers['content-encoding']==='gzip'
      ?Readable.toWeb(res).pipeThrough(new DecompressionStream('gzip'),{signal}):res
    resolve({ok,status:res.statusCode,body:ok?body:null,headers:{get:key=>res.headers[key]}})
   }).on('error',e=>reject(signal.aborted?signal.reason:e))
  })
 }
 return (url,signal,fallback)=>read(url,signal,fetchIndex,7800,fallback)
}
export async function gather(selected,type,id,query,report,readIndex=readTorrentio,publish=()=>{}){
 const [imdb,s,e]=id.split(':')
 const q={imdb,...(s?{season:Number(s),episode:Number(e)}:{})}
 const signal=AbortSignal.timeout(15000)
 async function run(name,fn){
  const start=Date.now()
  const prior=failures.get(name)
  if(prior?.until>start){
   report[name]={error:prior.error+' · retry in '+Math.ceil((prior.until-start)/1000)+'s',ms:0}
   publish(name,[],report[name])
   return []
  }
  let rows=[]
  try{
   rows=await fn()
   report[name]={matches:rows.length,ms:Date.now()-start}
   if(name==='index'||name==='catalog')report[name].sources=[...new Set(rows.map(x=>x.source))]
  }catch(err){
   const error=err.cause?.code||err.name==='TimeoutError'&&'Timeout'||err.message.slice(0,70)
   report[name]={error,ms:Date.now()-start}
   if(error==='HTTP 403'||error==='HTTP 429'||err.retryAfter>0){
    const until=Date.now()+Math.max(err.retryAfter||0,error==='HTTP 429'?120000:60000)
    failures.set(name,{error,until})
   }
  }
  publish(name,rows,report[name])
  return rows
 }
 const tasks=[]
 const metadata=Promise.resolve(query).catch(()=>{throw Error('Title metadata unavailable')})
 metadata.catch(()=>{})
 if(selected.length)tasks.push(run('index',async()=>{
  const data=await readIndex(indexURL(selected,type,id),signal,indexURL(selected,type,id,true))
  return indexRows(JSON.parse(data).streams,selected)
 }))
 if(selected.length)tasks.push(run('catalog',async()=>catalog(selected,await metadata,signal)))
 const endpoints={
  YTS:type==='movie'&&'https://movies-api.accel.li/api/v2/list_movies.json?query_term='+imdb,
  EZTV:type==='series'&&'https://eztvx.to/api/get-torrents?imdb_id='+imdb.slice(2)+'&limit=100',
  ThePirateBay:'https://apibay.org/q.php?q='+imdb
 }
 for(const name of selected){
  if(!direct.has(name))continue
  if(name in endpoints){
   if(name==='EZTV'&&endpoints[name])tasks.push(run(name,()=>eztv(endpoints[name],q,signal)))
   else if(endpoints[name])tasks.push(run(name,async()=>apiRows(name,JSON.parse(await read(endpoints[name],signal)),q)))
  }else tasks.push(run(name,async()=>lookup(name,await metadata,signal)))
 }
 return (await Promise.all(tasks)).flat()
}

export function catalogRows(j,selected,q){
 if(!Array.isArray(j.hits))throw Error('Invalid catalog response')
 return j.hits.slice(0,150).flatMap(hit=>{
  const source=aliases.get(norm(hit.trackerId||hit.tracker))
  if(!selected.includes(source)||!matches(hit.title,q))return []
  if(!hit.categoryId?.some(n=>n>=2000000&&n<4000000||n>=6000000&&n<7000000))return []
  if(/\.(?:exe|msi|scr|bat|zip|rar|7z)\b/i.test(hit.title))return []
  const torrent=hit.magnetUrl?.startsWith('magnet:')&&magnet(hit.magnetUrl)
  const extra=torrent&&torrent.infoHash===String(hit.hash).toLowerCase()?{sources:torrent.sources}:{}
  return row(source,hit.hash,hit.title,hit.liveSeeders??hit.seeders,hit.bytes,extra)
 })
}
async function catalog(selected,q,signal){
 const term=encodeURIComponent([q.name,q.code||q.year].filter(Boolean).join(' '))
 const trackers=selected.map(x=>x.toLowerCase()).join(',')
 const url='https://api.knaben.org/v2/search?q='+term+'&o=seeders&s=150&dead&t='+trackers
 return catalogRows(JSON.parse(await read(url,signal)),selected,q)
}
