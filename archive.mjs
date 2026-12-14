import {createHash} from 'node:crypto'
import {Readable} from 'node:stream'
import {pipeline} from 'node:stream/promises'

export function decodeTorrent(buf){
 let pos=0,infoHash
 function read(depth=0){
  if(depth>25||pos>=buf.length)throw Error('Bad torrent')
  const tag=String.fromCharCode(buf[pos])
  if(tag==='d'||tag==='l'){
   pos++
   const obj=tag==='d'?Object.create(null):[]
   while(buf[pos]!==101){
    if(tag==='l')obj.push(read(depth+1))
    else{
     const key=read(depth+1).toString()
     const start=pos
     obj[key]=read(depth+1)
     if(!depth&&key==='info')infoHash=createHash('sha1').update(buf.subarray(start,pos)).digest('hex')
    }
   }
   pos++;return obj
  }
  const integer=tag==='i'
  if(integer)pos++
  const end=buf.indexOf(integer?101:58,pos)
  if(end<=pos)throw Error('Bad length')
  const n=Number(buf.toString('ascii',pos,end))
  pos=end+1
  if(!Number.isSafeInteger(n)||n<0)throw Error('Bad number')
  if(integer)return n
  if(pos+n>buf.length)throw Error('Truncated string')
  return buf.subarray(pos,pos+=n)
 }
 const torrent=read()
 if(!infoHash||!torrent.info||pos!==buf.length)throw Error('Missing file list')
 const name=torrent.info.name?.toString()||''
 const files=torrent.info.files??[{path:[name],length:torrent.info.length}]
 if(!Array.isArray(files)||!files.length||files.some(f=>!Array.isArray(f.path)||!Number.isSafeInteger(f.length)))throw Error('Invalid files')
 const trackers=[...new Set([torrent.announce,...(torrent['announce-list']||[]).flat()].filter(Boolean).map(x=>x.toString()))]
 return {infoHash,files,name,announce:trackers[0],trackers}
}

const items={'tt1254207':'BigBuckBunny_328','tt0055686:1:18':'TLS_Lucy_And_Viv_Put_In_A_Shower'}
const videos=new Map()
async function get(urls,headers={},ms=12000){
 for(const url of urls){
  try{
   const r=await fetch(url,{headers,signal:AbortSignal.timeout(ms)})
   if(r.ok&&(!headers.Range||r.status===206))return r
   await r.body?.cancel()
  }catch{}
 }
 throw Error('Archive unavailable')
}
export async function refresh(entries,port){
 await Promise.all(Object.entries(items).map(async([id,item])=>{
  try{
   const metadata='https://archive.org/metadata/'+item
   const j=await (await get([metadata,metadata])).json()
   if(!/^[a-z0-9.-]+\.archive\.org$/.test(j.d1)||!/^\/\d+\/items\/[\w-]+$/.test(j.dir))throw Error('Invalid mirror')
   const urls=name=>['https://'+j.d1+j.dir+'/','https://archive.org/download/'+item+'/'].map(base=>base+encodeURIComponent(name))
   const video=j.files.find(x=>x.name.endsWith('.mp4'))
   const file=j.files.find(x=>x.name.endsWith('.torrent'))
   const title=j.metadata.title+' | Internet Archive'
   videos.set(id,{urls:urls(video.name),size:Number(video.size)})
   const rows=[{title,url:'http://127.0.0.1:'+port+'/media/'+id+'.mp4',behaviorHints:{filename:video.name,videoSize:Number(video.size)}}]
   // Preserve configured fallbacks after Archive initializes.
   entries[id]=rows.concat(entries[id]||[])
   const response=await get(urls(file.name))
   const buf=Buffer.from(await response.arrayBuffer())
   if(buf.length>4000000||createHash('md5').update(buf).digest('hex')!==file.md5)throw Error('Torrent checksum failed')
   const torrent=decodeTorrent(buf)
   const fileIdx=torrent.files.findIndex(f=>f.path.join('/')===video.name&&f.length===Number(video.size))
   if(fileIdx<0)throw Error('No matching torrent file')
   entries[id].push({title,infoHash:torrent.infoHash,fileIdx,sources:['tracker:'+torrent.announce,'dht:'+torrent.infoHash]})
   console.log(id,torrent.infoHash,fileIdx,video.name)
  }catch(e){console.warn(id,e.message)}
 }))
}
export async function media(req,res,id){
 const v=videos.get(id)
 if(!v){res.writeHead(404);res.end();return}
 const headers={'Content-Type':'video/mp4','Accept-Ranges':'bytes','Access-Control-Allow-Origin':'*','Content-Length':v.size}
 if(req.method==='HEAD'){res.writeHead(200,headers);res.end();return}
 const range=req.headers.range
 if(range&&!/^bytes=\d+-\d*$/.test(range)){res.writeHead(416);res.end();return}
 try{
  const r=await get(v.urls,range?{Range:range}:{},3600000)
  if(r.headers.has('content-range'))headers['Content-Range']=r.headers.get('content-range')
  headers['Content-Length']=r.headers.get('content-length')||v.size
  res.writeHead(r.status,headers)
  await pipeline(Readable.fromWeb(r.body),res)
 }catch{if(!res.headersSent)res.writeHead(502);res.end()}
}
