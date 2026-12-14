import test from 'node:test'
import assert from 'node:assert/strict'
import {names,enabled,fullMask,indexRows,indexURL,catalogRows,apiRows,rssRows,htmlRows} from './providers.mjs'
import {server,rank} from './server.mjs'
const hash='a'.repeat(40)
const movie={name:'Open Movie',year:'2010',imdb:'tt1234567'}
const episode={name:'Open TV',season:2,episode:3,imdb:'tt1234567'}
test('all 24 provider bits and index records work independently',()=>{
 assert.equal(new Set(names).size,24)
 assert.deepEqual(enabled(fullMask),names)
 const streams=names.map((name,i)=>({infoHash:hash,fileIdx:i,title:'Title\n👤 9 💾 1.5 GB ⚙️ '+name,name:'Torrentio\n1080p'}))
 for(const [i,name] of names.entries()){
  const filter=enabled(1<<i)
  assert.deepEqual(filter,[name])
  assert.equal(indexURL(filter,'series','tt1234567:2:3'),'https://torrentio.strem.fun/providers='+name.toLowerCase()+'/stream/series/tt1234567:2:3.json')
  const matches=indexRows(streams,filter)
  assert.equal(matches.length,1)
  assert.equal(matches[0].fileIdx,i)
  assert.equal(matches[0].source,name)
  const [s]=rank(matches,'torrent')
  assert.equal(s.name,'Clearstream\n1080p')
  assert.equal(s.title,'Title\n👤 9 💾 1.5 GB ⚙️ '+name)
 }
})
test('exclude unknown, disabled and non-torrent index entries',()=>{
 const base={infoHash:hash,description:'Title\n⚙️ 1337x'}
 assert.equal(indexRows([base],['YTS']).length,0)
 assert.equal(indexRows([base,{title:'Not a torrent'},{infoHash:hash,title:'Title'}],names).length,1)
})
test('catalog filters tracker IDs, episodes and nonvideo categories',()=>{
 const hit={trackerId:'1337x',hash,categoryId:[2000000],title:'Open TV S02E03',bytes:200,liveSeeders:0,seeders:10}
 const results=catalogRows({hits:[hit,{...hit,trackerId:'unlisted'},{...hit,title:'Open TV S02E04'},{...hit,categoryId:[1000000]}]},names,episode)
 assert.equal(results.length,1)
 assert.equal(results[0].seeders,0)
})
test('YTS, EZTV and TPB restrict to requested identifiers',()=>{
 const item={hash,imdb_id:'1234567',season:'2',episode:'3',title:'Open TV S02E03'}
 assert.equal(apiRows('EZTV',{torrents:[item,{...item,episode:'4'}]},episode).length,1)
 const film={imdb_code:movie.imdb,title:movie.name,torrents:[{hash,quality:'720p'}]}
 assert.equal(apiRows('YTS',{status:'ok',data:{movies:[film,{...film,imdb_code:'tt0000000'}]}},movie).length,1)
 assert.equal(apiRows('ThePirateBay',[{imdb:movie.imdb,info_hash:hash,category:'201',name:'Open Movie 2010'}],movie).length,1)
})
test('RSS and HTML extraction use title and episode checks',()=>{
 const xml='<rss><item><title>Open Movie 2010</title><nyaa:infoHash>'+hash+'</nyaa:infoHash><nyaa:seeders>3</nyaa:seeders><nyaa:size>2 GiB</nyaa:size></item></rss>'
 assert.equal(rssRows(xml,movie)[0].behaviorHints.videoSize,2147483648)
 const html='<tr><td><a href="magnet:?xt=urn:btih:'+hash+'"></a><a href="/torrent/1">Open TV S02E03</a></td><td>40 MB</td><td><span class="green">12</span></td></tr>'
 assert.equal(htmlRows(html,episode,'Rutor')[0].seeders,12)
 assert.equal(htmlRows(html,movie,'Rutor').length,0)
})
test('source selection URL does not leak results across masks',async t=>{
 const app=server({entries:{tt1234567:[{infoHash:hash}]}})
 await new Promise(r=>app.listen(0,'127.0.0.1',r))
 t.after(()=>{app.close();app.closeAllConnections()})
 const get=async path=>fetch('http://127.0.0.1:'+app.address().port+path)
 const path='/stream/movie/tt1234567.json'
 assert.equal((await(await get('/p-0'+path)).json()).streams.length,1)
 assert.equal((await(await get('/only-0'+path)).json()).streams.length,0)
 assert.equal((await get('/only-1000000/manifest.json')).status,404)
 assert.equal((await get('/only-3fffff/quality/manifest.json')).status,200)
})
