import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import puppeteer from 'puppeteer-core';
import {KIOSK_EXPORT_LIMITS} from '../src/utils/kioskExportLimits.js';
const executablePath = [
  process.env.MIND24_TEST_BROWSER,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(path=>path&&existsSync(path));
assert.ok(executablePath, 'Chrome o Edge es necesario para la prueba del modal.');
const browser = await puppeteer.launch({ executablePath, headless: true, args:['--disable-gpu'] });
try {
  const page=await browser.newPage();
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  await page.setRequestInterception(true);
  const portalHtml=readFileSync(new URL('../public/mis-checadas.html',import.meta.url),'utf8');
  const portalScript=readFileSync(new URL('../public/mis-checadas.js',import.meta.url),'utf8');
  const fakePortal='https://mind24.test';
  const homeHtml=readFileSync(new URL('../../index.html',import.meta.url),'utf8');
  const kioskHtml=readFileSync(new URL('../public/reloj-checador.html',import.meta.url),'utf8');
  const kioskScript=readFileSync(new URL('../public/reloj-checador.js',import.meta.url),'utf8');
  const credentials={userNumber:'123456789',activationCode:'81234567',password:'Prueba-Local-2026'};
  const workspaceToken='W'.repeat(43);
  const fakeKey='K'.repeat(32);
  let signedIn=false,activated=false,ticket=null,workspaceExchange=null,mark=null;
  page.on('request',req=>{
    const url=new URL(req.url());
    if(url.protocol==='file:') return req.continue();
    if(url.origin!==fakePortal) return req.abort();
    const json=(data,status=200)=>req.respond({status,contentType:'application/json',body:JSON.stringify(data)});
    const body=()=>JSON.parse(req.postData());
    switch(url.pathname){
      case '/': return req.respond({contentType:'text/html; charset=utf-8',body:homeHtml});
      case '/empleado': return req.respond({contentType:'text/html; charset=utf-8',body:portalHtml});
      case '/empleado/portal.js': return req.respond({contentType:'text/javascript; charset=utf-8',body:portalScript});
      case '/api/mis-checadas/activate': {
        const input=body();
        if(activated||input.userNumber!==credentials.userNumber||input.activationCode!==credentials.activationCode||
          input.password!==credentials.password) return json({message:'Código inválido'},401);
        activated=true;
        signedIn=true;
        return json({ok:true});
      }
      case '/api/mis-checadas/login': {
        const input=body();
        if(!activated||input.userNumber!==credentials.userNumber||input.password!==credentials.password||
          'activationCode' in input) return json({message:'Credenciales inválidas'},401);
        signedIn=true;
        return json({ok:true});
      }
      case '/api/mis-checadas/logout': signedIn=false; return json({ok:true});
      case '/api/mis-checadas/dashboard': return signedIn
        ?json({name:'Persona Prueba',organizationName:'Empresa simulada',hasAttendance:true}):json({},401);
      case '/api/mis-checadas/history': return signedIn?json({
        employee:{name:'Persona Prueba',code:'A01'},organizationName:'Empresa simulada',timeZone:'America/Mexico_City',
        from:'2026-12-14',to:'2026-12-15',days:[
          {date:'2026-12-15',canRequest:true,clarifications:ticket?[ticket]:[],
            punches:[{id:'test-punch',type:'CHECK_IN',recordedAt:'2026-12-15T14:00:00Z',canRequest:true}]},
          {date:'2026-12-14',canRequest:false,clarifications:[],
            punches:[{id:'expired',type:'CHECK_OUT',recordedAt:'2026-12-14T22:00:00Z',canRequest:false}]},
        ],
      }):json({},401);
      case '/api/mis-checadas/clarifications': {
        if(!signedIn) return json({message:'Vuelve a iniciar sesión.'},401);
        const input=body();
        if(!signedIn||input.date!=='2026-12-15'||input.punchId!=='test-punch'||!input.requestId||
          input.message!=='Revisar mi entrada.'||'employeeId' in input) return json({},400);
        ticket={id:'request-1',date:input.date,punchAt:'2026-12-15T14:00:00Z',message:input.message,createdAt:'2026-12-15T16:00Z',punchType:'CHECK_IN',resolvedAt:null};
        return json(ticket,201);
      }
      case '/api/timeclock/public/exchange': workspaceExchange=body();return json({ok:true});
      case '/checador': return req.respond({contentType:'text/html',body:'<p>Workspace</p>'});
      case '/reloj-checador': return req.respond({contentType:'text/html; charset=utf-8',body:kioskHtml});
      case '/reloj-checador/kiosk.js': return req.respond({contentType:'text/javascript; charset=utf-8',body:kioskScript});
      case '/api/reloj-checador/contexto': return json({organizationName:'Empresa simulada'});
      case '/api/reloj-checador/identificar':
        if(body().publicKey!==fakeKey||body().punchKey!=='001234') return json({},401);
        return json({fullName:'Persona Prueba',revision:0,actions:['CHECK_IN'],photoActions:[],locationActions:[]});
      case '/api/reloj-checador/marcar':
        mark=body();
        return json({type:mark.type,recordedAt:'2026-12-15T14:00:00Z',timeZone:'America/Mexico_City'});
      default: return req.abort();
    }
  });
  for(const width of [1280,390,320]){
    signedIn=false;
    activated=false;
    ticket=workspaceExchange=mark=null;
    await page.setViewport({width,height:780,isMobile:width<500,hasTouch:width<500});
    await page.goto(new URL('../../index.html',import.meta.url).href,{waitUntil:'domcontentloaded'});
    const states=await page.evaluate(async (limits,access)=>{
      kioskDayToday='2026-12-15';
      kioskPayrollWeekEnd=3;
      kioskExportLimits=limits;
      kioskExportEmployees=[
        {id:'a',fullName:'Luz Pineda',code:'A01',isActive:true},
        {id:'b',fullName:'Nicolás de la Vega Villaseñor de los Ángeles',code:'B02',isActive:false},
        {id:'c',fullName:'Sara',code:'C03',isActive:true},
      ];
      document.getElementById('kiosk-day-date').value='2026-10-19';
      const issues=[
        {name:'Luz Pineda',code:'A01',date:'2026-10-19',labels:['Salida anticipada (47 min)','Checada incompleta']},
        {name:'Sara',code:'C03',date:'2026-10-20',labels:['Salida posterior al horario','Retardo (12 min)']},
      ];
      window.apiJson=async url=>{
        if(url.includes('/daily')){
          const date=new URLSearchParams(url.split('?')[1]).get('date')??kioskDayToday;
          return {date,today:kioskDayToday,people:[]};
        }
        return {issues,ended:true};
      };
      const target=document.getElementById('kiosk-export-dialog');
      for(let parent=target.parentElement;parent;parent=parent.parentElement) parent.classList.remove('hidden');
      kioskOpenExport();
      const dialog=document.getElementById('kiosk-export-dialog');
      const form=dialog.querySelector('form');
      const people=document.getElementById('kiosk-export-employees');
      const search=document.getElementById('kiosk-export-employee-search');
      const list=document.getElementById('kiosk-export-employee-list');
      const download=document.getElementById('kiosk-export-download');
      const state={defaults:people.querySelector('[data-all]').checked&&form.elements.period.value==='payroll'&&
        form.elements.format.value==='pdf'&&download.textContent==='Descargar PDF'};
      await Promise.resolve();
      const review=document.getElementById('kiosk-period-review');
      review.querySelector('summary').click();
      state.issueCount=document.getElementById('kiosk-period-count').textContent==='4'&&
        document.getElementById('kiosk-period-status').textContent==='4 incidencias en 2 jornadas.'&&
        review.querySelectorAll('#kiosk-period-issues > li').length===2&&
        review.querySelectorAll('.kiosk-period-issue-labels li').length===4;
      const closed={action:'close',actorName:'Admin de prueba',at:'2026-10-22T16:00:00Z'};
      Object.assign(kioskPeriodReview.result,{issues:[],settledCount:4,period:{closedAt:closed.at,history:[closed]},timeZone:'America/Mexico_City'});
      kioskRenderPeriodReview();
      state.closedReview=review.querySelector('#kiosk-period-issues').childElementCount===0&&
        document.getElementById('kiosk-period-label').textContent==='Incidencias asentadas'&&
        document.getElementById('kiosk-period-count').textContent==='4'&&
        document.getElementById('kiosk-period-change').textContent==='Reabrir corte';
      const settings=document.getElementById('kiosk-period-settings');
      const history=document.getElementById('kiosk-period-history-fold');
      state.historyCollapsed=!settings.open&&!history.open&&!history.hidden;
      Object.assign(kioskPeriodReview.result,{issues:[issues[1]],settledCount:2,period:null,overlap:{from:'2026-10-19',to:'2026-10-19'}});
      kioskRenderPeriodReview();
      state.overlap=review.querySelectorAll('#kiosk-period-issues button').length===1&&
        document.getElementById('kiosk-period-change').hidden&&
        document.getElementById('kiosk-period-status').textContent.includes('2 incidencias asentadas');
      review.querySelector('summary').click();
      const summaryTop=people.querySelector('summary').getBoundingClientRect().top;
      people.querySelector('summary').click();
      const periodRect=document.getElementById('kiosk-export-period').getBoundingClientRect();
      const filterRect=people.getBoundingClientRect();
      state.filterPosition=filterRect.top>=periodRect.bottom&&Math.abs(filterRect.width-periodRect.width)<1&&
        Math.abs(summaryTop-people.querySelector('summary').getBoundingClientRect().top)<1;
      search.value='Nicolas';
      search.dispatchEvent(new Event('input',{bubbles:true}));
      state.search=list.textContent.includes('Inactivo')&&list.querySelectorAll('[data-id]').length===1;
      list.querySelector('[data-id="b"]').click();
      search.value='C03';
      search.dispatchEvent(new Event('input',{bubbles:true}));
      list.querySelector('[data-id="c"]').click();
      state.selected=kioskExportEmployeeIds.size===2;
      state.fits=people.scrollWidth<=people.clientWidth+1&&dialog.scrollWidth<=dialog.clientWidth+1;
      search.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
      state.escape=!people.open&&dialog.open&&document.activeElement===people.querySelector('summary');
      form.elements.period.value='month';
      kioskSyncExport();
      const photos=document.getElementById('kiosk-export-photos');
      photos.click();
      state.monthRejected=download.disabled&&document.getElementById('kiosk-export-limits').textContent.includes('30');
      photos.click();
      state.monthWithoutPhotos=!download.disabled;
      form.elements.period.value='range';
      form.elements.format.value='csv';
      form.elements.from.value='2026-10-16';
      form.elements.to.value='2026-12-15';
      kioskSyncExport();
      state.csv61=download.disabled;
      form.elements.from.value='2026-10-17';
      kioskSyncExport();
      state.csv60=!download.disabled;
      let downloadCalls=0;
      window.fetch=async(url)=>{
        downloadCalls++;
        const query=new URLSearchParams(url.split('?')[1]);
        window.selection=query.getAll('employeeIds');
        await Promise.resolve();
        return new Response('CSV',{headers:{'Content-Type':'text/csv'}});
      };
      const downloadEvent={preventDefault(){},currentTarget:form};
      const request=kioskDownloadAttendance(downloadEvent);
      state.busy=download.disabled;
      await kioskDownloadAttendance(downloadEvent);
      await request;
      state.singleDownload=downloadCalls===1;
      state.sent=window.selection;
      people.querySelector('[data-all]').click();
      state.reset=kioskExportEmployeeIds.size===0;
      state.normal=!form.elements.inspection.checked&&document.getElementById('kiosk-inspection-employer').hidden;
      form.elements.from.value=form.elements.to.value;
      kioskSyncExport();
      form.elements.inspection.click();
      const panel=document.getElementById('kiosk-inspection-employer');
      state.inspectionExpanded=panel.open&&!panel.hidden;
      const legal=form.elements.employerLegalName;
      legal.focus();
      const outline=Number.parseFloat(getComputedStyle(legal).outlineWidth)+Number.parseFloat(getComputedStyle(legal).outlineOffset);
      const clearance=Math.max(3,outline);
      state.inspectionGap=document.activeElement===legal&&['employerRfc','employerRegistration'].every(key=>
        form.elements[key].closest('label').getBoundingClientRect().top-legal.getBoundingClientRect().bottom>=clearance+5);
      form.elements.employerLegalName.value='Empresa simulada';
      form.elements.employerRegistration.value='test-01';
      form.elements.employerRegistration.dispatchEvent(new Event('input',{bubbles:true}));
      state.unsaved=download.disabled;
      const previousApi=window.apiJson;
      window.apiJson=async (url,options)=>{
        if(url.endsWith('/inspection/employer')&&options.method==='PATCH') return JSON.parse(options.body);
        return {issues:[],ended:true};
      };
      await kioskSaveInspectionEmployer();
      state.employerSaved=!download.disabled&&form.elements.employerRegistration.value==='TEST-01';
      window.fetch=async url=>{
        state.inspectionRequest=new URLSearchParams(url.split('?')[1]).get('inspection')==='1';
        return Response.json({message:'Faltan datos',details:{inspection:{employer:[],employees:[
          {name:'Luz Pineda',code:'A01',missing:['CURP','Puesto o categoría']},
        ]}}},{status:400});
      };
      await kioskDownloadAttendance(downloadEvent);
      const missing=document.getElementById('kiosk-inspection-missing');
      const footer=dialog.querySelector('footer').getBoundingClientRect();
      state.missingVisible=missing.textContent.includes('Luz Pineda · A01: CURP, Puesto o categoría')&&
        document.activeElement.id==='kiosk-export-error'&&missing.getBoundingClientRect().bottom<=footer.top+1;
      state.inspectionFits=dialog.scrollWidth<=dialog.clientWidth+1&&panel.scrollWidth<=panel.clientWidth+1;
      form.elements.inspection.click();
      state.resetInspection=panel.hidden&&missing.hidden;
      window.apiJson=previousApi;
      dialog.close();
      const field=document.getElementById('kiosk-day-date');
      const previous=document.querySelector('[data-day-step="-1"]');
      const next=document.querySelector('[data-day-step="1"]');
      await kioskLoadDay('2026-12-01');
      previous.focus();
      previous.click();
      await Promise.resolve();
      state.previousDay=field.value==='2026-11-30'&&document.activeElement===previous;
      next.click();
      await Promise.resolve();
      state.nextDay=field.value==='2026-12-01';
      await kioskLoadDay();
      next.click();
      state.noFuture=field.value==='2026-12-15'&&next.getAttribute('aria-disabled')==='true';
      const tools=document.querySelector('.kiosk-day-tools');
      state.navigationFits=tools.scrollWidth<=tools.clientWidth+1;
      kioskIncidentReasons=['Etiqueta propia'];
      kioskResetIncidentReasons();
      const suggestions=document.getElementById('kiosk-reason-suggestions');
      [...suggestions.children].find(button=>button.textContent.includes('Falla del sistema')).click();
      state.reasonSuggestion=[...document.querySelectorAll('#kiosk-reasons-list input')].map(input=>input.value).join('|')===
        'Etiqueta propia|Falla del sistema'&&!suggestions.textContent.includes('Falla del sistema')&&kioskIncidentReasons.length===1;
      window.apiJson=async(url,opts)=>{
        if(url.endsWith('/employees/a/portal-access')&&opts.method==='PATCH'&&JSON.parse(opts.body).enabled){
          return {enabled:true,userNumber:access.userNumber,activationCode:access.activationCode,activationExpiresAt:'2026-12-16T16:00:00Z'};
        }
        throw new Error('Petición administrativa inesperada');
      };
      kioskOpenEmployeeIdentity(kioskExportEmployees.find(person=>person.id==='a'));
      const identity=document.getElementById('kiosk-identity-dialog');
      const panelAccess=document.getElementById('kiosk-employee-portal');
      panelAccess.querySelector('summary').click();
      await kioskChangeEmployeePortalAccess(true);
      const secret=document.getElementById('kiosk-portal-activation-code');
      state.accessGenerated=panelAccess.open&&document.getElementById('kiosk-portal-user-number').textContent.includes(access.userNumber)&&
        secret.value===access.activationCode&&!document.getElementById('kiosk-portal-activation-box').hidden&&
        !document.getElementById('kiosk-portal-revoke').hidden&&identity.textContent.includes('24 horas');
      state.accessFits=identity.scrollWidth<=identity.clientWidth+1&&panelAccess.scrollWidth<=panelAccess.clientWidth+1;
      identity.querySelector('[data-identity-cancel]').click();
      await new Promise(resolve=>identity.addEventListener('close',resolve,{once:true}));
      state.erased=secret.value===''&&document.getElementById('kiosk-portal-activation-box').hidden;
      state.separateAccess=document.querySelector('a[href="/empleado"]')?.textContent.trim().toLowerCase()==='soy empleado'&&
        Boolean(document.querySelector('a[href="/?acceso=workspace"]'));
      return state;
    },KIOSK_EXPORT_LIMITS,credentials);
    assert.deepEqual(states.sent,['b','c']);
    for(const [key,value] of Object.entries(states)) if(key!=='sent') assert.equal(value,true,width+'px '+key);
    await page.goto(fakePortal+'/empleado',{waitUntil:'domcontentloaded'});
    const fits=async selector=>assert.ok(await page.$eval(selector,node=>
      node.scrollWidth<=node.clientWidth+1&&document.documentElement.scrollWidth<=document.documentElement.clientWidth+1),
      width+'px '+selector);
    const login=async activate=>{
      await page.waitForSelector('#login:not([hidden])',{timeout:5000});
      if(activate) await page.click('#login-mode');
      await fits('#login');
      await page.type('#employee-login [name=userNumber]',credentials.userNumber);
      if(activate) await page.type('#employee-login [name=activationCode]',credentials.activationCode);
      await page.type('#employee-login [name=password]',credentials.password);
      await page.click('#login-submit');
      await page.waitForSelector('#open-attendance',{visible:true,timeout:5000});
      assert.equal(page.url(),fakePortal+'/empleado');
      await fits('#services');
    };
    await login(true);
    await page.click('#logout');
    await login(false);
    await page.click('#open-attendance');
    await page.waitForSelector('#days article',{timeout:5000});
    await fits('#workspace');
    assert.equal(await page.$eval('#days time',node=>node.dateTime),'2026-12-15T14:00:00Z');
    assert.equal(await page.$$eval('#days .punch button',buttons=>buttons.length),1);
    const punchButton='.punch button';
    await page.click(punchButton);
    await fits('#clarification-editor');
    await page.click('#clarification-editor [data-cancel]');
    assert.ok(await page.$eval(punchButton,btn=>document.activeElement===btn&&btn.getAttribute('aria-expanded')==='false'));
    await page.click(punchButton);
    await page.type('#clarification-editor textarea','Revisar mi entrada.');
    await page.click('#clarification-editor [type="submit"]');
    await page.waitForSelector('#request-request-1 .badge',{timeout:5000});
    assert.equal(await page.$eval('#request-request-1 .badge',node=>node.textContent),'Pendiente');
    assert.ok(ticket?.id);
    await page.goto(fakePortal+'/',{waitUntil:'domcontentloaded'});
    const resolution=await page.evaluate(async request=>{
      let reply=null;
      const inbox=document.getElementById('kiosk-clarifications-dialog');
      for(let parent=inbox.parentElement;parent;parent=parent.parentElement) parent.classList.remove('hidden');
      window.apiJson=async(url,opts)=>{
        if(url.endsWith('/clarifications/'+request.id+'/resolve')&&opts.method==='POST'){
          reply=JSON.parse(opts.body).resolution;
          return {ok:true};
        }
        const resolved=new URLSearchParams(url.split('?')[1]).get('status')==='resolved';
        return {items:resolved===Boolean(reply)?[{
          ...request,employee:{fullName:'Persona Prueba',code:'001',clock:{timeZone:'America/Mexico_City'}},
          resolution:reply,resolvedAt:reply?'2026-12-15T17:00:00Z':null,
        }]:[],hasMore:false};
      };
      document.querySelector('button[onclick="kioskOpenClarifications()"]').click();
      await Promise.resolve();
      const card=inbox.querySelector('.kiosk-clarification-item');
      if(!inbox.open||!card?.textContent.includes(request.message)) throw new Error('Falta la aclaración pendiente: '+inbox.textContent.trim());
      const edit=card.querySelector('.kiosk-clarification-actions button:nth-child(2)');
      edit.click();
      const response=card.querySelector('form');
      response.querySelector('[type=button]').click();
      if(!response.hidden||document.activeElement!==edit) throw new Error('Foco al cancelar la respuesta');
      edit.click();
      response.elements.resolution.value='Revisada con supervisor.';
      await response.onsubmit({preventDefault(){}});
      if(!reply||inbox.querySelector('.kiosk-clarification-item')) throw new Error('La solicitud sigue pendiente');
      await kioskLoadClarifications('resolved');
      if(!inbox.textContent.includes(reply)||inbox.scrollWidth>inbox.clientWidth+1) throw new Error('Revisión de respuesta y ancho');
      inbox.close();
      return reply;
    },ticket);
    ticket.resolution=resolution;
    ticket.resolvedAt='2026-12-15T17:00Z';
    await page.goto(fakePortal+'/empleado',{waitUntil:'domcontentloaded'});
    await page.waitForSelector('#open-attendance',{visible:true,timeout:5000});
    await page.click('#open-attendance');
    await page.waitForSelector('#request-request-1 .resolved',{visible:true,timeout:5000});
    assert.ok((await page.$eval('#request-request-1',item=>item.textContent)).includes(resolution));
    // El administrador invalida la sesión mientras el empleado sigue viendo el historial.
    signedIn=false;
    await page.click(punchButton);
    await page.type('#clarification-editor textarea','Otra solicitud.');
    await page.click('#clarification-editor [type="submit"]');
    await page.waitForSelector('#login:not([hidden])',{timeout:5000});
    assert.equal(await page.$eval('#days',node=>node.childElementCount),0);
    assert.equal(await page.$eval('#identity',node=>node.textContent),'');
    assert.equal(await page.$eval('#login-error',node=>node.textContent),'Vuelve a iniciar sesión.');
    await page.click('#login a[href*="workspace"]');
    await page.waitForSelector('#modal-workspace:not(.hidden)',{timeout:5000});
    await page.type('#login-emp-link',fakePortal+'/empleado#'+workspaceToken);
    await page.click('#modal-workspace [type=submit]');
    assert.equal(workspaceExchange,null);
    await page.$eval('#login-emp-link',input=>input.value='');
    await page.type('#login-emp-link',fakePortal+'/checador#'+workspaceToken);
    await Promise.all([page.waitForNavigation({waitUntil:'domcontentloaded',timeout:6000}),page.click('#modal-workspace [type=submit]')]);
    assert.deepEqual(workspaceExchange,{token:workspaceToken});
    assert.equal(page.url(),fakePortal+'/checador');
    await page.goto(fakePortal+'/reloj-checador#'+fakeKey,{waitUntil:'domcontentloaded'});
    await page.type('#punch-key','001234');
    await page.click('#identify button');
    await page.waitForSelector('#actions button',{visible:true,timeout:5000});
    await page.click('#actions button');
    await page.waitForSelector('#success:not([hidden])',{timeout:5000});
    assert.equal(mark.punchKey,'001234');
    assert.equal(mark.publicKey,fakeKey);
    assert.equal(mark.type,'CHECK_IN');
    assert.ok(!('userNumber' in mark)&&!('password' in mark));
    console.log('Navegador',width,'px OK');
  }
  assert.deepEqual(errors,[]);
}finally{await browser.close();}
