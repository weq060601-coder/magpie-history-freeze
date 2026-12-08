import {prepareOutboundRequest as prepare,countModelTurns,isFrozenBlock} from '../history-freeze-v2.mjs';
import {call,result,user,textOf,isIndex} from './fixtures.mjs';
let results=[];
for(const [kind,every] of [['developer',10],['image',3]]){
  const input=[user('first requirement')];
  for(let i=0;i<105;i++){
    if(i && i%every===0) input.push(kind==='developer'?{role:'developer',content:`reminder ${i}`}:{role:'user',content:[{type:'input_image',file_id:`screenshot_${i}`,detail:'high'}]});
    input.push(call(`t${i}`),result(`t${i}`));
  }
  const r=prepare({input});
  results.push({scenario:kind,ok:r.ok,native_before:countModelTurns(input),native_after:countModelTurns(r.body.input),blocks:r.body.input.filter(isFrozenBlock).length,items_before:input.length,items_after:r.body.input.length});
}
const input=[user('汉'.repeat(1200)),...Array.from({length:105},(_,i)=>[call(`t${i}`),result(`t${i}`)]).flat()];
const r=prepare({input},{policy:{maxBlockTextBytes:8192}});
results.push({scenario:'cjk_1200_block_8192',ok:r.ok,anchorIncluded:r.anchorIncluded,anchorBytes:Buffer.byteLength(textOf(r.body.input.find(isIndex))),anchorCap:4096});
console.log(JSON.stringify(results,null,2));
