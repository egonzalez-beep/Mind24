import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import puppeteer from 'puppeteer-core';
import {KIOSK_EXPORT_LIMITS} from '../src/utils/kioskExportLimits.js';
const executablePath = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(existsSync);
assert.ok(executablePath, 'Chrome o Edge es necesario para la prueba del modal.');
const browser = await puppeteer.launch({ executablePath, headless: true });
try {
  const page=await browser.newPage();
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  await page.setRequestInterception(true);
  page.on('request',req=>req.url().startsWith('file:')?req.continue():req.abort());
  for(const width of [1280,390,320]){
    await page.setViewport({width,height:780,isMobile:width<500,hasTouch:width<500});
    await page.goto(new URL('../../index.html',import.meta.url).href,{waitUntil:'domcontentloaded'});
    const states=await page.evaluate(async (limits)=>{
      kioskDayToday='2026-12-15';
      kioskPayrollWeekEnd=3;
      kioskExportLimits=limits;
      kioskExportEmployees=[
        {id:'a',fullName:'Luz Pineda',code:'A01',isActive:true},
        {id:'b',fullName:'Nicolás de la Vega Villaseñor de los Ángeles',code:'B02',isActive:false},
        {id:'c',fullName:'Sara',code:'C03',isActive:true},
      ];
      document.getElementById('kiosk-day-date').value='2026-10-19';
      window.apiJson=async ()=>({issues:[],ended:true});
      const target=document.getElementById('kiosk-export-dialog');
      for(let parent=target.parentElement;parent;parent=parent.parentElement) parent.classList.remove('hidden');
      kioskOpenExport();
      const dialog=document.getElementById('kiosk-export-dialog');
      const form=dialog.querySelector('form');
      const people=document.getElementById('kiosk-export-employees');
      const search=document.getElementById('kiosk-export-employee-search');
      const list=document.getElementById('kiosk-export-employee-list');
      const download=document.getElementById('kiosk-export-download');
      const state={defaults:people.querySelector('[data-all]').checked&&form.elements.period.value==='payroll'};
      people.querySelector('summary').click();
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
      return state;
    },KIOSK_EXPORT_LIMITS);
    assert.deepEqual(states.sent,['b','c']);
    for(const [key,value] of Object.entries(states)) if(key!=='sent') assert.equal(value,true,width+'px '+key);
    console.log('Chrome',width,'px OK');
  }
  assert.deepEqual(errors,[]);
}finally{await browser.close();}
