import {isIPv4} from 'node:net'
import {lookup} from 'node:dns/promises'

// Fixed list of public UDP trackers from Stremio Desktop. Never send a
// provider-supplied hostname, title, torrent hash or passkey to a resolver.
export const trackerURLs=[
  "udp://explodie.org:6969/announce",
  "udp://open.tracker.cl:1337/announce",
  "udp://tracker.qu.ax:6969/announce",
  "udp://tracker.gmi.gd:6969/announce",
  "udp://tracker.opentrackr.org:1337/announce",
  "udp://open.stealth.si:80/announce",
  "udp://tracker.torrent.eu.org:451/announce",
  "udp://open.demonii.com:1337/announce",
  "udp://exodus.desync.com:6969/announce",
  "udp://tracker-udp.gbitt.info:80/announce",
  "udp://tracker.dler.org:6969/announce",
  "udp://tracker.bittor.pw:1337/announce"
]
const resolvers=['https://dns.google/resolve','https://cloudflare-dns.com/dns-query']

export function publicIPv4(ip){
  if(!isIPv4(ip))return false
  const [a,b,c]=ip.split('.').map(Number)
  return a>0&&a<224&&a!==10&&a!==127&&
    !(a===100&&b>=64&&b<=127)&&!(a===169&&b===254)&&
    !(a===172&&b>=16&&b<=31)&&!(a===192&&(b===168||b===0||b===88&&c===99))&&
    !(a===198&&(b===18||b===19||b===51&&c===100))&&!(a===203&&b===0&&c===113)
}

function publicResolver(read,now){
  const cache=new Map(),pending=new Map()
  async function query(name){
    for(const endpoint of resolvers){
      try{
        const r=await read(endpoint+'?name='+name+'&type=A',{
          redirect:'error',headers:{accept:'application/dns-json'},signal:AbortSignal.timeout(1700)
        })
        if(!r.ok){await r.body?.cancel();continue}
        const j=await r.json()
        if(j.Status!==0||j.Question?.[0]?.name?.replace(/\.$/,'')!==name)continue
        const a=j.Answer?.find(x=>x.type===1&&publicIPv4(x.data))
        if(a)return {ip:a.data,expires:now()+Math.min(1800,Math.max(1,Number(a.TTL)||1))*1000}
      }catch{}
    }
    return {expires:now()+15000}
  }
  return async function address(name){
    let value=cache.get(name)
    if(!value||value.expires<=now()){
      if(!pending.has(name))pending.set(name,query(name).then(v=>{
        cache.set(name,v)
        return v
      }).finally(()=>pending.delete(name)))
      value=await pending.get(name)
    }
    return value.ip
  }
}

// Used only with https.get({family:4}). Keep the original TLS host and
// certificate checks. Resolve only this fixed index, never a result URL.
export function indexLookup(read=fetch,system=lookup,delay=1100){
  const address=publicResolver(read,Date.now)
  return function resolve(name,options,callback){
    if(name!=='torrentio.strem.fun')return callback(Error('Unexpected index hostname'))
    let timer
    const local=system(name,{family:4}).then(x=>publicIPv4(x.address)?x.address:null).catch(()=>null)
    const slow=new Promise(done=>{timer=setTimeout(done,delay)})
    Promise.race([local,slow]).then(async ip=>{
      clearTimeout(timer)
      return ip||await address(name)
    }).then(ip=>{
      if(ip)callback(null,ip,4)
      else callback(Object.assign(Error('Index DNS unavailable'),{code:'EAI_AGAIN'}))
    },callback)
  }
}

export function trackerResolver(read=fetch,now=Date.now){
  const address=publicResolver(read,now)
  async function resolve(url){
    const u=new URL(url),ip=await address(u.hostname)
    if(ip)u.hostname=ip
    return u.href
  }
  return async function current(budget=1400){
    const result=new Map()
    const jobs=trackerURLs.map(async url=>{
      const address=await resolve(url)
      if(address!==url)result.set('tracker:'+url,'tracker:'+address)
    })
    let timer
    try{
      await Promise.race([Promise.all(jobs),new Promise(done=>{timer=setTimeout(done,budget)})])
    }finally{clearTimeout(timer)}
    return new Map(result)
  }
}

export function applyAddresses(sources,addresses){
  return [...new Set([...sources.map(s=>addresses.get(s)??s),...addresses.values()])]
}
