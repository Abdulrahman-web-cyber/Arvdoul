import fs from 'fs';
import path from 'path';
import * as parser from '@babel/parser';
import traverseMod from '@babel/traverse';
const traverse = traverseMod.default || traverseMod;
const ROOT='/workspace/project/Arvdoul';
function walk(dir,out=[]){for(const e of fs.readdirSync(dir,{withFileTypes:true})){if(['node_modules','__tests__','dist','.git','build','coverage'].includes(e.name))continue;const f=path.join(dir,e.name);if(e.isDirectory())walk(f,out);else if(/\.(js|jsx|ts|tsx|cjs|mjs)$/.test(e.name))out.push(f);}return out;}
const files=[...walk(path.join(ROOT,'src')),...walk(path.join(ROOT,'functions')),...walk(path.join(ROOT,'supabase'))];
function parse(src,file){
  const plugins=['jsx','typescript','classProperties','objectRestSpread','dynamicImport','topLevelAwait','optionalChaining','nullishCoalescingOperator'];
  try{return parser.parse(src,{sourceType:'unambiguous',errorRecovery:true,plugins});}catch(e){return null;}
}
const lit=v=>v?.type==='StringLiteral'?v.value:(v?.type==='Literal'&&typeof v.value==='string'?v.value:null);
function isCall(n,name){return n?.type==='CallExpression'&&((n.callee?.type==='Identifier'&&n.callee.name===name)||(n.callee?.type==='MemberExpression'&&n.callee.property?.name===name));}
function nameOfMember(n){if(n?.type==='MemberExpression') return n.property?.name||lit(n.property); return null;}
const queries=[];
for(const file of files){
 const rel=path.relative(ROOT,file); const src=fs.readFileSync(file,'utf8'); const ast=parse(src,file); if(!ast) {console.error('parsefail',rel);continue;}
 const bindings=new Map();
 const strVars=new Map();
 // collect top-level-ish const declarations collection/collectionGroup/query arrays
 traverse(ast,{VariableDeclarator(p){
   const id=p.node.id, init=p.node.init;
   if(id?.type==='Identifier'&&init?.type==='StringLiteral') strVars.set(id.name,init.value);
   if(id?.type==='Identifier'&&init?.type==='CallExpression'){
     if(init.callee?.type==='Identifier'&&['collection','collectionGroup'].includes(init.callee.name)){
       const raw=init.arguments[1]; const col=lit(raw)||(raw?.type==='Identifier'?strVars.get(raw.name):null);
       if(col) bindings.set(id.name,{name:col,scope:init.callee.name==='collectionGroup'?'COLLECTION_GROUP':'COLLECTION'});
     }
     if(init.callee?.type==='MemberExpression'&&init.callee.property?.name==='collection'){
       const raw=init.arguments.find(x=>lit(x)||x?.type==='Identifier'&&strVars.has(x.name));
       const col=lit(raw)||(raw?.type==='Identifier'?strVars.get(raw.name):null);
       if(col) bindings.set(id.name,{name:col,scope:'COLLECTION'});
     }
   }
 }});
 function resolveCollection(node){
   if(!node) return null;
   if(node.type==='CallExpression'){
     if(node.callee?.type==='Identifier'&&['collection','collectionGroup'].includes(node.callee.name)){
       const raw=node.arguments[1]; const col=lit(raw)||(raw?.type==='Identifier'?strVars.get(raw.name):null);
       if(col)return {name:col,scope:node.callee.name==='collectionGroup'?'COLLECTION_GROUP':'COLLECTION'};
     }
     if(nameOfMember(node.callee)==='collection'){const raw=node.arguments.find(x=>lit(x)||x?.type==='Identifier'&&strVars.has(x.name));const col=lit(raw)||(raw?.type==='Identifier'?strVars.get(raw.name):null);if(col)return {name:col,scope:'COLLECTION'};}
   }
   if(node.type==='Identifier'&&bindings.has(node.name)) return bindings.get(node.name);
   return null;
 }
 function constArray(name){const b=bindings.get(name);return b?.arr||null;}
 // resolve arrays and objects first
 traverse(ast,{VariableDeclarator(p){const id=p.node.id,init=p.node.init; if(id?.type==='Identifier'&&init?.type==='ArrayExpression') bindings.set(id.name,{arr:init});}});
 function constraintFrom(node){
   if(!node) return null;
   if(node.type==='SpreadElement'){const b=bindings.get(node.argument?.name);return b?.arr?{type:'spread',array:b.arr}:null;}
   if(node.type==='CallExpression'){
     const name=node.callee?.type==='Identifier'?node.callee.name:nameOfMember(node.callee);
     if(name==='where'){
       const field=lit(node.arguments[0]); const op=lit(node.arguments[1]);
       if(field) return {type:'where',field,op:op||'==',args:node.arguments.length};
     }
     if(name==='orderBy'){
       const field=lit(node.arguments[0]); let dir=lit(node.arguments[1])||'asc';
       if(field) return {type:'orderBy',field,dir:String(dir).toLowerCase()};
     }
     if(name==='limit'||name==='startAt'||name==='startAfter'||name==='endAt'||name==='endBefore') return {type:'page'};
   }
   if(node.type==='Identifier'&&bindings.get(node.name)?.arr) return {type:'spread',array:bindings.get(node.name).arr};
   return null;
 }
 function expandArgs(args){const out=[];for(const a of args){if(a?.type==='SpreadElement'){const c=constraintFrom(a.argument);if(c?.type==='spread'){for(const e of c.array.elements){const cc=constraintFrom(e);if(cc&&cc.type!=='spread')out.push(cc);}continue;}if(c&&c.type!=='spread'){out.push(c);continue;}continue;}const c=constraintFrom(a);if(!c)continue;if(c.type==='spread'){for(const e of c.array.elements){const cc=constraintFrom(e);if(cc&&cc.type!=='spread')out.push(cc);}}else out.push(c);}return out;}
 const seen=new Set();
 function addQuery(node,collection,cons,text){
   const wheres=cons.filter(c=>c.type==='where'); const orders=cons.filter(c=>c.type==='orderBy');
   if(!wheres.length&&!orders.length) return;
   const line=node.loc?.start.line||0;
   const key=`${rel}|${line}|${collection.name}|${collection.scope}|${wheres.map(c=>c.field+':'+c.op).join(',')}|${orders.map(c=>c.field+':'+c.dir).join(',')}`;
   if(seen.has(key))return;seen.add(key);
   queries.push({file:rel,line,collection:collection.name,scope:collection.scope,wheres,orders,text:(text||'').slice(0,240)});
 }
 // chained calls: query(...) and collection(...).where...
 traverse(ast,{CallExpression(p){
   const n=p.node;
   const calleeName=n.callee?.type==='Identifier'?n.callee.name:nameOfMember(n.callee);
   if(calleeName==='query'){
     const col=resolveCollection(n.arguments[0]); if(!col)return;
     const cons=expandArgs(n.arguments.slice(1));
     addQuery(n,col,cons,src.slice(n.start,n.end));
     return;
   }
   // Only the outermost call in a chain describes the query; inner `.where`
   // calls are prefixes of the same chain, not separate queries.
   const recvPath=p.parentPath;
   if(recvPath?.isMemberExpression?.() && recvPath.parentPath?.isCallExpression?.() && recvPath.node.object===n) return;
   // chain: walk down from current call through member calls, stopping at collection
   let cur=n, cons=[];
   while(cur?.type==='CallExpression'){
     const rootNow=resolveCollection(cur);
     if(rootNow){ addQuery(n,rootNow,cons.reverse(),src.slice(n.start,n.end)); break; }
     if(cur.callee?.type!=='MemberExpression') break;
     const obj=cur.callee.object;
     const c=constraintFrom(cur); if(c&&c.type!=='spread') cons.push(c);
     cur=obj;
   }
 }});
}
// dedupe exact same query signature/collection/file
const uniq=new Map();for(const q of queries){const key=`${q.file}|${q.collection}|${q.scope}|${q.wheres.map(c=>c.field+':'+c.op).sort().join(',')}|${q.orders.map(c=>c.field+':'+c.dir).join(',')}`;if(!uniq.has(key))uniq.set(key,q);}
console.log('files',files.length,'queries',uniq.size);
const byCol={};for(const q of uniq.values()){byCol[q.collection]??=[];byCol[q.collection].push(q);}
for(const [c,qs] of Object.entries(byCol).sort()){console.log('\n##',c);for(const q of qs){console.log(`  ${q.file}:${q.line} ${q.scope} WHERE ${q.wheres.map(x=>x.field+' '+x.op).join(' & ')||'-'} ORDER ${q.orders.map(x=>x.field+' '+x.dir).join(', ')||'-'}`);}}
