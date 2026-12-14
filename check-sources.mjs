const base='http://127.0.0.1:'+(process.env.PORT||7010)
for(const id of process.argv.slice(2)){
 const path='/stream/'+(id.includes(':')?'series':'movie')+'/'+id+'.json'
 const r=await fetch(base+path,{headers:{'x-clearstream-preview':'1'}})
 const {streams,report}=await r.json()
 console.log(id,streams.length,report,streams.filter(x=>!x.title.includes('Internet Archive')).slice(0,2).map(x=>x.title))
}
