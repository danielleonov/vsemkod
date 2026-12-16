import test from 'node:test';
import assert from 'node:assert/strict';
import {dealsMenu,publicReply,present} from '../bot-menu.mjs';
const listing=[
  {kind:'promo',title:'Demo <&> "Lab"',service:'WorkBuddy',url:'https://workbuddy.ai/?a=1&b=2'},
  {kind:'app',title:'Unique Flash',service:'One',modelId:'flash',url:'https://example.org/'},
  {kind:'app',title:'Unique Flash',service:'Two',modelId:'flash',url:'https://example.net/'}
];
const view=(items=listing)=>({deals:{items}});
test('external links open directly, model links group all routes, labels cannot inject markup',()=>{
  const external=dealsMenu('deals',view());
  assert.equal(external.parse_mode,'HTML');
  assert.match(external.text,/href="https:\/\/workbuddy\.ai\/\?a=1&amp;b=2">Demo &lt;&amp;&gt; &quot;Lab&quot;/);
  assert.doesNotMatch(external.text,/Flash|Страница/);
  assert.ok(!external.reply_markup.inline_keyboard.flat().some(b=>b.text.includes('Lab')));
  const internal=dealsMenu('deals:app:0',view());
  assert.equal(internal.text.match(/Unique Flash/g).length,1);
  assert.match(internal.text,/https:\/\/vsemkod.ru\/#model\/flash/);
  assert.doesNotMatch(internal.text,/WorkBuddy/);
});
test('all links fit in captions and every item stays reachable',()=>{
  const items=Array.from({length:215},(_,i)=>({...listing[0],title:i+'🍎'.repeat(100)}));
  const labels=[];let page='deals';
  while(page){
    const r=dealsMenu(page,view(items));
    const plain=r.text.replace(/<[^>]+>/g,'');
    assert.ok(plain.length<=1024);
    labels.push(...plain.match(/\d+(?=🍎)/g));
    assert.ok(labels.length<=items.length);
    const buttons=r.reply_markup.inline_keyboard.flat();
    assert.ok(buttons.every(b=>!b.callback_data||Buffer.byteLength(b.callback_data)<=64));
    page=buttons.find(b=>b.text==='Ещё →')?.callback_data;
  }
  assert.deepEqual(labels,items.map((_,i)=>String(i)));
});
test('one-tap bell is idempotent and keeps the current menu',async()=>{
  let filter=null;
  const alerts={select:(chat,v)=>{filter=v==='off'?null:v},status:()=>filter};
  const open=async data=>publicReply(data,true,{id:7},alerts,view);
  const toggle=s=>s.reply_markup.inline_keyboard.flat().find(b=>b.callback_data?.startsWith('bell:')).callback_data;
  for(const page of ['home','deals:out:0','deals:app:0']){
    const original=await open(page);
    const on=toggle(original);
    const enabled=await open(on);
    assert.equal(enabled.text,original.text);
    await open(on);
    assert.equal(filter,'all');
    assert.equal(toggle(await open(toggle(enabled))),on);
    assert.equal(filter,null);
  }
});
test('Telegram edits either type of message and only falls back on rejected banners',async()=>{
  const calls=[];
  const api=(method,body)=>{calls.push(method);if(method==='sendPhoto')throw Object.assign(Error(),{status:400})};
  const menu=dealsMenu('deals',view());
  await present(api,4,null,menu,true);
  await present(api,4,{message:{message_id:12}},menu,true);
  await present(api,4,{message:{message_id:12,photo:[{}]}},menu,true);
  assert.deepEqual(calls,['sendPhoto','sendMessage','editMessageText','editMessageCaption']);
});
