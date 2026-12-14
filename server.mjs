import {gather,enabled,fullMask,names,direct,indexReader} from './providers.mjs'
import {discover,resolveQuery} from './scraper.mjs'
import {refresh,media} from './archive.mjs'
import {createServer} from 'node:http'
import {readFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import {trackerResolver,applyAddresses} from './tracker-dns.mjs'
import {searchCache} from './search-cache.mjs'

const manifest = {
  id:'local.clearstream.ranker', version:'0.3.0', name:'Clearstream',
  description:'Ranked movie and episode streams from your configured sources.',
  types:['movie','series'], resources:['stream'], idPrefixes:['tt'], catalogs:[]
}

// A DHT-only list replaces Stremio's default trackers. Omit it for public
// results. Supplement explicit public lists with locally effective trackers.
const extraTrackers=['explodie.org:6969','tracker.gmi.gd:6969','open.tracker.cl:1337','tracker.qu.ax:6969']
  .map(host=>'tracker:udp://'+host+'/announce')
function publicTrackers(candidates){
  // Stremio creates a single peer search per hash, even for different file indexes.
  const groups=new Map()
  for(const {publicIndex,stream} of candidates){
    if(!publicIndex||!stream.infoHash)continue
    const trackers=groups.get(stream.infoHash)||new Set()
    for(const src of stream.sources||[])if(src.startsWith('tracker:'))trackers.add(src)
    groups.set(stream.infoHash,trackers)
  }
  return groups
}
function peerSources(stream,shared,addresses){
  const trackers=new Set([...shared,...(stream.sources||[]).filter(x=>x.startsWith('tracker:'))])
  if(!trackers.size&&!addresses?.size){delete stream.sources;return}
  stream.sources=['dht:'+stream.infoHash,...new Set([...extraTrackers,...trackers])]
  if(addresses?.size)stream.sources=applyAddresses(stream.sources,addresses)
}

// Only read existing sessions. Never start a torrent to populate a preview.
export async function sessionHealth(read=fetch){
  const result=new Map()
  try{
    const res=await read('http://127.0.0.1:11470/stats.json',{redirect:'error',signal:AbortSignal.timeout(450)})
    if(!res.ok){await res.body?.cancel();return result}
    const chunks=[]
    let size=0
    for await(const chunk of res.body){
      if((size+=chunk.length)>6000000)return result
      chunks.push(chunk)
    }
    for(const s of Object.values(JSON.parse(Buffer.concat(chunks)))){
      if(!/^[a-f0-9]{40}$/.test(s?.infoHash)||!Number.isSafeInteger(s.peers)||s.swarmPaused)continue
      if(s.peers>0&&s.files?.length)result.set(s.infoHash,s.peers)
      else if(s.peers===0&&s.peerSearchRunning&&!s.downloadSpeed){
        const repeated=s.sources?.some(x=>x.numRequests>=2)
        const noMetadata=!s.files?.length&&!s.downloaded
        const stalled=s.selections?.length&&s.connectionTries>0&&repeated
        if(stalled||(noMetadata&&(s.connectionTries>0||repeated||s.sources?.length===1)))result.set(s.infoHash,0)
      }
    }
  }catch{} // The desktop client may be closed or running on another port.
  return result
}

export function rank(rows, profile, health=new Map(), addresses) {
  const candidates = []
  for (const s of rows) {
    if (!s || typeof s !== 'object') continue
    const title = [s.name,s.description || s.title].filter(x=>typeof x==='string').join(' · ').slice(0,500)
    const details=((s.behaviorHints?.filename||"")+" "+(s.mixedPack?"":title)+" "+(s.qualityHint||"")).replaceAll("_"," ")
    const resolution = Number(details.match(/\b(2160|1080|720|480|360)p?\b/i)?.[1]) || (/\b(4k|uhd)\b/i.test(details)?2160:0)
    let key, data, kind
    if (typeof s.infoHash==='string' && /^[a-f0-9]{40}$/i.test(s.infoHash)) {
      if (profile==='direct') continue
      if (s.fileIdx!==undefined && (!Number.isSafeInteger(s.fileIdx)||s.fileIdx<0)) continue
      const infoHash = s.infoHash.toLowerCase()
      key = infoHash+':'+(s.fileIdx??'auto')
      kind='P2P'
      data={infoHash,fileIdx:s.fileIdx}
      if(Array.isArray(s.sources)) data.sources=s.sources.filter(x=>typeof x==='string' && /^(tracker:|dht:)/.test(x))
    } else if (/^http:\/\/127\.0\.0\.1:\d+\/media\/tt[\d:]+\.mp4$/.test(s.url)) {
      key=s.url
      kind='Archive'
      data={url:s.url}
    } else if (typeof s.url==='string' && /^https:\/\//i.test(s.url) && URL.canParse(s.url)) {
      key=s.url
      kind='HTTPS'
      data={url:s.url}
    } else if(typeof s.ytId==='string' && /^[\w-]{11}$/.test(s.ytId)) {
      key='yt:'+s.ytId
      kind='YouTube'
      data={ytId:s.ytId}
    } else continue
    if (s.behaviorHints?.proxyHeaders) continue
    const {filename,videoSize,notWebReady,bingeGroup}=s.behaviorHints||{}
    data.behaviorHints={filename,videoSize,notWebReady,bingeGroup}
    const quality=[resolution===2160?'4k':resolution?resolution+'p':'',/\b(?:DV|Dolby[ .]Vision)\b/i.test(details)?'DV':'',/\bHDR(?:10)?\b/i.test(details)?'HDR':''].filter(Boolean).join(' ')
    const seeds=Number.isSafeInteger(s.seeders)&&s.seeders>=0?s.seeders:null
    const unit=videoSize>0?Math.max(0,Math.min(4,Math.floor(Math.log(videoSize)/Math.log(1024)))):0
    const stats=[seeds!==null?'👤 '+seeds:'',Number.isSafeInteger(videoSize)&&videoSize>0?'💾 '+Number((videoSize/1024**unit).toFixed(2))+' '+['B','kB','MB','GB','TB'][unit]:'','⚙️ '+(s.source||kind)].filter(Boolean).join(' ')
    const peers=data.infoHash&&health.get(data.infoHash)
    const live=peers===0?'No peers connected':peers>0?peers+' connected peer'+(peers===1?'':'s'):''
    const display=[live,title,filename&&!title.includes(filename)?filename:'',stats].filter(Boolean).join('\n')
    let score=resolution+(seeds===0?-2300:0)+Math.min(99,Math.log2(1+(seeds||0))*4)+(profile==='balanced'&&kind!=='P2P'?3000:0)
    if(profile==='torrent'&&kind==='P2P'){
      const availability=peers===0?-2000:peers>0?6000:seeds===0?-1000:seeds===null?2600:3600
      const seedScore=100*Math.log2(1+Math.min(1000,seeds||0))
      const sizeCost=videoSize>0?Math.min(700,90*Math.log2(1+videoSize/(512*1024**2))):180
      score=availability+seedScore-sizeCost+Math.min(resolution,1080)/12
    }
    const name='Clearstream\n'+(kind==='P2P'?(quality||'P2P'):[quality,kind].filter(Boolean).join(' '))
    // Sending both title and its description alias hides the cards in Stremio Desktop.
    candidates.push({key,score,publicIndex:names.includes(s.source),stream:{...data,name,title:display}})
  }
  // An automatic file pick adds no new option when the same public torrent
  // already has an exact match. Keep all explicit file choices and trackers.
  const exact=new Set(candidates.filter(c=>c.publicIndex&&c.stream.fileIdx!==undefined).map(c=>c.stream.infoHash))
  const unique=new Map()
  for(const c of candidates.sort((a,b)=>b.score-a.score)) {
    if(c.publicIndex&&c.stream.fileIdx===undefined&&exact.has(c.stream.infoHash))continue
    if(!unique.has(c.key)) unique.set(c.key,c.stream)
    else if(c.stream.sources) {
      const first=unique.get(c.key)
      first.sources=[...new Set([...(first.sources||[]),...c.stream.sources])]
    }
  }
  const trackers=publicTrackers(candidates)
  const publicKeys=new Set(candidates.filter(c=>c.publicIndex).map(c=>c.key))
  return [...unique.entries()].slice(0,150).map(([key,stream])=>{
    if(stream.infoHash&&publicKeys.has(key))peerSources(stream,trackers.get(stream.infoHash),addresses)
    return stream
  })
}

async function lookup(base,type,id,timeout) {
  const url=new URL(base)
  if(url.protocol!=='https:' && !(url.protocol==='http:' && url.hostname==='127.0.0.1')) throw Error('Invalid provider')
  url.pathname=url.pathname.replace(/\/manifest\.json$|\/$/,'')+'/stream/'+type+'/'+id+'.json'
  const res=await fetch(url,{signal:AbortSignal.timeout(timeout),redirect:'error'})
  if(!res.ok) { await res.body?.cancel(); throw Error('Provider status '+res.status) }
  let size=0
  const chunks=[]
  for await (const chunk of res.body) {
    if((size+=chunk.length)>2000000) throw Error('Response too large')
    chunks.push(chunk)
  }
  const {streams}=JSON.parse(Buffer.concat(chunks))
  if(!Array.isArray(streams)) throw Error('Invalid provider response')
  return streams.slice(0,500)
}

export function server(config,timeout=2500) {
  const {entries={},providers=[]}=config
  const resolveTrackers=config.trackerDNS?trackerResolver():null
  const readIndex=config.indexDNS?indexReader():undefined
  const search=searchCache()
  async function collect(type,id,mask,only,preview) {
    const key=String(only)+'/'+mask+'/'+type+'/'+id
    const result=await search(key,async publish=>{
      const selected=enabled(mask)
      const extras=!only&&(config.archiveSearch||config.websites?.length)
      const query=extras||selected.length?resolveQuery(type,id):null
      query?.catch(()=>{})
      async function add(name,job){
        try{const rows=await job;publish(name,rows,{matches:rows.length})}
        catch(e){publish(name,[],{error:e.name})}
      }
      const tasks=only?[]:providers.map((p,i)=>add('custom'+i,lookup(p,type,id,timeout)))
      if(selected.length)tasks.push(gather(selected,type,id,query,{},readIndex,publish))
      if(extras)tasks.push(add('extras',discover(config,type,id,query)))
      await Promise.all(tasks)
    },preview)
    // The Archive relay can finish initializing after a cached lookup.
    return only?result:{...result,rows:result.rows.concat(entries[id]||[])}
  }
  return createServer(async(req,res)=>{
    function send(status,obj,html=false){
      res.writeHead(status,{'Access-Control-Allow-Origin':'*','Cache-Control':'no-store',
        'Content-Type':(html?'text/html':'application/json')+'; charset=utf-8'})
      res.end(html?obj:JSON.stringify(obj))
    }
    try {
      if(req.method==='OPTIONS') return send(204,{})
      const video=req.url.match(/^\/media\/(tt[\d:]+)\.mp4$/)
      if(video && ['GET','HEAD'].includes(req.method))return media(req,res,video[1])
      if(req.method!=='GET') return send(405,{})
      let path=decodeURIComponent(req.url.split('?')[0])
      if(path==='/') return send(200,readFileSync(new URL('index.html',import.meta.url),'utf8'),true)
      const defaultMask=config.indexedSources?fullMask:0
      if(path==='/providers.json')return send(200,{names,direct:[...direct],defaultMask})
      const prefix=path.match(/^\/(?:p|only)-([0-9a-f]{1,6})\//)
      const only=path.startsWith('/only-')
      const mask=prefix?parseInt(prefix[1],16):defaultMask
      if(mask>fullMask)return send(400,{})
      if(prefix)path=path.slice(prefix[0].length-1)
      const match=path.match(/^\/(?:(torrent|balanced|quality|direct)\/)?(manifest|stream\/(movie|series)\/(tt\d{7,10}(?::\d{1,4}:\d{1,5})?))\.json$/)
      if(!match) return send(404,{})
      const [,profile='torrent',route,type,id]=match
      if(route==='manifest') return send(200,{...manifest,name:manifest.name+' · '+profile})
      if((type==='series')!==id.includes(':')) return send(400,{streams:[]})
      const activeMask=profile==='direct'?0:mask
      const addresses=activeMask&&resolveTrackers?resolveTrackers():undefined
      const result=await collect(type,id,activeMask,only,req.headers['x-clearstream-preview']==='1')
      const local=!req.headers.origin||['https://web.stremio.com','http://'+req.headers.host].includes(req.headers.origin)
      const health=config.localPeerStatus&&local&&result.rows.some(s=>s?.infoHash)&&profile!=='direct'?await sessionHealth():undefined
      const streams=rank(result.rows,profile,health,await addresses)
      if(req.headers['x-clearstream-preview']==='1')return send(200,{streams,report:result.report})
      return send(200,{streams})
    } catch(e){send(e instanceof URIError?400:500,{streams:[]})}
  })
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const config=JSON.parse(readFileSync(new URL('sources.json',import.meta.url),'utf8'))
  const port=Number(process.env.PORT||7010)
  refresh(config.entries??={},port); server(config).listen(port,'127.0.0.1',()=>console.log('Clearstream http://127.0.0.1:'+port))
}
