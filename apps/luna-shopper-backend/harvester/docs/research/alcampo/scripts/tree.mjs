import fs from 'node:fs';
const j = JSON.parse(fs.readFileSync('raw/categories-plain.json'));
let nodes=0, leaves=[], maxd=0; const byDepth={};
const keys=new Set();
function walk(n,d,path){ nodes++; maxd=Math.max(maxd,d); byDepth[d]=(byDepth[d]||0)+1; Object.keys(n).forEach(k=>keys.add(k));
  const p=[...path,n.name]; if(!n.childCategories?.length) leaves.push({id:n.retailerCategoryId,uuid:n.categoryId,count:n.productCount,path:p.join(' > '),d}); else n.childCategories.forEach(c=>walk(c,d+1,p)); }
j.forEach(n=>walk(n,1,[]));
console.log({nodes,leaves:leaves.length,maxd,byDepth,keys:[...keys]});
console.log('top:'); j.forEach(n=>console.log(' ',n.retailerCategoryId,n.name,n.productCount,n.childCategories.length));
const sumLeaves=leaves.reduce((a,l)=>a+(l.count||0),0); console.log('sum leaf counts',sumLeaves, 'sum top', j.reduce((a,n)=>a+n.productCount,0));
const big=leaves.filter(l=>l.count>300).sort((a,b)=>b.count-a.count); console.log('leaves>300',big.length, big.slice(0,15).map(l=>l.count+' '+l.id+' '+l.path));
const hist={'0':0,'1-50':0,'51-300':0,'301-1000':0,'>1000':0}; leaves.forEach(l=>{const c=l.count;hist[c==0?'0':c<=50?'1-50':c<=300?'51-300':c<=1000?'301-1000':'>1000']++}); console.log(hist);
fs.writeFileSync('raw/leaves.json', JSON.stringify(leaves,null,1));
const ids=new Set(), dup=[]; (function w(n){ if(ids.has(n.retailerCategoryId)) dup.push(n.retailerCategoryId); ids.add(n.retailerCategoryId); n.childCategories.forEach(w)}); j.forEach(function w(n){ if(ids.has(n.retailerCategoryId)) dup.push(n.retailerCategoryId); ids.add(n.retailerCategoryId); n.childCategories.forEach(w)}); console.log('dup ids',dup.length);
