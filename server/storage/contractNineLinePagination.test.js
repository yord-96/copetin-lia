import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import puppeteer from 'puppeteer-core';
import { buildContractDocumentHtml } from '../../src/services/webBridge.js';
test('nine-line oficio contract retains five payments, totals and signatures on one page', async () => {
const items=['JARRA LISO 1 (1/4) LITRO','CUCHILLO TRAMONTINA LISO','TENEDOR TRAMONTINA LISO','PLATO BUFETERO / HOTELERO','MANTEL LISO / RECTANGULAR MARFIL','MULETON PARA MESA RECTANGULAR (1X2MTS)','MESA RECTANGULAR CAFÉ 10 PERSONAS (1X2MTS)','SILLA CHAVARY / CAFÉ','COJINES MARFIL'].map((itemName,i)=>({itemId:String(i),itemName,quantity: i<4?36:2,unitPriceBs:8,lineTotalBs:48,category:i<4?'VAJILLA':'MOBILIARIO',...(i>=5?{comboName:i<7?'MESA RECTANGULAR / CAFÉ-BLANCO 10 PERSONAS (1X2MTS)':'SILLA CHAVARY + COJIN'}:{})}));
const contract={contractCode:'3835',customerName:'MARGARITA CORNEJO',eventDate:'2026-11-30',deliveryDate:'2026-11-30',pickupDate:'2026-12-01',address:'ESTEBAN ARCE ESQUINA CALAMA CAFETERIA CAFE DE MARGARITA',items,totals:{totalBs:434,subtotalBs:434,guaranteeBs:0},economicLedger:Array.from({length:5},(_,i)=>({id:'payment-'+i,type:'deposit',amountBs:[216,17,50,73,78][i],createdAt:'2026-11-30T15:00:00Z',note:'PAGO DEL SERVICIO',cashReceiptCode:'RC-'+i}))};
let html=buildContractDocumentHtml({contract,rental:contract,deliveries:[],settings:{},paperSize:'oficio'}); html=html.replace('/imagenes/logo_el_copetin_redisenado.png','data:image/png;base64,'+fs.readFileSync('public/imagenes/logo_el_copetin_redisenado.png').toString('base64'));

const browser = await puppeteer.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || (process.platform === 'win32' ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : '/usr/bin/google-chrome-stable'), headless: true, args: ['--no-sandbox'] });
try {
 const page = await browser.newPage();
 await page.setContent(html); await page.emulateMediaType('print');
 await page.evaluate(() => Promise.all([...document.images].map(image => image.decode())));
 const pdf = Buffer.from(await page.pdf({preferCSSPageSize:true,printBackground:true}));
 assert.equal((pdf.toString('latin1').match(/\/Type\s*\/Page\b/g)||[]).length,1);
 assert.equal(await page.$$eval('.rc-economic-line', rows => rows.length),5);
 for (const selector of ['.rc-economic-control','.rc-financial-block','.rc-signatures']) assert.ok(await page.$eval(selector,node=>node.getBoundingClientRect().height>0));
} finally { await browser.close(); }
});
