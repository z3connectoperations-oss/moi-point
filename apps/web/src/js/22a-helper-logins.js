/* ---------- helper logins ----------
   A Moi Collector or Event Admin needs no email. The app makes a user ID from the family's customer number
   and the person's name, such as A1001/raj, and a password. The owner then shares both from one card.
   User IDs are stored in small letters and shown with a capital A. */
const LOGIN_ID=/^a\d+\/[a-z0-9][a-z0-9._-]{1,19}$/;
const isLoginId=s=>LOGIN_ID.test(String(s||''));
const isEmailTxt=s=>/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(String(s||''));
/* what this person types to log in */
const loginName=u=>u?isLoginId(u.username)?u.username.replace(/^a/,'A'):(u.email||(u.role==='admin'&&u.mobile)||u.username||''):'';
/* what was typed → the stored form: "raj", "A1001/Raj" and "a1001 / raj" are all the same ID */
function loginNorm(v,acc){v=String(v||'').toLowerCase().replace(/\s+/g,'').replace(/\\/g,'/');if(!v||v.includes('@'))return v;
  const a=String(acc||'').toLowerCase();return v.includes('/')?v:a+'/'+v}
/* a free user ID for this name. "taken" holds IDs typed in the same form */
function loginSuggest(name,acc,taken){const a=String(acc||'').toLowerCase(),used=new Set([...S.users.filter(u=>u.status!=='deleted').map(u=>u.username),...(taken||[])]);
  const w=String(name||'').toLowerCase().match(/[a-z0-9]+/g)||[],base=(w.find(x=>x.length>2)||w.join('')||'').slice(0,14);if(!base)return '';
  const b=base.length<2?base+'1':base,two=w.length>1&&w[w.length-1]!==b?b+w[w.length-1][0]:'';
  for(const c of [b,two,...Array.from({length:60},(_,i)=>b+(i+2))])if(c&&!used.has(a+'/'+c))return a+'/'+c;return a+'/'+b+Date.now()%10000}
const loginShow=v=>String(v||'').replace(/^a(?=\d+(\/|$))/,'A');
/* checks the login box of an "add a person" row. {link} = someone already on Moi Point, {id} = a new login */
function loginRead(v){const acc=(realMe()||me).acc,un=loginNorm(v,acc);if(!un)return {err:'Add a user ID, like '+loginShow(String(acc).toLowerCase()+'/raj')};
  const em=un.includes('@');if(em?!isEmailTxt(un):!isLoginId(un))return {err:em?'Type the full email, like name@gmail.com':'Use letters and numbers only, like raj'};
  const c=linkCheck(un,'');if(c.err)return c;if(c.link)return c;
  if(!em&&!un.startsWith(String(acc).toLowerCase()+'/'))return {err:`No one uses this user ID. A new one for your family starts with ${loginShow(String(acc).toLowerCase())}/`};
  return {id:un,email:em?un:''}}

/* the user ID box fills in from the name until someone changes it */
function loginAuto(f,name,box){if(!box||box.dataset.own)return;const others=[...f.querySelectorAll('#u_user,[id^="t_user"]')].filter(x=>x!==box).map(x=>loginNorm(x.value,(realMe()||me).acc));
  box.value=loginShow(loginSuggest(name,(realMe()||me).acc,others));box.dispatchEvent(new Event('input',{bubbles:true}));delete box.dataset.own}
const loginFld=id=>`<label class="field full" for="${id}"><span>User ID <i>*</i></span><input id="${id}" type="text" autocomplete="off" autocapitalize="none" spellcheck="false" required placeholder="${esc(loginShow(String((realMe()||me).acc).toLowerCase()))}/raj" data-noi18n></label>`;

/* ---------- the card to share ---------- */
const loginUrl=()=>(window.MP_BASE||'https://moipoint.in/').replace(/\/?$/,'/')+'login';
const loginText=p=>`Moi Point login for ${p.name}${p.role?` (${ROLE[p.role]})`:''}\nOpen: ${loginUrl()}\nUser ID: ${loginShow(p.login)}\nPassword: ${p.pw}`;
let loginShare=[];
function loginCards(list,title){loginShare=list.filter(p=>p.pw);if(!loginShare.length)return;
  openModal(`${mh(title||(loginShare.length>1?'Logins are ready':'Login is ready'),'Share this with the person now. The password is not shown again.')}<div class="md-b"><div class="stack" style="gap:12px">${loginShare.map((p,i)=>`<section class="login-card" data-noi18n>
    <div class="row-between"><b>${esc(p.name)}</b><span class="pill mute">${esc(ROLE[p.role]||'')}</span></div>
    <dl class="kvlist"><div><dt>User ID</dt><dd class="code">${esc(loginShow(p.login))}</dd></div><div><dt>Password</dt><dd class="code">${esc(p.pw)}</dd></div></dl>
    <div class="btn-row"><button type="button" class="btn btn-ghost btn-sm" data-act="lcCopy" data-i="${i}">${ic('copy',16)}Copy</button><a class="btn btn-primary btn-sm" target="_blank" rel="noopener" href="https://wa.me/${p.mobile?'91'+p.mobile:''}?text=${encodeURIComponent(loginText(p))}">${ic('msg',16)}Send on WhatsApp</a></div></section>`).join('')}</div>
    <p class="small muted" style="margin-top:12px">Forgot it later? Open Event Users, tap Edit and set a new password.</p></div>
    <div class="md-f"><button type="button" class="btn btn-primary" data-act="close">Done</button></div>`)}
const loginAfter=people=>{const L=people.filter(p=>p.pw).map(p=>({name:p.name,role:p.role,mobile:p.mobile,login:p.username,pw:p.pw}));if(L.length)setTimeout(()=>loginCards(L),400)};
ACT.lcCopy=b=>{const p=loginShare[+b.dataset.i];if(p)copy(loginText(p),'Login details copied. Paste them in WhatsApp.')};
Object.assign(TA,{'User ID (used to log in)':'பயனர் ஐடி (உள்நுழைய)','Mobile number, user ID or email':'மொபைல் எண், பயனர் ஐடி அல்லது மின்னஞ்சல்','Helpers log in with the user ID and password their event owner gave them.':'உதவியாளர்கள், நிகழ்வு உரிமையாளர் கொடுத்த பயனர் ஐடி மற்றும் கடவுச்சொல்லுடன் உள்நுழையலாம்.',
  'You can copy or send the user ID and password after saving. Only you can change their password later.':'சேமித்த பிறகு பயனர் ஐடியையும் கடவுச்சொல்லையும் நகலெடுக்கலாம் அல்லது அனுப்பலாம். பின்னர் நீங்கள் மட்டுமே கடவுச்சொல்லை மாற்ற முடியும்.','After saving you can copy the login or send it on WhatsApp. No email is needed.':'சேமித்த பிறகு லாகினை நகலெடுக்கலாம் அல்லது வாட்ஸ்அப்பில் அனுப்பலாம். மின்னஞ்சல் தேவையில்லை.','User ID':'பயனர் ஐடி','Login is ready':'லாகின் தயார்','Logins are ready':'லாகின்கள் தயார்','New password is ready':'புதிய கடவுச்சொல் தயார்','Done':'முடிந்தது','Copy':'நகலெடு','Send on WhatsApp':'வாட்ஸ்அப்பில் அனுப்பு',
  'Share this with the person now. The password is not shown again.':'இதை அவருக்கு இப்போதே அனுப்புங்கள். கடவுச்சொல் மீண்டும் காட்டப்படாது.',
  'Forgot it later? Open Event Users, tap Edit and set a new password.':'பின்னர் மறந்தால், நிகழ்வு பயனர்கள் பக்கத்தில் திருத்து என்பதைத் தொட்டு புதிய கடவுச்சொல் அமைக்கவும்.',
  'We make this from the name. You can change it. If the person already has a Moi Point login, type their email or user ID here.':'பெயரிலிருந்து இதை உருவாக்குகிறோம். நீங்கள் மாற்றலாம். அவருக்கு ஏற்கனவே Moi Point லாகின் இருந்தால், அவர் மின்னஞ்சல் அல்லது பயனர் ஐடியை இங்கே உள்ளிடுங்கள்.'});
