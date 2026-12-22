import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {publicHTML,publicState} from '../pages.mjs';
import {publicReply,supportEmail} from '../bot-menu.mjs';
test('the published site and bot list the same support mailbox without requiring a subscription',async()=>{
  const html=publicHTML(readFileSync(new URL('../public/index.html',import.meta.url),'utf8'));
  assert.equal(supportEmail,'leonovlabs.support@gmail.com');
  assert.deepEqual([...html.matchAll(/href="mailto:([^"]+)"/g)].map(m=>m[1]),[supportEmail]);
  for(const command of ['/help','/support','/paysupport']){
    const reply=await publicReply(command,false,{id:7});
    assert.ok(reply.text.includes(supportEmail));
  }
});
test('published site keeps deals, vsemkod-cage walkthrough and Telegram without private testing actions',()=>{
  const html=publicHTML(readFileSync(new URL('../public/index.html',import.meta.url),'utf8'));
  assert.match(html,/data-pages/);
  assert.match(html,/t\.me\/vsemkod_bot\?start=alerts/);
  assert.match(html,/vsemkod-cage/);
  assert.match(html,/Kill-Switch/);
  assert.match(html,/href="#deals"/);
  assert.doesNotMatch(html,/Скачать vsemkod|href="#orders"|тестовый код|В демо цены|Мои заказы/);
  const snapshot=publicState({offers:[],deals:{items:[]}});
  assert.doesNotMatch(html,/всемкод/i);
  assert.ok(snapshot.showcase.some(p=>p.group==='sub'&&p.activation&&p.slug==='google-ai-pro-cdk'&&new URL(p.url).hostname==='support.google.com'));
  assert.doesNotMatch(html,/data-filter="cdk"/);
  assert.ok(snapshot.showcase.some(p=>p.slug==='google-ai-pro'&&p.group==='sub'));
  assert.ok(snapshot.showcase.some(p=>p.slug==='gemini-api'&&p.group==='api'));
  assert.deepEqual(Object.keys(snapshot).sort(),['bot','catalog','showcase']);
  assert.deepEqual(Object.keys(snapshot.bot),['handle']);
  assert.ok(snapshot.showcase.every(o=>!o.price&&!o.amount&&!o.demo&&o.guide));
});
