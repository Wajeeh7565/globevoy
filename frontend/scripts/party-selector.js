// Job 131 traveller panel, retaining the production form as the only passenger source.
(() => {
  const $=s=>document.querySelector(s);
  const field=$('.field.travelers'),input=$('#travelers');
  if(!input||!field)return;
  const WHO=[['solo','Solo'],['partner','Partner'],['friends','Friends']];
  field.classList.add('gv-party');
  // The original label, input and stepper stay in the page (home.js holds the input); only the stepper is hidden.
  const label = field.querySelector('label');
  if (label) { label.htmlFor = 'party-trigger'; label.id = 'party-label'; label.querySelector('.sr-only')?.remove(); }
  field.querySelector('.traveler-controls').hidden = true;
  field.insertAdjacentHTML('beforeend', `
    <button type="button" class="gv-party-trigger" id="party-trigger" aria-haspopup="dialog" aria-expanded="false" aria-controls="party-panel"><span id="party-summary"></span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m7 10 5 5 5-5"/></svg></button>
    <div class="gv-party-panel" id="party-panel" role="dialog" aria-modal="false" aria-labelledby="party-title" hidden>
      <h2 id="party-title" class="sr-only">Who’s travelling</h2>
      <fieldset class="gv-who"><legend>Who’s travelling?</legend><div class="gv-who-opts">${WHO.map(([k, l]) => `<button type="button" data-who="${k}" aria-pressed="false">${l}</button>`).join('')}</div></fieldset>
      <div class="gv-row"><div><strong>Adults</strong><span>18 and over. Up to 12 adults. Child pricing is unavailable.</span></div><div class="gv-step" role="group" aria-label="Adults">
        <button type="button" data-step="adults" data-d="-1" aria-label="Remove an adult">−</button><output id="party-adults" aria-live="polite"></output><button type="button" data-step="adults" data-d="1" aria-label="Add an adult">+</button></div></div>
      <button class="gv-done" type="button">Done</button>
    </div>`);
  const panel=$('#party-panel'),toggle=$('#party-trigger');
  function refresh(){
    const count=Number(input.value);
    $('#party-summary').textContent=count+(count===1?' adult':' adults');
    $('#party-adults').textContent=count;
    $('[data-d="-1"]').disabled=count<=1;
    $('[data-d="1"]').disabled=count>=Number(input.max);
  }
  function open(on){document.body.classList.toggle('gv-party-open',on);panel.hidden=!on;toggle.setAttribute('aria-expanded',String(on));refresh()}
  toggle.onclick=()=>open(panel.hidden);
  panel.onclick=e=>{
    const b=e.target.closest('button');if(!b)return;
    if(b.classList.contains('gv-done')){open(false);toggle.focus();return}
    if(b.dataset.who)input.value=b.dataset.who==='solo'?1:2;
    else input.value=Math.min(Number(input.max),Math.max(1,Number(input.value)+Number(b.dataset.d)));
    for(const k of panel.querySelectorAll('[data-who]'))k.setAttribute('aria-pressed',String(b===k));
    input.dispatchEvent(new Event('input',{bubbles:true}));refresh();
  };
  document.addEventListener('click',e=>{if(!panel.hidden&&!field.contains(e.target))open(false)});
  field.addEventListener('keydown',e=>{if(e.key==='Escape'){open(false);toggle.focus()}});
  input.addEventListener('change',refresh);refresh();
})();
