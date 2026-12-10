import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import os from 'node:os';import path from 'node:path';import express from 'express';
import {PUBLIC_DECEMBER_QUOTE_MESSAGE,isPublicQuoteDateBlocked} from '../../shared/publicQuoteDatePolicy.js';
test('December public quote endpoints reject requests without writing quotes, while other months remain available',async()=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'public-december-'));process.env.APP_STATE_FILE=path.join(directory,'state.json');
 const {replaceStateSnapshot,getStateSnapshot}=await import('../storage/fileStateStore.js');await replaceStateSnapshot({items:[],quotes:[],settings:{},cashMovements:[]},null);
 const {default:router}=await import('./publicCatalog.js');const app=express();app.use(express.json());app.use(router);const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));const base=`http://127.0.0.1:${server.address().port}`;
 try{
  const before=await fs.readFile(process.env.APP_STATE_FILE,'utf8');
  for(const prefix of ['/api/public','/__copetin_db/public'])for(const date of ['2099-12-01','2099-12-31']){
   const availability=await fetch(`${base}${prefix}/availability?date=${date}`);assert.equal(availability.status,422);assert.equal((await availability.json()).error,PUBLIC_DECEMBER_QUOTE_MESSAGE);
   const submit=await fetch(`${base}${prefix}/quotes`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({customerName:'CLIENTE PRUEBA',customerPhone:'70000000',eventDate:date,items:[{itemId:'item',quantity:1}]})});assert.equal(submit.status,422);assert.equal((await submit.json()).code,'PUBLIC_DECEMBER_QUOTES_CLOSED');
  }
  assert.equal(await fs.readFile(process.env.APP_STATE_FILE,'utf8'),before);assert.equal((await getStateSnapshot()).state.quotes.length,0);
  for(const date of ['2099-11-30','2100-01-01']){const response=await fetch(`${base}/api/public/availability?date=${date}`);assert.equal(response.status,200);}
  assert.equal(isPublicQuoteDateBlocked(''),false);assert.equal(isPublicQuoteDateBlocked('2099-02-12'),false);
 }finally{await new Promise(resolve=>server.close(resolve));await fs.rm(directory,{recursive:true,force:true});}
});
