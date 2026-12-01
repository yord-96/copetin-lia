import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
export const MAX_CASH_RECEIPT_BYTES = 8 * 1024 * 1024;
const directory = () => path.resolve(process.env.CASH_RECEIPT_UPLOAD_DIR || 'uploads/cash-receipts');
const types = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const fail = message => Object.assign(new Error(message), { statusCode: 400 });
function detect(buffer) {
 if (!Buffer.isBuffer(buffer) || !buffer.length || buffer.length > MAX_CASH_RECEIPT_BYTES) throw fail('El comprobante debe pesar entre 1 byte y 8 MB.');
 if (buffer.subarray(0,5).toString() === '%PDF-') return 'application/pdf';
 if (buffer[0]===255 && buffer[1]===216 && buffer[2]===255) return 'image/jpeg';
 if (buffer.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return 'image/png';
 if (buffer.subarray(0,4).toString()==='RIFF' && buffer.subarray(8,12).toString()==='WEBP') return 'image/webp';
 throw fail('Selecciona una imagen JPG, PNG o WEBP, o un PDF valido.');
}
export function cashReceiptPath(filename) {
 if (!/^[a-f0-9-]{36}\.(pdf|jpg|png|webp)$/.test(String(filename))) throw fail('Comprobante no valido.');
 return path.join(directory(),filename);
}
export async function saveCashReceipt(buffer, declaredMime, originalName) {
 const mimeType=detect(buffer);
 if(declaredMime && declaredMime!=='application/octet-stream' && declaredMime!==mimeType) throw fail('El contenido no coincide con el tipo de archivo.');
 const filename=crypto.randomUUID()+'.'+types[mimeType];
 await fs.mkdir(directory(),{recursive:true});await fs.writeFile(cashReceiptPath(filename),buffer,{flag:'wx'});
 return {filename,url:'/uploads/cash-receipts/'+filename,mimeType,bytes:buffer.length,name:String(originalName||'Comprobante').replace(/[\r\n]/g,' ').slice(0,160)};
}
export async function resolveCashReceipt(attachment) {
 if(attachment===null) return null;
 if(!attachment?.filename) throw fail('Comprobante no valido.');
 const file=cashReceiptPath(attachment.filename);
 const buffer=await fs.readFile(file).catch(error=>{if(error.code==='ENOENT')throw fail('El comprobante adjunto ya no esta disponible.');throw error;});
 const mimeType=detect(buffer);
 if (!file.endsWith('.'+types[mimeType])) throw fail('Comprobante no valido.');
 return {filename:attachment.filename,url:'/uploads/cash-receipts/'+attachment.filename,mimeType,bytes:buffer.length,name:String(attachment.name||'Comprobante').replace(/[\r\n]/g,' ').slice(0,160)};
}
