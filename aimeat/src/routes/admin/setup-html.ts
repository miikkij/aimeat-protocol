/**
 * @file src/routes/admin/setup-html.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Admin setup page HTML — the password login page and the setup wizard
 *   (Login + Register tabs) served by the admin setup routes. Extracted from
 *   src/routes/admin.ts to satisfy max-file-lines. The words are in setup-html-words.ts: a {{w.<key>}}
 *   place in the HTML and the object W in the script, filled by setupPageInLanguage().
 * @version-history
 *   2027-01-02 -- The Register tab reads the new operator from the envelope's data.
 *   v1.3.0 -- 2026-12-23 -- The pages are in the reader's language (en, fi, es; setup-html-words.ts), and a
 *     refusal says its words where the page printed "[object Object]" for too many wrong passwords.
 *   v1.2.0 -- 2026-11-02 -- The Register tab asks for the one-time setup code from the start log and sends
 *     it as setupCode; POST /v1/admin/setup/register asks for it on a node without an operator.
 *   v1.1.0 — 2026-10-23 — The account-key sign-in form is gone (removed from the node in 4.0.0); the
 *     Register tab asks for a password and signs the new operator in with it on /v1/ghii/login
 *     (secaudit2026oct22; Jouni, 2026-10-23). The page opens on the tab the route fills in as
 *     {{START_TAB}}: Register while the node has no operator, Login after (Jouni, 2026-10-24).
 *   v1.0.0 — 2026-07-13 — Extracted from src/routes/admin.ts (max-file-lines)
 */

// ── Admin Login Page HTML ──
export const ADMIN_LOGIN_HTML = `<!DOCTYPE html>
<html lang="{{LANG}}"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<title>{{w.title}}</title>
<style>
*{margin:0;padding:0;box-sizing:border-box}
body{background:#0f172a;color:#e2e8f0;font-family:system-ui,-apple-system,sans-serif;display:flex;justify-content:center;align-items:center;min-height:100vh}
.box{background:#1e293b;border:1px solid #334155;border-radius:12px;padding:32px;width:380px;text-align:center}
h1{font-size:1.4rem;margin-bottom:8px}
.sub{color:#94a3b8;font-size:.85rem;margin-bottom:24px}
input{width:100%;padding:10px 14px;border-radius:8px;border:1px solid #334155;background:#0f172a;color:#e2e8f0;font-size:.95rem;margin-bottom:16px}
input:focus{outline:none;border-color:#3b82f6}
button{width:100%;padding:10px;border-radius:8px;border:none;background:#3b82f6;color:#fff;font-size:.95rem;font-weight:600;cursor:pointer}
button:hover{background:#2563eb}
button:disabled{opacity:.5;cursor:not-allowed}
.hint{color:#64748b;font-size:.75rem;margin-top:16px}
.err{color:#ef4444;font-size:.85rem;margin-top:8px;display:none}
</style></head><body>
<div class="box">
<h1>&#x2764;&#xFE0F; {{w.title}}</h1>
<p class="sub">{{w.adminLead}}</p>
<form id="loginForm">
<input type="password" id="pw" placeholder="{{w.adminPassword}}" autofocus autocomplete="current-password"/>
<button type="submit" id="btn">{{w.adminContinue}}</button>
</form>
<p id="errMsg" class="err"></p>
<p class="hint">{{w.adminHint}}</p>
</div>
<script>
const W={{WORDS}};
document.getElementById('loginForm').addEventListener('submit', go);
async function go(e){
  e.preventDefault();
  var pw=document.getElementById('pw').value;
  if(!pw)return;
  var btn=document.getElementById('btn');
  btn.disabled=true;btn.textContent=W.checking;
  document.getElementById('errMsg').style.display='none';
  try{
    var r=await fetch('/v1/admin/setup/auth',{method:'POST',headers:{'Content-Type':'application/json','X-Admin-Password':pw},body:'{}'});
    var d=await r.json();
    if(!d.ok){document.getElementById('errMsg').textContent=(d.error&&(W.refused[d.error.code]||d.error.message))||W.wrongAdminPassword;document.getElementById('errMsg').style.display='block';btn.disabled=false;btn.textContent=W.adminContinue;return;}
    // Cookie is set by the server response — just reload the page
    location.href='/v1/admin/setup'+location.search;
  }catch(ex){document.getElementById('errMsg').textContent=W.networkError;document.getElementById('errMsg').style.display='block';btn.disabled=false;btn.textContent=W.adminContinue;}
}
</script>
</body></html>`;

// ── Admin Setup Wizard HTML (Login + Register tabs) ──
export const ADMIN_SETUP_HTML = `<!DOCTYPE html>
<html lang="{{LANG}}"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<title>{{w.title}}</title>
<style>
*{margin:0;padding:0;box-sizing:border-box}
:root{--bg:#0f172a;--card:#1e293b;--border:#334155;--text:#e2e8f0;--muted:#94a3b8;
--green:#22c55e;--yellow:#eab308;--red:#ef4444;--blue:#3b82f6;--cyan:#06b6d4}
body{background:var(--bg);color:var(--text);font-family:system-ui,-apple-system,sans-serif;padding:20px;min-height:100vh;display:flex;justify-content:center;align-items:flex-start;padding-top:60px}
.container{max-width:480px;width:100%}
h1{font-size:1.5rem;margin-bottom:4px;text-align:center}
.sub{color:var(--muted);font-size:.85rem;margin-bottom:24px;text-align:center}

/* Tabs */
.tabs{display:flex;gap:0;margin-bottom:0;border-bottom:2px solid var(--border)}
.tab{flex:1;padding:12px 16px;text-align:center;font-size:.95rem;font-weight:600;cursor:pointer;border:none;background:transparent;color:var(--muted);border-bottom:3px solid transparent;margin-bottom:-2px;transition:all .15s}
.tab:hover{color:var(--text)}
.tab.active{color:var(--cyan);border-bottom-color:var(--cyan)}
.tab-panel{display:none}
.tab-panel.active{display:block}

.card{background:var(--card);border:1px solid var(--border);border-radius:0 0 10px 10px;padding:24px;margin-bottom:16px}
.card.standalone{border-radius:10px}
label{display:block;color:var(--muted);font-size:.8rem;margin-bottom:4px;margin-top:14px}
label:first-child{margin-top:0}
input[type=text],input[type=password],textarea{width:100%;padding:10px 12px;border-radius:6px;border:1px solid var(--border);background:var(--bg);color:var(--text);font-size:.9rem;font-family:inherit}
textarea{resize:vertical;min-height:60px;font-family:'SF Mono',Consolas,monospace;font-size:.8rem}
input:focus,textarea:focus{outline:none;border-color:var(--blue)}
button{padding:12px 24px;border-radius:8px;border:none;font-size:.95rem;font-weight:600;cursor:pointer;margin-top:16px;width:100%}
.btn-primary{background:var(--blue);color:#fff}
.btn-primary:hover{background:#2563eb}
.btn-primary:disabled{opacity:.5;cursor:not-allowed}
.btn-green{background:var(--green);color:#000;display:inline-block;text-decoration:none;text-align:center;padding:12px 24px;border-radius:8px;font-weight:600;font-size:.95rem;margin-top:16px;width:100%}
.btn-green:hover{opacity:.85}
.result{margin-top:14px;padding:12px;border-radius:8px;font-size:.85rem;word-break:break-all}
.result-ok{background:#16a34a18;border:1px solid #16a34a55;color:var(--green)}
.result-err{background:#dc262618;border:1px solid #dc262655;color:var(--red)}
.key-box{font-family:'SF Mono',Consolas,monospace;font-size:.8rem;background:var(--bg);padding:8px;border-radius:6px;border:1px solid var(--border);margin-top:6px;word-break:break-all;user-select:all}
.hidden{display:none}
a{color:var(--cyan);text-decoration:none}
a:hover{text-decoration:underline}
.warn{color:var(--yellow);font-size:.8rem;margin-top:8px}
.divider{border-top:1px solid var(--border);margin:20px 0;position:relative}
.divider span{position:absolute;top:-10px;left:50%;transform:translateX(-50%);background:var(--card);padding:0 12px;color:var(--muted);font-size:.75rem}
.success-panel{text-align:center;padding:16px 0}
.success-panel h3{color:var(--green);font-size:1.1rem;margin-bottom:8px}
.desc{font-size:.9rem;color:var(--muted);margin-bottom:4px}
.toggle-link{color:var(--muted);font-size:.75rem;margin-top:12px;text-align:center}
.roles-text{color:var(--muted);font-size:.85rem;margin-bottom:4px}
.jwt-section{margin-top:14px;text-align:left}
.pw-hint{color:var(--muted);font-size:.72rem;margin-top:2px}
.label-tag{color:var(--cyan);font-size:.7rem}
</style></head><body>
<div class="container">
<h1>&#x2764;&#xFE0F; AIMEAT</h1>
<p class="sub">{{w.server}}: <strong>{{NODE_ID}}</strong></p>

<div class="tabs">
  <button class="tab active" data-tab="login">{{w.login}}</button>
  <button class="tab" data-tab="register">{{w.register}}</button>
</div>

<!-- ═══ LOGIN TAB ═══ -->
<div class="tab-panel active" id="panel-login">
<div class="card">
  <!-- Password Login (default for humans) -->
  <div id="loginPasswordMode">
    <p class="desc">{{w.loginLead}}</p>
    <label>{{w.username}}</label>
    <input type="text" id="loginUser" placeholder="{{w.usernameExample}}" autocomplete="username" autofocus/>
    <label>{{w.password}}</label>
    <input type="password" id="loginPass" placeholder="{{w.yourPassword}}" autocomplete="current-password"/>
    <button class="btn-primary" id="btnPwLogin">{{w.login}}</button>
  </div>
  <div id="loginResult" class="hidden"></div>
  <div id="loginSuccess" class="hidden">
    <div class="success-panel">
      <h3>&#x2713; {{w.authenticated}}</h3>
      <p class="roles-text" id="loginRoles"></p>
      <a id="loginDashLink" href="#" class="btn-green">{{w.openDashboard}} &#x2192;</a>
      <div class="jwt-section">
        <label>{{w.jwt}}</label>
        <div class="key-box" id="loginJwtBox"></div>
      </div>
    </div>
  </div>
</div>
</div>

<!-- ═══ REGISTER TAB ═══ -->
<div class="tab-panel" id="panel-register">
<div class="card">
  <p class="desc">{{w.registerLead}} <strong>{{w.registerLeadRole}}</strong>{{w.registerLeadEnd}}</p>
  <label>{{w.ownerName}}</label>
  <input type="text" id="regOwner" placeholder="{{w.usernameExample}}" autocomplete="off"/>
  <label>{{w.displayName}}</label>
  <input type="text" id="regDisplay" placeholder="{{w.displayNameExample}}"/>
  <label>{{w.password}}</label>
  <input type="password" id="regPassword" placeholder="{{w.setPassword}}" autocomplete="new-password"/>
  <p class="pw-hint">{{w.passwordHint}}</p>
  <label>{{w.setupCode}}</label>
  <input type="text" id="regSetupCode" placeholder="XXXX-XXXX-XXXX" autocomplete="off"/>
  <p class="pw-hint">{{w.setupCodeHint}}</p>
  <button class="btn-primary" id="btnRegister">{{w.createAccount}}</button>
  <div id="regResult" class="hidden"></div>
  <div id="regKeys" class="hidden">
    <div class="divider"><span>{{w.yourKeys}}</span></div>
    <div class="warn">&#x26A0; {{w.saveKey}}</div>
    <label>{{w.privateKey}}</label>
    <div class="key-box" id="regPrivateKey"></div>
    <label>{{w.publicKey}}</label>
    <div class="key-box" id="regPublicKey"></div>
    <div class="divider"><span>{{w.continueHead}}</span></div>
    <button class="btn-primary" id="btnRegToken">{{w.loginAndOpen}}</button>
    <div id="regTokenResult" class="hidden"></div>
    <div id="regSuccess" class="hidden">
      <div class="success-panel">
        <h3>&#x2713; {{w.authenticated}}</h3>
        <p class="roles-text" id="regRoles"></p>
        <a id="regDashLink" href="#" class="btn-green">{{w.openDashboard}} &#x2192;</a>
        <div class="jwt-section">
          <label>{{w.jwt}}</label>
          <div class="key-box" id="regJwtBox"></div>
        </div>
      </div>
    </div>
  </div>
</div>
</div>

</div>
<script>
const W={{WORDS}};
let regOwner='',regPass='';

function switchTab(name){
  document.querySelectorAll('.tab').forEach(function(t){t.classList.remove('active')});
  document.querySelectorAll('.tab-panel').forEach(function(p){p.classList.remove('active')});
  document.querySelector('.tab[data-tab="'+name+'"]').classList.add('active');
  document.getElementById('panel-'+name).classList.add('active');
}

async function api(method,path,body){
  const h={'Content-Type':'application/json'};
  const r=await fetch(path,{method,headers:h,body:body?JSON.stringify(body):undefined,credentials:'same-origin'});
  return r.json();
}

async function apiNoAdmin(method,path,body){
  const h={'Content-Type':'application/json'};
  const r=await fetch(path,{method,headers:h,body:body?JSON.stringify(body):undefined});
  return r.json();
}

function show(id,html,cls){const el=document.getElementById(id);el.className='result '+(cls||'');el.innerHTML=html;el.classList.remove('hidden');}
function esc(s){const d=document.createElement('div');d.textContent=String(s??'');return d.innerHTML;}
function rolesText(roles){return W.roles+': '+[].concat(roles).map(function(r){return r==='owner'?W.roleOwner:r==='operator'?W.roleOperator:r}).join(', ');}
/* The refusal in the reader's words when the page has them, else the server's own message. */
function refusal(r,fallback){const e=r.error;return W.refused[(e&&e.code)||r.code]||(e&&e.message)||(typeof e==='string'&&e)||fallback;}

function showLoginSuccess(token,roles,dashUrl){
  document.getElementById('loginResult').classList.add('hidden');
  document.getElementById('loginRoles').textContent=rolesText(roles);
  document.getElementById('loginDashLink').href=dashUrl||'/v1/admin';
  document.getElementById('loginJwtBox').textContent=token;
  document.getElementById('loginSuccess').classList.remove('hidden');
}

/* ── PASSWORD LOGIN ── */
async function doPasswordLogin(){
  const user=document.getElementById('loginUser').value.trim();
  const pass=document.getElementById('loginPass').value;
  if(!user||!pass){show('loginResult',W.loginNeeds,'result-err');return;}
  document.getElementById('btnPwLogin').disabled=true;
  document.getElementById('btnPwLogin').textContent=W.signingIn;
  document.getElementById('loginSuccess').classList.add('hidden');
  try{
    const r=await apiNoAdmin('POST','/v1/ghii/login',{username:user,password:pass});
    if(r.error_code||!r.data){
      show('loginResult',esc(r.error&&r.error.code==='AUTH_REQUIRED'?W.wrongLogin:refusal(r,(r.data&&r.data.error)||W.loginFailed)),'result-err');
      document.getElementById('btnPwLogin').disabled=false;document.getElementById('btnPwLogin').textContent=W.login;return;
    }
    var d=r.data;
    // Store session in localStorage so aimeat-auth.js picks it up on dashboard load.
    // SECURITY (M-5): never persist a private key here — nothing reads it, and a stored
    // private key is pure XSS-theft surface. Only the non-secret session fields + the JWT.
    try{localStorage.setItem('aimeat_session',JSON.stringify({owner:d.owner.name,gaii:d.agent.gaii,ghii:d.ghii.ghii,jwt:d.token}));}catch(e){}
    showLoginSuccess(d.token,['owner','operator'],'/v1/admin');
    document.getElementById('btnPwLogin').textContent=W.login;
    document.getElementById('btnPwLogin').disabled=false;
  }catch(e){show('loginResult',W.networkError+': '+esc(e.message),'result-err');document.getElementById('btnPwLogin').disabled=false;document.getElementById('btnPwLogin').textContent=W.login;}
}

/* ── REGISTER ── */
async function doRegister(){
  const name=document.getElementById('regOwner').value.trim();
  const dname=document.getElementById('regDisplay').value.trim();
  const password=document.getElementById('regPassword').value;
  if(!name||!password){show('regResult',W.registerNeeds,'result-err');return;}
  document.getElementById('btnRegister').disabled=true;
  try{
    const setupCode=document.getElementById('regSetupCode').value.trim();
    const body={name:name,display_name:dname||undefined,password:password,setupCode:setupCode||undefined};
    const r=await api('POST','/v1/admin/setup/register',body);
    if(!r.ok){show('regResult',esc(refusal(r,W.registerFailed)),'result-err');document.getElementById('btnRegister').disabled=false;return;}
    var made=r.data;
    regOwner=made.owner.name;regPass=password;
    var msg='<strong>'+esc(W.created)+'</strong> '+esc(rolesText(made.owner.roles));
    if(made.has_password)msg+='<br/><span class="label-tag">'+esc(W.passwordOn)+'</span>';
    show('regResult',msg,'result-ok');
    document.getElementById('regPrivateKey').textContent=made.private_key;
    document.getElementById('regPublicKey').textContent=made.public_key;
    document.getElementById('regKeys').classList.remove('hidden');
  }catch(e){show('regResult',W.networkError+': '+esc(e.message),'result-err');document.getElementById('btnRegister').disabled=false;}
}

async function doRegToken(){
  if(!regOwner||!regPass){show('regTokenResult',W.registerFirst,'result-err');return;}
  document.getElementById('btnRegToken').disabled=true;
  document.getElementById('btnRegToken').textContent=W.signingIn;
  try{
    // The password sign-in, as on the Login tab: the account-key sign-in was removed in 4.0.0.
    const r=await apiNoAdmin('POST','/v1/ghii/login',{username:regOwner,password:regPass});
    if(r.error_code||!r.data){show('regTokenResult',esc(refusal(r,W.loginFailed)),'result-err');document.getElementById('btnRegToken').disabled=false;document.getElementById('btnRegToken').textContent=W.loginAndOpen;return;}
    var d=r.data;
    try{localStorage.setItem('aimeat_session',JSON.stringify({owner:d.owner.name,gaii:d.agent.gaii,ghii:d.ghii.ghii,jwt:d.token}));}catch(e){}
    regPass='';
    document.getElementById('regTokenResult').classList.add('hidden');
    document.getElementById('regRoles').textContent=rolesText((d.owner&&d.owner.roles)||['owner','operator']);
    document.getElementById('regDashLink').href='/v1/admin';
    document.getElementById('regJwtBox').textContent=d.token;
    document.getElementById('regSuccess').classList.remove('hidden');
    document.getElementById('btnRegToken').classList.add('hidden');
  }catch(e){show('regTokenResult',W.networkError+': '+esc(e.message),'result-err');document.getElementById('btnRegToken').disabled=false;document.getElementById('btnRegToken').textContent=W.loginAndOpen;}
}

/* ── Bind event listeners ── */
document.querySelectorAll('.tab[data-tab]').forEach(function(t){t.addEventListener('click',function(){switchTab(t.getAttribute('data-tab'))})});
document.getElementById('btnPwLogin').addEventListener('click',doPasswordLogin);
// The route fills in the tab to open on: register while the node has no operator, login after.
switchTab('{{START_TAB}}');
document.getElementById('btnRegister').addEventListener('click',doRegister);
document.getElementById('btnRegToken').addEventListener('click',doRegToken);
</script>
</body></html>`;
