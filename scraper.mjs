import {decodeTorrent} from './archive.mjs'

const video=/\.(mp4|mkv|avi|webm|mov|m4v|ts)$/i
const compact=s=>String(s??'').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'')
const initials=name=>name.split(' ').map(w=>w[0]).join('').toLowerCase()
const clean=s=>String(s??'').replace(/[\r\n\t]/g,' ').slice(0,260)
const unescape=s=>s.replace(/&amp;|&#38;|&#x26;/gi,'&').replace(/&quot;/gi,'"')
const tracker=t=>/^(?:https?|udp):\/\/[^ ]+$/i.test(t)
const safeUrl=(u,hosts)=>u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&hosts.some(h=>u.hostname===h||(h==='archive.org'&&u.hostname.endsWith('.archive.org')))

async function load(url,hosts,signal){
 for(let n=0;n<5;n++){
  const u=new URL(url)
  if(!safeUrl(u,hosts))throw Error('Disallowed host')
  let r
  try{r=await fetch(u,{signal,redirect:'manual'})}catch(e){if(n<2&&!signal.aborted)continue;throw e}
  if(r.status>=300&&r.status<400&&r.headers.has('location')){
   await r.body?.cancel()
   url=new URL(r.headers.get('location'),u)
   continue
  }
  if(!r.ok){await r.body?.cancel();throw Error('HTTP '+r.status)}
  let len=0
  const chunks=[]
  for await(const chunk of r.body){
   if((len+=chunk.length)>6000000)throw Error('Oversize response')
   chunks.push(chunk)
  }
  return Buffer.concat(chunks)
 }
 throw Error('Too many redirects')
}
async function archive(path,signal){
 return JSON.parse((await load('https://archive.org/'+path,['archive.org'],signal)).toString())
}
async function settle(jobs){
 return (await Promise.allSettled(jobs)).flatMap(r=>r.status==='fulfilled'?r.value:[])
}
export function links(html,base){
 const out=new Map()
 for(const m of html.replace(/<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi,'').matchAll(/<a\b([^>]{0,8192})>([\s\S]{0,2048}?)<\/a>/gi)){
  const href=m[1].match(/\bhref\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i)
  if(!href)continue
  try{
   const url=new URL(unescape(href[1]||href[2]||href[3]),base)
   const label=clean(unescape(m[2].replace(/<[^>]*>/g,''))).trim()
   if(url.protocol!=='magnet:'&&!/\.torrent$/i.test(url.pathname)&&!video.test(url.pathname)&&!/\btorrent\b/i.test(label))continue
   const seeds=m[1].match(/\bdata-seeders\s*=\s*["']?(\d{1,9})/i)
   out.set(url.href,{href:url.href,label,seeders:seeds?Number(seeds[1]):undefined})
   if(out.size>=60)break
  }catch{}
 }
 return [...out.values()]
}
function btih(x){
 if(/^[a-f0-9]{40}$/i.test(x))return x.toLowerCase()
 if(!/^[a-z2-7]{32}$/i.test(x))return
 let bits=''
 for(const ch of x.toUpperCase())bits+='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(ch).toString(2).padStart(5,'0')
 return bits.match(/.{4}/g).map(b=>parseInt(b,2).toString(16)).join('')
}
export function magnet(href){
 const p=new URL(href).searchParams
 const infoHash=p.getAll('xt').filter(t=>/^urn:btih:/i.test(t)).map(t=>btih(t.slice(9))).find(Boolean)
 if(!infoHash)return
 return {infoHash,title:clean(p.get('dn')),sources:[...p.getAll('tr').filter(tracker).slice(0,15).map(t=>'tracker:'+t),'dht:'+infoHash],
  behaviorHints:{videoSize:Number(p.get('xl'))||undefined}}
}
export function matches(text,q,verified=false){
  const extras=/(?:^|[\W_])(sample|trailer|extras?|featurette|documentary|making[ ._-]of|behind[ ._-]the[ ._-]scenes|teaser|commentary|outtakes|bloopers|interview|storyboard|deleted[ ._-]scenes|soundtrack)(?:[\W_]|$)/i.exec(text)
 if(extras&&!compact(q.name+' '+(q.episodeName||'')).includes(compact(extras[1])))return false
 const codes=[...text.matchAll(/(?:^|[^a-z0-9])(?:s(\d{1,4})[ ._-]*e(\d{1,5})|(\d{1,3})x(\d{1,4}))(?!\d)/ig)]
 if(!verified&&!compact(text).includes(compact(q.name))&&!(q.code&&q.name.split(' ').length>=3&&compact(text).startsWith(initials(q.name))&&compact(text).includes(compact(q.episodeName))))return false
 if(q.season!==undefined){
  if(codes.length)return codes.every(m=>Number(m[1]??m[3])===q.season&&Number(m[2]??m[4])===q.episode)
  return !!q.episodeName&&compact(q.episodeName).length>=6&&compact(text).includes(compact(q.episodeName))
 }
 const year=text.replaceAll('_',' ').match(/\b(19\d{2}|20\d{2})\b/)?.[1]
 return !codes.length&&(!year||!q.year||year===q.year)
}
export function torrentRows(t,q,source,verified=false,seeders){
 const rows=[]
 const mixedPack=t.files.filter(f=>video.test(f.path.join("/"))).length>1
 for(const [fileIdx,f] of t.files.entries()){
  const filename=f.path.join('/')
  if(!video.test(filename)||!matches(t.name+' '+filename,q,verified))continue
  rows.push({mixedPack,infoHash:t.infoHash,fileIdx,title:t.name||filename,source,seeders,
   sources:[...t.trackers.filter(tracker).slice(0,15).map(u=>'tracker:'+u),'dht:'+t.infoHash],
   behaviorHints:{filename,videoSize:f.length}})
 }
 return rows.sort((a,b)=>b.behaviorHints.videoSize-a.behaviorHints.videoSize).slice(0,5)
}
export async function website(site,q,signal){
 const vars={...q,query:[q.name,q.code||q.year].filter(Boolean).join(' ')}
 const url=site.url.replace(/\{(\w+)\}/g,(_,k)=>encodeURIComponent(vars[k]??''))
 const hosts=[new URL(site.url).hostname,...(site.hosts||[])]
 const source=site.name||hosts[0]
 const candidates=site.kind==='link'?[{href:url,label:site.title||''}]:links((await load(url,hosts,signal)).toString(),url)
 const selected=candidates.filter(c=>c.href.startsWith('magnet:')||safeUrl(new URL(c.href),hosts))
 selected.sort((a,b)=>Number(matches(b.label,q))-Number(matches(a.label,q)))
 return settle(selected.slice(0,12).map(async({href,label,seeders})=>{
  const u=new URL(href)
  if(u.protocol==='magnet:'){
   const s=magnet(href)
   if(!s)return []
   s.title=s.title||label
   if(!matches(s.title,q)||q.code&&!/(?:s\d+[\W_]*e\d+|\d+x\d+)/i.test(s.title))return []
   return [{...s,source,seeders}]
  }
  if(video.test(u.pathname)){
   const filename=decodeURIComponent(u.pathname.split('/').pop())
   return matches(label+' '+filename,q)?[{url:href,title:label||filename,source,behaviorHints:{filename}}]:[]
  }
  const t=decodeTorrent(await load(href,hosts,signal))
  return torrentRows(t,q,source,false,seeders)
 }))
}

async function archiveItem(doc,q,signal){
 const id=doc.identifier
 if(!/^[\w.-]+$/.test(id))return []
 const j=await archive('metadata/'+id,signal)
 if(!/^https?:\/\/creativecommons\.org\/(?:licenses|publicdomain)\//i.test(j.metadata.licenseurl)||j.is_dark||j.metadata['access-restricted-item']==='true')return []
 const name=q.episodeName||q.name
 if(q.code&&!compact([id,j.metadata.description,j.metadata.subject,j.metadata.title].join(' ')).includes(compact(q.name))&&!(initials(q.name).length>=3&&compact(id).startsWith(initials(q.name))) )return []
 const base='https://archive.org/download/'+id+'/'
 const mirror=/^[\w.-]+\.archive\.org$/.test(j.d1)&&/^\/\d+\/items\/[\w.-]+$/.test(j.dir)?'https://'+j.d1+j.dir+'/':base
 const source='Internet Archive'
 const files=j.files.filter(f=>video.test(f.name)&&!f.private&&matches(name+' '+f.name,q,true)&&(!q.seconds||!Number(f.length)||Math.abs(Number(f.length)-q.seconds)<Math.max(60,q.seconds*0.22)))
 const rows=files.slice(0,3).map(f=>({title:f.name,url:base+encodeURIComponent(f.name),source,behaviorHints:{filename:f.name,videoSize:Number(f.size)}}))
 const tor=j.files.find(f=>f.name.endsWith('.torrent')&&!f.private)
 if(tor){
  for(const root of new Set([mirror,base])){
   try{
    const t=decodeTorrent(await load(root+encodeURIComponent(tor.name),['archive.org'],signal))
    const allowed=new Set(files.map(f=>f.name))
    const matched=torrentRows(t,{...q,episodeName:q.code?name:undefined},source,true).filter(s=>allowed.has(s.behaviorHints.filename))
    rows.unshift(...matched)
    break
   }catch{if(signal.aborted)break}
  }
 }
 return rows
}
async function findArchive(q,signal){
 const term=q.episodeName||q.name
 if(q.code&&(!q.episodeName||compact(term).length<6))return []
 const query='mediatype:movies AND title:"'+term.replace(/["\\]/g,' ')+'" AND licenseurl:*'
 const j=await archive('advancedsearch.php?q='+encodeURIComponent(query)+'&output=json&rows=25&fl[]=identifier&fl[]=title&fl[]=year&sort[]=downloads+desc',signal)
 const docs=j.response.docs.filter(d=>{
  const title=compact(d.title)
  return (title===compact(term)||title===compact(q.name+term)||title===compact(term+q.year))&&matches(d.title,q,true)
 })
 return settle(docs.slice(0,4).map(d=>archiveItem(d,q,signal)))
}
export async function resolveQuery(type,id,signal=AbortSignal.timeout(6000)){
 const [imdb,s,e]=id.split(':')

 const meta=JSON.parse((await load('https://v3-cinemeta.strem.io/meta/'+type+'/'+imdb+'.json',['v3-cinemeta.strem.io'],signal)).toString()).meta
 if(!meta?.name)throw Error('Missing title')
 const q={imdb,name:meta.name,year:String(meta.year||meta.releaseInfo||'').slice(0,4)}
 if(!s&&/^\d+ min/.test(meta.runtime))q.seconds=parseInt(meta.runtime)*60
 if(s)Object.assign(q,{season:+s,episode:+e,code:'S'+s.padStart(2,'0')+'E'+e.padStart(2,'0'),episodeName:meta.videos?.find(v=>v.id===id)?.name})
 return q
}
export async function discover(config,type,id,query=resolveQuery(type,id)){
 const signal=AbortSignal.timeout(9500)
 const q=await query
 const searches=(config.websites||[]).filter(x=>!x.id||x.id===id).slice(0,6).map(site=>website(site,q,signal))
 if(config.archiveSearch)searches.push(findArchive(q,signal))
 return settle(searches)
}
