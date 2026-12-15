import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {publicHTML,publicState} from '../pages.mjs';
test('published site keeps deals, browser app and Telegram without private testing actions',()=>{
  const html=publicHTML(readFileSync(new URL('../public/index.html',import.meta.url),'utf8'));
  assert.match(html,/data-pages/);
  assert.match(html,/t\.me\/vsemkod_bot\?start=alerts/);
  assert.match(html,/https:\/\/vsemkod.ru\/harness\//);
  assert.match(html,/href="#deals"/);
  assert.doesNotMatch(html,/href="#orders"|тестовый код|В демо цены|Мои заказы/);
  const snapshot=publicState({offers:[],deals:{items:[]}});
  assert.deepEqual(Object.keys(snapshot).sort(),['bot','catalog','showcase']);
  assert.deepEqual(Object.keys(snapshot.bot),['handle']);
  assert.ok(snapshot.showcase.every(o=>!o.price&&!o.amount&&!o.demo&&o.guide));
});
