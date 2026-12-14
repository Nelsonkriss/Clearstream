// Store unranked rows per service so a transient failure on one index
// cannot erase the other services or extend old data's maximum lifetime.
export function searchCache({now=Date.now,grace=4000,limit=128}={}){
 const cache=new Map(), pending=new Map()
 const maxAge=15*60_000
 function snapshot(groups){
  const rows=[],report={}
  for(const [name,g] of groups){
   if(now()-g.time<maxAge)rows.push(...g.rows)
   if(g.status)report[name]=g.status
  }
  return {rows,report}
 }
 return function search(key,load,waitFull=false){
  const hit=cache.get(key)
  if(hit?.freshUntil>now())return Promise.resolve(snapshot(hit.groups))
  const stale=hit&&snapshot(hit.groups)
  let task=pending.get(key)
  if(!task){
   const groups=new Map()
   let timer,release,early=false
   const first=new Promise(resolve=>{release=resolve})
   function publish(name,rows,status){
    const previous=hit?.groups.get(name)
    if(status?.error&&previous?.rows.length&&now()-previous.time<maxAge){
     const saved={...status,cached:true,matches:previous.rows.length,sources:previous.status?.sources}
     groups.set(name,{...previous,status:saved})
    }else groups.set(name,{rows,status,time:now()})
    maybeRelease()
   }
   function maybeRelease(){
    if(!early||!groups.has('index')||!groups.has('catalog'))return
    const current=snapshot(groups)
    if(current.rows.some(s=>s?.infoHash)){
     early=false
     release(current)
    }
   }
   // Only slow secondary services may finish after the Stremio response.
   // Setup-page diagnostics always wait for the full first search.
   timer=setTimeout(()=>{early=true;maybeRelease()},grace)
   const full=Promise.resolve().then(()=>load(publish)).then(()=>{
    const result=snapshot(groups)
    const retryIndex=result.report.index?.error||result.report.catalog?.error
    const ttl=!result.rows.length?10000:retryIndex?15000:180000
    cache.delete(key)
    if(cache.size>=limit)cache.delete(cache.keys().next().value)
    cache.set(key,{freshUntil:now()+ttl,groups})
    return result
   }).finally(()=>{clearTimeout(timer);pending.delete(key)})
   task={full,first:Promise.race([first,full])}
   // A background refresh may outlive all waiting HTTP requests.
   task.first.catch(()=>{})
   pending.set(key,task)
  }
  if(stale?.rows.length&&!waitFull)return Promise.resolve({...stale,refreshing:true})
  return waitFull?task.full:task.first
 }
}
