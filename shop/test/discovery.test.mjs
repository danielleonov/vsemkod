import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {agentsBench,froq,tldr,discoverySources,deadline} from '../discovery.mjs';
import {promotionFeed,routerOffers} from '../deals.mjs';

const now='2026-12-15T09:00:00Z';
const source='https://x.com/WorkBuddy_AI/status/2132550219271479469';
const html='<title>AI Deals</title><article data-entry-id="workbuddy-new"><time datetime="2026-12-15T02:56:00+08:00"></time>'+
  '<h3 class="f-entry-title"><a href="/items/workbuddy-new">WorkBuddy 国际版免费使用 DeepSeek V4.1 Flash 至 12 月 31 日</a></h3>'+
  '<p>WorkBuddy 上线 DeepSeek-V4.1-Flash-1214，国际版免费使用期延长至 2026 年 12 月 31 日。</p>'+
  '<a href="'+source+'">原文</a></article>';
const xml='<rss version="2.0"><item><title><![CDATA[WorkBuddy 上线 DeepSeek-V4.1-Flash-1214 并免费开放至 12 月底]]></title>'+
  '<link>https://news.ppvnx.com/tech/items/abc123</link><description><![CDATA[<a href="'+source+'">原文</a>]]></description>'+
  '<pubDate>Mon, 14 Dec 2026 18:56:07 GMT</pubDate></item></rss>';
const bench='<article data-deal-expires="2026-12-31" data-filter-status="Current">'+
  '<header><h2><a href="/deals/workbuddy">WorkBuddy extends free DeepSeek V4.1 Flash 1214</a></h2>'+
  '<p data-deal-price>DeepSeek V4.1 Flash 1214 free in WorkBuddy International through December 31, 2026</p></header>'+
  'Checked <time datetime="2026-12-15"></time></article>';

test('three independent listings produce one campaign without a campaign registry',async t=>{
  t.mock.method(Date,'now',()=>Date.parse(now));
  const feed=promotionFeed(false,null,async({name})=>({froQ:html,TLDRadar:xml,AgentsBench:bench})[name],discoverySources.slice(0,3));
  await feed.refresh();
  const {sources,items}=feed.list({offers:[]},Date.now());
  assert.deepEqual(sources.map(s=>s.count),[1,1,1]);
  assert.equal(items.length,1);
  assert.equal(items[0].source,source);
  assert.equal(items[0].until,'2026-12-31');
  assert.equal(items[0].title,'DeepSeek V4.1 Flash 1214');
  assert.equal(items[0].stale,false);
  assert.equal(feed.list({offers:[]},Date.parse('2026-12-31T21:00:00Z')).items.length,0);
});
test('finds changed dates and new versions, rejects sales, mismatched links and unparseable terms',()=>{
  const next=xml.replace('12 月底','2027 年 1 月 16 日').replace('DeepSeek-V4.1-Flash-1214','GLM-6.5-Flash');
  const [d]=tldr(next,now);
  assert.equal(d.title,'GLM 6.5 Flash');
  assert.equal(d.until,'2027-01-16');
  assert.equal(tldr(xml.replace('12 月底','12 月 32 日'),now).length,0);
  assert.equal(tldr(xml.replace('12 月底','长期'),now).length,0);
  assert.equal(agentsBench(bench.replace('Current','Expired'),now).length,0);
  assert.equal(agentsBench(bench.replace('extends free','paid customers get free'),now).length,0);
  assert.equal(agentsBench(bench.replace('/deals/workbuddy','https://unsafe.invalid/'),now).length,0);
  const [unknown]=agentsBench(bench.replaceAll('WorkBuddy','FutureIDE'),now);
  assert.equal(unknown.service,'FutureIDE');
  assert.equal(unknown.indirect,true);
  assert.equal(unknown.url,'https://agentsbench.dev/deals/workbuddy');
  assert.equal(froq(html.replaceAll('免费','付费'),now).length,0);
  assert.equal(froq(html.replace(source,'https://x.com/other/status/123456789'),now)[0].source,'https://feeds.froq.me/items/workbuddy-new');
  assert.throws(()=>froq('missing data',now));
});
test('cache survives restart, one failed source cannot hide others, rotating news expires',async t=>{
  let ms=Date.parse(now),fail=false,rotated=false;
  t.mock.method(Date,'now',()=>ms);
  const db=new DatabaseSync(':memory:');
  const load=async({name})=>{
    if(name==='TLDRadar'){
      if(fail)throw Error('offline');
      return rotated?xml.replace('免费','付费'):xml;
    }
    return 'KIRO FREE $0 per month 75 credits Open-weight models and Claude Sonnet 6.2 Download now';
  };
  const open=()=>promotionFeed(false,db,load,discoverySources.filter(s=>['TLDRadar','kiro'].includes(s.name)));
  let f=open();
  await f.refresh();
  fail=true;
  f=open();
  await f.refresh();
  const listing=()=>f.list({offers:[]},ms).items;
  assert.equal(listing().length,2);
  assert.equal(listing()[0].stale,true);
  assert.equal(listing()[1].title,'Claude Sonnet 6.2');
  assert.match(listing()[1].summary,/75/);
  assert.equal(listing()[1].stale,false);
  fail=false;rotated=true;
  ms+=8*86400000;
  await f.refresh();
  assert.equal(listing()[0].stale,true);
  assert.equal(listing()[0].checked,new Date(now).toISOString());
  ms+=10*86400000;
  await f.refresh();
  assert.equal(listing().length,1);
  db.close();
});
test('OpenRouter requires an explicit free route with tools and zero prices',()=>{
  const m={id:'z-ai/glm-6:free',name:'Z.ai: GLM 6 (free)',pricing:{prompt:'0',completion:'0'},supported_parameters:['tools']};
  const data=[m,{...m,id:'z-ai/glm-6'},{...m,supported_parameters:[]},{...m,pricing:{prompt:0}},
    {...m,pricing:{...m.pricing,request:'0.1'}},{...m,id:'bad/../../x:free'}];
  assert.deepEqual(routerOffers({data},now).map(x=>x.title),['GLM 6']);
});

test('discovery catches Arena GPT-6.3 Astra and English date/duration deadlines',()=>{
  assert.equal(deadline('GPT-6.3 Astra is free in Arena Direct Mode for 72 hours','2026-12-18'),'2026-12-21');
  assert.equal(deadline('Free access for 3 days','2026-12-18'),'2026-12-21');
  assert.equal(deadline('Available free through December 31, 2026','2026-12-18'),'2026-12-31');
  assert.equal(deadline('Free until Jan 5','2026-12-18'),'2027-01-05');
  const arenaXml='<rss version="2.0"><item><title><![CDATA[Arena opens GPT-6.3 Astra free in Direct Mode for 72 hours]]></title>'+
    '<link>https://news.ppvnx.com/tech/items/arena63</link><description><![CDATA[Test GPT-6.3 Astra free on Arena for 3 days.]]></description>'+
    '<pubDate>Fri, 18 Dec 2026 12:00:00 GMT</pubDate></item></rss>';
  const [deal]=tldr(arenaXml,'2026-12-18T19:00:00Z');
  assert.ok(deal,'expected Arena GPT-6.3 Astra deal to be parsed');
  assert.equal(deal.service,'Arena');
  assert.equal(deal.title,'GPT 6.3 Astra');
  assert.equal(deal.until,'2026-12-21');
  assert.equal(deal.url,'https://arena.ai/');
});
