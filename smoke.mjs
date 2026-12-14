import {website} from './scraper.mjs'
const base='http://127.0.0.1:'+(process.env.PORT||7010)
for(const id of ['tt0063350','tt1254207','tt0055686:1:18','tt1727587','tt0807840']){
 const time=Date.now()
 const {streams}=await (await fetch(base+'/stream/'+(id.includes(':')?'series':'movie')+'/'+id+'.json')).json()
 const p=streams.filter(s=>s.infoHash)
 console.log(id,Date.now()-time,p.length,streams.length,JSON.stringify(p[0]?.title))
}
const html=await website({url:'https://archive.org/download/BigBuckBunny_328/'},{name:'Big Buck Bunny'},AbortSignal.timeout(20000))
console.log('HTML',html.map(x=>x.infoHash||x.url))
