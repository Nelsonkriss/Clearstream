import test from 'node:test'
import assert from 'node:assert/strict'
import {links,magnet,matches,torrentRows,website} from './scraper.mjs'
import {decodeTorrent} from './archive.mjs'
import {rank} from './server.mjs'
const q={name:'Test Show',season:2,episode:1,code:'S02E01',episodeName:'The First Day'}
const hash='ac'.repeat(20)
const href='magnet:?xt=urn:btih:'+hash+'&dn=Test.Show.S02E01.1080p&xl=1610612736&tr=udp%3A%2F%2Ftracker.example%3A80'
test('HTML links, escaped query strings, base32 and duplicates',()=>{
 const html='<a data-seeders="14" href="'+href.replaceAll('&','&amp;')+'">Download</a><a href="../file.torrent">file</a><a href="../file.torrent">duplicate</a><script><a href="fake.mp4">ad</a></script>'
 const a=links(html,'https://example.org/x/')
 assert.equal(a.length,2)
 assert.equal(a[0].seeders,14)
 assert.equal(a[1].href,'https://example.org/file.torrent')
 assert.equal(magnet(a[0].href).sources[0],'tracker:udp://tracker.example:80')
 assert.equal(magnet('magnet:?xt=urn:btih:'+'A'.repeat(32)).infoHash,'0'.repeat(40))
 assert.equal(magnet('magnet:?xt=urn:btih:bad'),undefined)
})
test('release card and episode filtering',async()=>{
 const site={name:'Test',url:href,kind:'link'}
 const rows=await website(site,q)
 assert.equal(rows.length,1)
 assert.equal((await website(site,{...q,episode:10})).length,0)
 const [s]=rank([{...rows[0],seeders:14}],'torrent')
 assert.equal(s.name,'Clearstream\n1080p')
 assert.equal(s.title,'Test.Show.S02E01.1080p\n👤 14 💾 1.5 GB ⚙️ Test')
})
test('select exact file in season pack and skip extras',()=>{
 const files=['sample.S02E01.mp4','S02E10.mp4','2x01.mkv','S01E01.mkv','README'].map(name=>({path:[name],length:2000}))
 const rows=torrentRows({name:'Test Show',files,infoHash:hash,trackers:[]},q,'test')
 assert.deepEqual(rows.map(r=>r.fileIdx),[2])
 assert.equal(matches('Sintel_Documentary_by_Ali.avi',{name:'Sintel'}),false)
 assert.equal(matches('Sintel.2012.avi',{name:'Sintel',year:'2010'}),false)
})
test('single file torrent without trackers',()=>{
 const t=decodeTorrent(Buffer.from('d4:infod6:lengthi100e4:name8:test.mp4ee'))
 assert.equal(t.files[0].path[0],'test.mp4')
 assert.deepEqual(t.trackers,[])
})
test('only allow configured download hosts',async()=>{
 await assert.rejects(website({url:'http://127.0.0.1/'},q),/Disallowed/)
})
test('file resolution overrides pack label',()=>{
 const [s]=rank([{title:'Movie_1080p',infoHash:hash,behaviorHints:{filename:'Movie_720p.mkv'}}],'torrent')
 assert.equal(s.name,'Clearstream\n720p')
})
