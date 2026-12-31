const navy = 'FF1B405B';
const money = '#,##0.00;[Red]-#,##0.00;0.00';
const edge = {style:'thin',color:{argb:'FF566269'}};
const color = argb => ({argb});
const formula = (expression,cents) => ({formula:expression,result:cents/100});

// Render only the small glass from the same SVG as the print preview.
// The name, headings and the complete table stay editable Excel cells.
async function glassPng(html) {
  const svg = new DOMParser().parseFromString(html,'text/html').querySelector('.brand svg');
  if (!svg) return null;
  svg.setAttribute('width','174');
  svg.setAttribute('height','192');
  svg.setAttribute('color','#1b405b');
  const img = new Image();
  img.src = 'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(new XMLSerializer().serializeToString(svg));
  await img.decode();
  const canvas = document.createElement('canvas');
  canvas.width=174;
  canvas.height=192;
  canvas.getContext('2d').drawImage(img,0,0);
  return canvas.toDataURL('image/png');
}

export async function buildCollectionWorkbook({client,today,period,blocks,total},logo) {
  const {default:ExcelJS} = await import('exceljs');
  const workbook = new ExcelJS.Workbook();
  workbook.creator='El Copetín';
  workbook.calcProperties.fullCalcOnLoad=true;
  const sheet=workbook.addWorksheet('Cobro',{
    views:[{state:'frozen',ySplit:5,showGridLines:false}],
    pageSetup:{paperSize:1,orientation:'portrait',fitToPage:true,fitToWidth:1,fitToHeight:0,
      printTitlesRow:'5:5',margins:{left:.35,right:.35,top:.4,bottom:.4,header:.15,footer:.15}},
  });
  sheet.columns=[15,14,45,9,13,15,17].map(width=>({width}));
  function heading(range,value,size,right=false) {
    sheet.mergeCells(range);
    const cell=sheet.getCell(range.split(':')[0]);
    cell.value=value;
    cell.font={name:size===22?'Georgia':'Arial',italic:size===22,size,bold:size>=11,color:color(navy)};
    cell.alignment={vertical:'middle',horizontal:right?'right':'left',wrapText:true};
  }
  heading('B1:C1','El Copetín',22);
  heading('B2:C2','ALQUILER PARA EVENTOS',9);
  heading('D1:G1','Reporte de cobro',17,true);
  heading('D2:G2','Emitido el '+today,10,true);
  heading('A3:C3','CLIENTE',9);
  heading('D3:G3','FECHAS DE EVENTO',9,true);
  heading('A4:C4',client,11);
  heading('D4:G4',period,11,true);
  [32,18,18,Math.max(22,18*Math.ceil(client.length/54))].forEach((h,i)=>{sheet.getRow(i+1).height=h;});
  if (logo) {
    const id=workbook.addImage({base64:logo,extension:'png'});
    sheet.addImage(id,{tl:{col:.15,row:.05},ext:{width:55,height:61}});
  }
  function line(values,fill,ink='FF111111',height=18) {
    const row=sheet.addRow(values);
    row.height=height;
    for(let i=1;i<=7;i++){
      const cell=row.getCell(i);
      cell.font={name:'Arial',size:10,bold:!!fill || ink!=='FF111111',color:color(ink)};
      cell.alignment={vertical:'middle',horizontal:fill===navy?'center':i===3?'left':i>3?'right':'center',wrapText:i===3};
      if(fill) cell.fill={type:'pattern',pattern:'solid',fgColor:color(fill)};
      cell.border={top:edge,bottom:edge,left:edge,right:edge};
      if(i>=5 && fill!==navy) cell.numFmt=money;
    }
    return row.number;
  }
  line(['Fecha','Contrato','Descripción','Cant.','P. unit.','Importe','Saldo'],navy,'FFFFFFFF',23);
  for(const block of blocks){
    const start=sheet.rowCount+1;
    let dayStart=start;
    for(const part of block.rows){
      const i=sheet.rowCount+1;
      if(part.kind==='contract'){
        const date=new Date(String(part.date || '').slice(0,10)+'T00:00:00Z');
        line([isNaN(date.getTime())?'—':date,String(part.code??''),part.name],'FFB9DFE8','FF111111',Math.max(21,17*Math.ceil(part.name.length/75)));
        sheet.getCell('A'+i).numFmt='dd/mm/yyyy';
        sheet.mergeCells('C'+i+':G'+i);
        dayStart=i+1;
      }else if(part.kind==='replacement'){
        line([null,null,'REPOSICIÓN'],null,'FFBD1515');
        sheet.mergeCells('C'+i+':G'+i);
        sheet.getCell('C'+i).alignment={horizontal:'center',vertical:'middle'};
      }else{
        const qty=part.qty===''?null:Number(part.qty);
        const unit=part.unit==null?null:part.unit/100;
        let value=part.total/100;
        if(part.kind==='dayTotal'){
          value=formula('SUBTOTAL(9,F'+dayStart+':F'+(i-1)+')',part.total);
        }else if(qty!=null && unit!=null && Math.round(qty*part.unit)===part.total){
          value=formula('ROUND(D'+i+'*E'+i+',2)',part.total);
        }
        // Preserve negotiated amounts when the displayed unit price is rounded.
        line([null,null,part.name,qty,unit,value],null,'FF111111',Math.max(18,16*Math.ceil(String(part.name).length/35)));
      }
    }
    const end=sheet.rowCount;
    // SUBTOTAL skips nested day subtotals, keeping every product counted once.
    const i=line(['TOTAL PENDIENTE · CONTRATO '+block.code,null,null,null,null,null,
      formula('SUBTOTAL(9,F'+start+':F'+end+')',block.cents)],'FFDCE7F1','FF111111',21);
    sheet.mergeCells('A'+i+':F'+i);
  }
  const last=line(['TOTAL A CANCELAR (Bs)',null,null,null,null,null,
    formula('SUM(G6:G'+sheet.rowCount+')',total)],'FFFFF024','FF111111',26);
  sheet.mergeCells('A'+last+':F'+last);
  sheet.getCell('A'+last).font={name:'Arial',size:12,bold:true,color:color('FFAA0E0E')};
  return workbook;
}

export async function downloadCollectionWorkbook(preview) {
  const logo=await glassPng(preview.html).catch(()=>null);
  const workbook=await buildCollectionWorkbook(preview.reportData,logo);
  const url=URL.createObjectURL(new Blob([await workbook.xlsx.writeBuffer()],{
    type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  }));
  const link=document.createElement('a');
  link.href=url;
  link.download=preview.fileName+'.xlsx';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(()=>URL.revokeObjectURL(url),30000);
}
