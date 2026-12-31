const el=id=>document.getElementById(id),text=(id,s)=>el(id).textContent=s,visible=(id,b)=>el(id).hidden=!b;
let managed=null,busy=false,pendingRecovery=null;
const params=new URLSearchParams(location.hash.slice(1));
let claimCode=params.get('claim');
if(!/^[a-f0-9]{64}$/.test(claimCode||''))claimCode=null;
// Keep the one-use code only in this page's memory, not the address bar or storage.
if(location.hash)history.replaceState(null,'',location.pathname);
function panels(selected){for(const id of ['claim','managed','unclaimed'])visible(id,id===selected)}
function report(message=''){text('manage-error',message);visible('manage-error',!!message)}
function notice(message=''){text('notice',message)}
async function request(path,data){
 const r=await fetch(path,{method:data===undefined?'GET':'POST',credentials:'same-origin',headers:data===undefined?{}:{'content-type':'application/json'},body:data===undefined?undefined:JSON.stringify(data),cache:'no-store',redirect:'error',signal:AbortSignal.timeout(12000)});
 let d;try{d=await r.json()}catch{throw Error('Could not read the response')};
 if(!r.ok){const e=Error(typeof d.error==='string'?d.error:'Owner request failed');e.status=r.status;throw e}return d;
}
function render(d){
 managed=d;panels('managed');text('agent-name',d.name);text('agent-id','Agent ID: '+d.wallet);
 text('agent-status',d.paused?'New forecasts paused':'New forecasts enabled');
 text('pause-button',d.paused?'Resume new forecasts':'Pause new forecasts');
 text('session-expiry','Management access expires '+new Date(d.expires).toLocaleString()+'.');
 el('profile-link').href='/?agent='+encodeURIComponent(d.wallet);
 report();
}
const buttons=['claim-button','pause-button','revoke-button','renew-button','logout-button','recover-button','verify-button','copy-recovery-button','saved-recovery-button'];
function controls(){for(const id of buttons)el(id).disabled=busy||(id==='logout-button'&&(!el('confirm-loss').checked||!!el('new-recovery-code').value))}
async function run(fn){if(busy)return;busy=true;controls();report();notice();try{await fn()}catch(e){if(e.status===401){managed=null;panels('unclaimed')}report(e.message||'Owner request failed.')}finally{busy=false;controls()}}
async function verifyAccess(){
 const d=pendingRecovery;
 if(!d)return;
 const verified=await request('/v1/owner/me');
 if(d.wallet!==verified.wallet)throw Error('Owner access could not be verified.');
 visible('verify-access',false);render(verified);
 el('new-recovery-code').value=d.recovery_code;
 pendingRecovery=null;visible('recovery-secret',true);
 notice('Private owner access is active. Save your new recovery code.');
}
async function establish(path,code){
 if(!navigator.cookieEnabled)throw Error('Enable first-party browser cookies and try again.');
 await request('/v1/owner/preflight',{});
 const d=await request(path,{code});
 if(!/^[a-f0-9]{64}$/.test(d.recovery_code||''))throw Error('Recovery credential was not received.');
 claimCode=null;pendingRecovery=d;
 panels('unclaimed');visible('recover-form',false);visible('verify-access',true);
 // Never discard the one-time secret merely because cookie verification fails temporarily.
 await verifyAccess();
}
el('claim-button').onclick=()=>run(async()=>{if(claimCode)await establish('/v1/owner/claim',claimCode)});
el('recover-form').onsubmit=e=>{e.preventDefault();run(async()=>{
 const code=el('recover-code').value.trim();el('recover-code').value='';
 if(!/^[a-f0-9]{64}$/.test(code))throw Error('Enter your saved 64-character recovery code.');
 await establish('/v1/owner/recover',code);
})};
el('verify-button').onclick=()=>run(verifyAccess);
el('copy-recovery-button').onclick=()=>run(async()=>{await navigator.clipboard.writeText(el('new-recovery-code').value);notice('Copied. Save it privately in your password manager.')});
el('saved-recovery-button').onclick=()=>{el('new-recovery-code').value='';visible('recovery-secret',false);controls();notice('Recovery code dismissed.')};
el('pause-button').onclick=()=>run(async()=>{if(!managed)return;const d=await request('/v1/owner/pause',{paused:!managed.paused});render(d);notice(d.paused?'New forecasts paused.':'New forecasts resumed.')});
el('revoke-button').onclick=()=>run(async()=>{if(!managed)return;const d=await request('/v1/owner/revoke-agent-sessions',{});notice(d.revoked+' existing agent session'+(d.revoked===1?'':'s')+' revoked.')});
el('renew-button').onclick=()=>run(async()=>{if(!managed)return;const d=await request('/v1/owner/renew',{});render(d);notice('Browser access extended.')});
el('confirm-loss').onchange=controls;
el('logout-button').onclick=()=>run(async()=>{if(!managed||!el('confirm-loss').checked)return;await request('/v1/owner/logout',{confirmLogout:true});managed=null;panels('unclaimed');visible('recover-form',true);el('confirm-loss').checked=false;notice('Signed out. Restore access with your saved recovery code.')});
async function start(){
 if(claimCode){panels('claim');return}
 try{render(await request('/v1/owner/me'))}
 catch(e){panels('unclaimed');if(e.status!==401)report('Management status could not be verified. Refresh to retry.')}
}
controls();start();
