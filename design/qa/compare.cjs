// npm install --save-dev pngjs@7.0.0 in the host project, then run with Node.
// Example: node design/qa/compare.cjs artifacts/actual 01 14 45 52 53
const fs=require('node:fs'),path=require('node:path'),{PNG}=require('pngjs')
const dir=path.resolve(__dirname,'..')
const tests=JSON.parse(fs.readFileSync(path.join(dir,'screens.json'),'utf8'))
const [input,...ids]=process.argv.slice(2)
if(!input)throw Error('Provide a directory of product screenshots named like design/png/*.png')
const folder=fs.realpathSync(input)
if(folder===fs.realpathSync(path.join(dir,'png')))throw Error('Capture the product separately. Never compare the reference directory to itself.')
const subset=tests.filter(t=>!ids.length||ids.includes(t.id))
if(!subset.length||ids.some(id=>!subset.some(t=>t.id===id)))throw Error('Use two-digit IDs from 01 to 54.')
const dest=path.join(folder,'comparison')
fs.mkdirSync(dest,{recursive:true})
let report=[]
for(const t of subset){
 const file=path.join(folder,t.file),diffFile=path.join(dest,t.file)
 let r={id:t.id,file:t.file,status:'UNVERIFIED'}
 try{
 if(!fs.existsSync(file))throw Error('Missing capture')
 let a=PNG.sync.read(fs.readFileSync(path.join(dir,'png',t.file))),b=PNG.sync.read(fs.readFileSync(file))
 if(a.width!==b.width||a.height!==b.height){r.status='SIZE';r.expected=[a.width,a.height];r.got=[b.width,b.height]}
 else{
 let d=new PNG({width:a.width,height:a.height}),changed=0,large=0
 for(let j=0;j<a.data.length;j+=4){
 let gap=Math.max(...[0,1,2,3].map(c=>Math.abs(a.data[j+c]-b.data[j+c])))
 if(gap>0)changed++
 if(gap>16)large++
 d.data[j]=gap?255:a.data[j]*.25
 d.data[j+1]=gap?Math.min(190,255-gap*3):a.data[j+1]*.25
 d.data[j+2]=gap?115:a.data[j+2]*.25
 d.data[j+3]=255
 }
 r.status=changed?'DIFF':'EXACT'
 r.changedPixels=changed;r.pixelsOver16=large;r.ratio=changed/(a.width*a.height)
 if(changed)fs.writeFileSync(diffFile,PNG.sync.write(d))
 }
 }catch(e){r.error=e.message}
 report.push(r)
}
fs.writeFileSync(path.join(dest,'report.json'),JSON.stringify(report,null,2))
console.table(report.map(({id,status,changedPixels,pixelsOver16})=>({id,status,changedPixels,pixelsOver16})))
if(report.some(r=>r.status!=='EXACT'))process.exitCode=1

