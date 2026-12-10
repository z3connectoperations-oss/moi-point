/* ---------- global admin pages ---------- */
function vStaff(){
  return `<div class="page-head"><div><h1>Staff &amp; Access</h1><p class="sub">Every login and the events it can open.</p></div><button class="btn btn-primary" data-act="userNewGlobal">${ic('plus')}Add user</button></div>
  ${table([{t:'Name'},{t:'Email'},{t:'Mobile'},{t:'Role'},{t:'Events'},{t:'Status'},{t:''}],staffUsers().map(u=>[`<b>${esc(u.name)}</b>`,esc(loginName(u)),esc(u.mobile),ROLE[u.role],u.role==='admin'&&u.acc===realMe().acc?'All events':S.eventUsers.filter(a=>a.user_id===u.id&&(S.events.find(x=>x.id===a.event_id)||{}).acc===realMe().acc).map(a=>{const e=S.events.find(x=>x.id===a.event_id);return e?`${esc(e.name)} <span class="muted small">(${ROLE[a.role]} · ${esc(accessTxt(a))})</span>`:''}).join('<br>')||'<span class="muted">None</span>',u.status==='active'?pill('active',EVST):'<span class="pill bad">Disabled</span>',u.id===me.id?'':u.acc!==realMe().acc?`<div class="btn-row" style="flex-wrap:nowrap"><span class="ctx-badge">${ic('link',12)}Own login</span><button class="btn btn-ghost btn-sm" data-act="userEdit" data-id="${u.id}">${ic('edit',14)}Access</button><button class="btn btn-ghost btn-sm btn-del" data-act="userUnlink" data-id="${u.id}">${ic('x',14)}Remove</button></div>`:`<div class="btn-row" style="flex-wrap:nowrap"><button class="btn btn-ghost btn-sm" data-act="userEdit" data-id="${u.id}">${ic('edit',14)}Edit</button><button class="btn btn-ghost btn-sm" data-act="userToggle" data-id="${u.id}">${u.status==='active'?'Disable':'Enable'}</button>${userDelOk(u)?`<button class="icon-btn icon-sm btn-del" data-act="userDel" data-id="${u.id}" aria-label="Delete ${esc(u.name)}" title="Delete user">${ic('trash',16)}</button>`:''}</div>`]))}
  <div class="btn-row"><button class="btn btn-ghost btn-sm" data-act="staffCsv">${ic('copy',16)}Copy staff list as CSV</button></div>`;
}
function vAudit(){
  const sub=me.role==='admin'?'Everything done in every event. Pick a section or a person to narrow it down.':S.eventUsers.some(a=>a.user_id===me.id&&a.role==='manager')?'Activity in the events you manage.':'Your own activity.';
  return `<div class="page-head"><div><h1>Activity Log</h1><p class="sub">${sub}</p></div></div><section class="card pad">${auditView(visibleLogs())}</section>`;
}

/* ---------- public QR payment page ---------- */
function vPublic(token){
  const tk=decodeURIComponent(String(token||'')).toUpperCase().replace(/^EV-(\d+)$/,'EV$1'),ev=S.events.find(e=>(e.no&&e.no.toUpperCase()===tk)||(e.oldNo&&e.oldNo.toUpperCase()===tk)||e.token===token);pubEv=ev||null;
  const back=me&&ev&&roleIn(ev.id)?`<div class="preview-bar"><span>Guest view preview</span><button class="btn btn-ghost btn-sm" data-go="#ev-${ev.id}-qr">${ic('back',16)}Back to event</button></div>`:'';
  if(ev&&(isExpired(accOfEv(ev))||accOfEv(ev).status==='suspended'))return `<div class="pub">${back}<div class="card pad center" style="margin-top:40px">${logo()}<h2>This event isn’t taking Moi online</h2><p class="muted">Please give your Moi at the counter.</p></div></div>`;
  if(!ev||!takesMoi(ev)){const k=ev&&ev.status,msg=k==='void'?['This event was cancelled','This event is void, so it can’t receive Moi. Please check with the family.']:k==='draft'?['This event hasn’t started taking Moi yet','The family is still setting it up. Please check with them or give your Moi at the counter.']:k==='archived'?['This event is closed','It isn’t receiving Moi any more. Please check with the family.']:['This event link isn’t active','The QR may be old. Please check with the family.'];
    return `<div class="pub">${back}<div class="card pad center" style="margin-top:40px">${logo()}<h2>${msg[0]}</h2><p class="muted">${msg[1]}</p><button class="btn btn-ghost" data-go="#home">Go to Moi Point</button></div></div>`}
  const pms=qrModes(ev);if(!pms.length)return pubNoQr(ev,back);let f=flows.public;if(!f||f.eid!==ev.id)f=flows.public={eid:ev.id,stage:'form',mode:online()&&pms.includes('online')?'online':pms[0]};if(!pms.includes(f.mode))f.mode=pms[0];
  if(f.mode==='online'&&!online()&&f.stage==='form')f.mode=pms.find(k=>k!=='online')||'online';
  let body;
  if(f.stage==='pay')body=payStep(ev,'public');
  else if(f.stage==='done')body=doneStep(ev,'public');
  else body=`${otpOn()?'':`<div class="note info">${ic('phone',18)}<div><b>Please give your Moi at the counter</b><p>Entries from your own phone are not open yet.</p></div></div>`}<form class="card pad stack" data-form="pub" style="gap:16px" novalidate><h2>Enter your details</h2>${moiForm(ev,'p')}${amountBlock('p',f.mode,ev)}<div id="panel-p" class="stack" style="gap:12px">${modePanel(ev,f.mode,'p')}</div><button class="btn btn-primary btn-block" style="min-height:54px">Continue ${ic('arrow',18)}</button></form>`;
  return `<div class="pub">${back}
    <section class="pub-ev">${ev.logo?`<div class="pub-img ${ev.logoT?'cut':''}"><img src="${ev.logo}" alt="${esc(ev.name)}" style="aspect-ratio:${ev.logoW||1}/${ev.logoH||1}"></div>`:evLogo(ev)}<h1>${esc(ev.name)}</h1><p>${dfmt(ev.date)} · ${esc(ev.venue)}</p><blockquote>Thank you for your wishes and blessings.</blockquote></section>
    ${body}<p class="small muted" style="text-align:center">Powered by Moi Point · Your details are shared only with the event family.</p></div>`;
}

/* ---------- WhatsApp and SMS messages: free, up to a monthly limit ---------- */
const runsEvents=()=>!!me&&(me.role==='admin'||S.eventUsers.some(a=>a.user_id===me.id&&a.role==='manager'));
const cr=n=>Number(n).toLocaleString('en-IN');
const monthEnd=()=>{const [y,m]=today().split('-').map(Number);return y+'-'+pad(m)+'-'+pad(new Date(y,m,0).getDate())};
const msgLeftTxt=()=>{const l=msgLeft(S.wallet);return l===Infinity?'Free':cr(l)+' messages left this month'};
const limitNote=s=>s==='ok'?'':`<div class="note ${s==='zero'?'bad':'warn'}" style="margin-top:12px">${ic('alert',20)}<div><b>${s==='zero'?'This month’s messages are used up':'This month’s messages are almost used up'}</b><p>${s==='zero'?'Moi is still saved, but no receipts go out until next month. Call Moi Point if you need more now.':'Call Moi Point if you need more this month.'}</p></div></div>`;
function msgStatus(ev){const n=ev.notify||{},on=n.wa||n.sms,s=msgState(),ready=on&&s!=='zero';
  return `<button class="msg-status" data-go="#ev-${ev.id}-settings"><span class="tile-ic" style="margin:0;--c:${ready?'var(--good-bg)':'var(--warn-bg)'}">${ic('msg',18)}</span><div class="rc-main"><b>Receipts: ${[n.wa?'WhatsApp':'',n.sms?'SMS':''].filter(Boolean).join(' + ')||'Off'} ${ready?`<span class="tick">${ic('check',13)}</span>`:''}</b><small>${on&&s==='zero'?'Paused · monthly limit reached':msgLeftTxt()}</small></div>${ic('arrow',18)}</button>`}
function notifCard(ev){const n=ev.notify||{},s=msgState(),on=n.wa||n.sms;
  return `<div class="card-h"><h3>WhatsApp &amp; SMS receipts</h3>${on?(s==='zero'?'<span class="pill bad">Paused</span>':'<span class="pill good">Active</span>'):'<span class="pill mute">Off</span>'}</div>
  ${[['wa','WhatsApp','Receipt and thank-you to the contributor'],['sms','SMS','Short confirmation to the contributor']].map(([k,l,d])=>`<div class="toggle-r"><div><b>${l} ${n[k]&&s!=='zero'?`<span class="tick">${ic('check',13)}</span>`:''}</b><div class="small muted">${d}</div></div><button class="switch ${n[k]?'on':''}" role="switch" aria-checked="${!!n[k]}" aria-label="${l}" data-act="ntf" data-k="${k}"></button></div>`).join('')}
  <p class="small" style="margin-top:12px">${ic('msg',14)} Receipt language: <b>${esc(LANGS.find(l=>l[0]===evLang(ev))[1])}</b> · change it in Event details</p>
  ${on?`<div style="margin-top:14px">${msgMeter()}</div>`:'<p class="small muted" style="margin-top:12px">Turn on a channel to send receipts automatically. Receipts are free.</p>'}
  ${on?limitNote(s):''}`}
function msgMeter(){return meter('Messages this month',msgUsed(S.wallet),MSGMAX())}
const whyNot=st=>{const i=String(st||'').indexOf(' · ');return /credit/i.test(st||'')||i<0?'':st.slice(i)};
function msgLines(ev,m,ctx){const n=ev.notify||{},on=n.wa||n.sms,res=m.notified||[];
  if(ctx==='public')return res.filter(x=>x.status==='Sent').map(x=>`<p class="msg-line good">${ic('check',16)}${OK(m)?'Receipt':'Details'} sent to your ${x.channel}</p>`).join('');
  if(!on)return manages(ev.id)?`<p class="small muted">Receipt messages are off for this event. Turn on WhatsApp or SMS in Settings.</p>`:'';
  if(!m.c.mobile)return `<p class="small muted">No mobile number, so no receipt message was sent.</p>`;
  return `<div class="stack" style="gap:4px;align-items:center">${res.map(x=>x.status==='Queued'?`<p class="msg-line warn">${ic('cloudoff',16)}${x.channel} receipt will be sent when internet is back</p>`:`<p class="msg-line ${x.status==='Sent'?'good':'bad'}">${ic(x.status==='Sent'?'check':'alert',16)}${x.channel} receipt ${x.status==='Sent'?'sent':'not sent'+whyNot(x.status)}</p>`).join('')}${m.pending?`<p class="msg-line warn">${ic('cloudoff',16)}Saved on this phone · syncs when online</p>`:''}</div>`}
