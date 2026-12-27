(() => {
  const isAdmin = location.pathname === '/admin';
  if(!isAdmin) return;
  const host = document.querySelector('.ledger-container');
  if (!host) return;
  const panel=document.createElement('section'); panel.className='reservation-tools admin-reservation-panel';
  const heading=document.createElement('h2'); heading.textContent='Reservations';
  const help=document.createElement('p'); help.textContent='Review pending requests, confirm availability and record guest arrivals.';
  const search=document.createElement('input'); search.placeholder='Phone, name or booking reference'; search.setAttribute('aria-label','Search reservations');
  const dateField=document.createElement('label'); dateField.className='res-field';
  const dateLabel=document.createElement('span'); dateLabel.textContent='Booking date';
  const date=document.createElement('input'); date.type='date'; date.setAttribute('aria-label','Booking date');
  dateField.append(dateLabel,date);
  const refresh=document.createElement('button'); refresh.type='button'; refresh.textContent='Check reservations';
  const status=document.createElement('p'); status.setAttribute('role','status');
  const pastNote=document.createElement('p'); pastNote.className='res-past-note';
  const pastText=document.createElement('span'); pastText.className='res-past-text';
  const pastToggle=document.createElement('button'); pastToggle.type='button'; pastToggle.className='res-past-toggle'; pastToggle.hidden=true;
  pastNote.append(pastText,pastToggle);
  const list=document.createElement('div');
  panel.append(heading,help);
  panel.append(search,dateField,refresh,status,pastNote,list);
  const ledgerHead=document.querySelector('#ledger-section-head');
  const customerReport=document.querySelector('#customer-report');
  if(ledgerHead) ledgerHead.insertAdjacentElement('beforebegin',panel);
  else if(customerReport) customerReport.insertAdjacentElement('afterend',panel);
  else host.append(panel);
  // The programme desk sits under reservations, not above them.
  const loyaltyPanel=document.querySelector('#loyalty-report');
  if(loyaltyPanel) panel.insertAdjacentElement('afterend',loyaltyPanel);

  let records=[];
  let hiddenPast=0;
  let showPast=false;
  let canDelete=false;
  let deletedRecords=[];
  const removedHost=document.createElement('div');
  removedHost.className='feedback-deleted'; removedHost.hidden=true;
  panel.append(removedHost);

  function rangeParams() {
    const range = typeof window.ledgerRange === 'function' ? window.ledgerRange() : { from: '', to: '' };
    const params = [];
    if (range.from) params.push(`from=${encodeURIComponent(range.from)}`);
    if (range.to) params.push(`to=${encodeURIComponent(range.to)}`);
    if (showPast) params.push('past=1');
    return params.length ? `?${params.join('&')}` : '';
  }

  function ranged() {
    const range = typeof window.ledgerRange === 'function' ? window.ledgerRange() : { from: '', to: '' };
    return Boolean(range.from || range.to);
  }

  function renderPastNote() {
    pastToggle.hidden = true;
    if (ranged()) { pastText.textContent = 'Showing the chosen dates, past bookings included.'; return; }
    if (showPast) { pastText.textContent = 'Past bookings are showing. '; pastToggle.hidden = false; pastToggle.textContent = 'Hide past'; return; }
    if (!hiddenPast) { pastText.textContent = ''; return; }
    pastText.textContent = `${hiddenPast} past booking${hiddenPast===1?'':'s'} hidden. `;
    pastToggle.hidden = false;
    pastToggle.textContent = `Show past (${hiddenPast})`;
  }

  const STATUS_TEXT={pending:'Pending',confirmed:'Confirmed',arrived:'Arrived',seated:'Seated',completed:'Completed',declined:'Declined',cancelled:'Cancelled','no-show':'No-show'};
  // One primary step, at most one secondary step, and the destructive steps kept apart.
  const ACTIONS={
    pending:[
      {next:'confirmed',label:'Confirm booking',short:'Confirm',kind:'primary'},
      {next:'arrived',label:'Confirm and mark arrived',short:'Confirm + arrived',kind:'secondary'},
      {next:'declined',label:'Decline request',short:'Decline',kind:'destructive'},
      {next:'cancelled',label:'Cancel booking',short:'Cancel',kind:'destructive'}
    ],
    confirmed:[
      {next:'arrived',label:'Mark arrived',short:'Mark arrived',kind:'primary'},
      {next:'no-show',label:'Mark no-show',short:'No-show',kind:'destructive'},
      {next:'cancelled',label:'Cancel booking',short:'Cancel',kind:'destructive'}
    ],
    arrived:[{next:'seated',label:'Assign table and seat',short:'Seat guest',kind:'primary'}],
    seated:[{next:'completed',label:'Complete visit',short:'Complete',kind:'primary'}]
  };
  const SAVE_LABEL={confirmed:'Confirm booking',arrived:'Save arrival',declined:'Decline request',cancelled:'Cancel booking',seated:'Save table',completed:'Complete visit','no-show':'Mark no-show'};

  function load() {
    return (async()=>{ try {
      const response=await fetch(`/api/admin/reservations${rangeParams()}`); const data=await response.json();
      if(!response.ok) throw new Error(data.error);
      records=data.reservations; hiddenPast=data.hiddenPast||0;
      canDelete=Boolean(data.canDelete); deletedRecords=data.deleted||[];
      const pending=records.filter(r=>r.status==='pending').length;
      status.textContent=`${pending} pending request${pending===1?'':'s'} · ${ranged()?'chosen dates':'today and ahead'} · updated ${new Date().toLocaleTimeString()}.`;
      renderPastNote(); render();return true;
    } catch(e) { records=[]; list.replaceChildren(); status.textContent=e.message;return false; } })();
  }

  function fact(term,value) {
    if(value===undefined||value===null||value==='') return null;
    const wrap=document.createElement('div'), dt=document.createElement('dt'), dd=document.createElement('dd');
    dt.textContent=term; dd.textContent=value; wrap.append(dt,dd); return wrap;
  }

  function textField(text,type,value,hint) {
    const label=document.createElement('label'); label.className='res-field';
    const span=document.createElement('span'); span.textContent=text;
    const input=document.createElement('input'); input.type=type; input.value=value||'';
    label.append(span,input);
    if(hint){const small=document.createElement('small');small.className='res-field__hint';small.textContent=hint;label.append(small);}
    label.field=input; return label;
  }

  function refFact(id) {
    const wrap=document.createElement('div'), dt=document.createElement('dt'), dd=document.createElement('dd');
    dt.textContent='Reference';
    const btn=document.createElement('button'); btn.type='button'; btn.className='res-card__ref';
    const short=id.slice(0,8)+'…';
    btn.title=`${id} — click to copy`;
    btn.textContent=short;
    btn.setAttribute('aria-label',`Copy booking reference ${id}`);
    btn.onclick=async()=>{
      try { await navigator.clipboard.writeText(id); btn.textContent='Copied'; }
      catch { btn.textContent='Press to copy'; }
      setTimeout(()=>{ btn.textContent=short; },1400);
    };
    dd.append(btn); wrap.append(dt,dd); return wrap;
  }

  function switchField(title,hint) {
    const label=document.createElement('label'); label.className='res-switch';
    const input=document.createElement('input'); input.type='checkbox';
    const track=document.createElement('span'); track.className='res-switch__track'; track.append(document.createElement('span'));
    const text=document.createElement('span'); text.className='res-switch__text';
    const b=document.createElement('b'); b.textContent=title;
    const small=document.createElement('small'); small.textContent=hint;
    text.append(b,small);
    label.append(input,track,text);
    label.field=input; return label;
  }

  function openEditor(card, editor, r, step) {
    editor.replaceChildren();
    editor.hidden=false;
    const head=document.createElement('p'); head.className='res-editor__head';
    head.textContent=step.label;
    editor.append(head);
    const fields=document.createElement('div'); fields.className='res-editor__fields'; editor.append(fields);
    const capacity=['confirmed','arrived'].includes(step.next)?switchField('Seating availability checked','Only continue if the room can seat this party'):null;
    const pax=step.next==='arrived'?textField('Actual arriving party size','number',r.pax):null;
    if(pax){pax.field.min='1';pax.field.max='50';}
    const table=step.next==='seated'?textField('Table number','text','', 'Shown to the guest and the floor team'):null;
    const reason=['cancelled','declined','no-show'].includes(step.next)?textField('Reason','text','','Communicate this to the guest'):null;
    for(const node of [capacity,pax,table,reason]) if(node) fields.append(node);
    if(!fields.childElementCount) fields.remove();

    const row=document.createElement('div'); row.className='res-editor__actions';
    const save=document.createElement('button'); save.type='button'; save.className='res-action res-action--primary res-action--save';
    save.textContent=SAVE_LABEL[step.next]||step.label;
    const close=document.createElement('button'); close.type='button'; close.className='res-action res-action--quiet res-action--close';
    close.textContent='Close without saving';
    row.append(save,close);
    const message=document.createElement('p'); message.className='res-editor__message'; message.setAttribute('role','status');
    editor.append(row,message);
    close.onclick=()=>{editor.replaceChildren(); editor.hidden=true;};
    save.onclick=async()=>{
      const body={id:r.id,version:r.version,status:step.next,capacity_checked:capacity?.field.checked,actual_pax:pax?Number(pax.field.value):undefined,table_number:table?.field.value,reason:reason?.field.value};
      save.disabled=true;
      try {
        const response=await fetch('/api/admin/reservations/action',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});const data=await response.json();
        if(!response.ok) throw new Error(data.error);
        await load();
        if(step.next==='arrived') {const saved=document.createElement('p');saved.className='res-card__notice';saved.textContent='Arrival saved in the leads panel. This booking already has a visit; do not enter it again.';list.prepend(saved);}
        if(isAdmin) document.dispatchEvent(new Event('reservations-changed'));
      } catch(e) {message.textContent=e.message;}finally{save.disabled=false;}
    };
  }

  function render() {
    list.replaceChildren();
    const outlet=document.querySelector('#outlet-filter')?.value;
    const term=search.value.trim().toLowerCase();
    const rows=records.filter(r=>(!outlet||r.outlet===outlet)&&(!date.value||r.date===date.value)&&(!term||[r.name,r.mobile,r.id].some(v=>v.toLowerCase().includes(term)))).sort((a,b)=>`${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));
    if(!rows.length) { list.textContent='No matching reservations. Continue normal walk-in entry if appropriate.'; renderRemoved(); return; }
    for(const r of rows) {
      const card=document.createElement('article'); card.className='reservation-card'; card.dataset.status=r.status;

      const head=document.createElement('header'); head.className='res-card__head';
      const ident=document.createElement('div'); ident.className='res-card__ident';
      const title=document.createElement('h3'); title.className='res-card__name'; title.textContent=r.name;
      const sub=document.createElement('p'); sub.className='res-card__sub';
      sub.textContent=r.outlet;
      ident.append(title,sub);
      const pill=document.createElement('span'); pill.className='res-card__status'; pill.dataset.status=r.status;
      pill.textContent=STATUS_TEXT[r.status]||r.status;
      head.append(ident,pill);

      const facts=document.createElement('dl'); facts.className='res-card__facts';
      for(const node of [fact('Date',r.date),fact('Time',r.time),fact('Party',`${r.pax} guests`),fact('Arriving',r.actual_pax?`${r.actual_pax} guests`:null),fact('Table',r.table_number),fact('Phone',r.mobile),refFact(r.id)]) if(node) facts.append(node);

      card.append(head,facts);
      if(r.notes){const note=document.createElement('p'); note.className='res-card__note'; note.textContent=r.notes; card.append(note);}

      const actions=document.createElement('div'); actions.className='res-actions';
      const groups={primary:document.createElement('div'),secondary:document.createElement('div'),destructive:document.createElement('div')};
      groups.primary.className='res-actions__primary';
      groups.secondary.className='res-actions__secondary';
      groups.destructive.className='res-actions__destructive';
      const editor=document.createElement('div'); editor.className='res-editor'; editor.hidden=true;

      for(const step of ACTIONS[r.status]||[]) {
        const b=document.createElement('button'); b.type='button';
        b.className=`res-action res-action--${step.kind}`;
        const full=document.createElement('span'); full.className='res-action-full'; full.textContent=step.label;
        const short=document.createElement('span'); short.className='res-action-short'; short.textContent=step.short;
        b.append(full,short);
        b.onclick=()=>openEditor(card,editor,r,step);
        groups[step.kind].append(b);
      }
      if(canDelete) {
        const b=document.createElement('button'); b.type='button'; b.className='res-action res-action--destructive';
        const full=document.createElement('span'); full.className='res-action-full'; full.textContent='Remove booking';
        const short=document.createElement('span'); short.className='res-action-short'; short.textContent='Remove';
        b.append(full,short);
        b.onclick=async()=>{
          if(!window.confirm('Remove this booking? It is kept, with its history, and can be restored.')) return;
          try {
            const response=await fetch('/api/admin/reservations/delete',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id:r.id})});
            const data=await response.json(); if(!response.ok) throw new Error(data.error);
            await load();
          } catch(e) { status.textContent=e.message; }
        };
        groups.destructive.append(b);
      }
      for(const key of ['primary','secondary','destructive']) {
        if(groups[key].childElementCount) actions.append(groups[key]);
      }
      if(actions.childElementCount) card.append(actions);
      card.append(editor);

      const audit=document.createElement('details'); audit.className='res-card__history';
      const summary=document.createElement('summary'); summary.textContent='Booking history'; audit.append(summary);
      for(const event of r.history){const p=document.createElement('p');p.textContent=`${event.at} · ${event.actor}: ${event.from} → ${event.to} ${event.reason}`;audit.append(p);}
      card.append(audit);
      list.append(card);
    }
    renderRemoved();
  }

  // Removed bookings are kept for the super admin, with a way back.
  function renderRemoved() {
    removedHost.replaceChildren();
    removedHost.hidden = !canDelete || !deletedRecords.length;
    if(removedHost.hidden) return;
    const head=document.createElement('p'); head.className='feedback-deleted-head'; head.textContent=`Removed bookings · ${deletedRecords.length}`; removedHost.append(head);
    for(const r of deletedRecords) {
      const row=document.createElement('div'); row.className='feedback-deleted-row';
      const text=document.createElement('span'); text.className='feedback-deleted-text';
      const when=r.deleted_at?new Intl.DateTimeFormat('en-IN',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Kolkata'}).format(new Date(r.deleted_at)):'';
      text.textContent=`${r.name} · ${r.date} ${r.time} · ${r.outlet} · ${r.pax} guests · removed ${when}${r.delete_reason?` · ${r.delete_reason}`:''}`;
      const restore=document.createElement('button'); restore.type='button'; restore.className='feedback-restore'; restore.textContent='Restore';
      restore.onclick=async()=>{
        try {
          const response=await fetch('/api/admin/reservations/restore',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id:r.id})});
          const data=await response.json(); if(!response.ok) throw new Error(data.error);
          await load();
        } catch(e) { status.textContent=e.message; }
      };
      row.append(text,restore); removedHost.append(row);
    }
  }

  refresh.onclick=load;search.oninput=render;date.onchange=render;
  pastToggle.onclick=()=>{ showPast=!showPast; load(); };
  document.addEventListener('range-changed',()=>{ showPast=false; load(); });
  document.querySelector('#outlet-filter')?.addEventListener('change',render);
  document.querySelector('#outlet-select')?.addEventListener('change',render);
  document.querySelectorAll('.filter-pill').forEach(b=>b.addEventListener('click',()=>setTimeout(render,0)));
  load();setInterval(()=>{if(!document.hidden&&!document.querySelector('#dashboard-view').hidden)load();},15000);document.querySelector('#login-form')?.addEventListener('submit',()=>setTimeout(load,1200));
})();
