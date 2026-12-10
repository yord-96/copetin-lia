export const eventDaysFixture = () => ({
  id:'multi-event', code:'EVE-PRUEBA', contractCode:'CON-PRUEBA', clientName:'CLIENTE DE EJEMPLO', contractor1Name:'CLIENTE DE EJEMPLO',
  status:'contracted', contractType:'standard', eventType:'CELEBRACIÓN', eventDate:'2027-01-15', roomId:'large',totalBs:1,
  eventDays:[
    {id:'first',eventDate:'2027-01-15',startTime:'18:00',durationHours:8,roomId:'large',roomName:'SALÓN GRANDE',packageId:'p1',packageName:'PAQUETE COBRE',guestCount:100,
      pricingGroups:[{id:'basic',variantId:'basic',name:'COBRE',selected:true,guestCount:100,pricePerPersonBs:120}],
      services:[{id:'welcome',description:'Recepción y montaje',category:'ATENCIÓN',selected:true},{id:'no',description:'Servicio desmarcado',selected:false}],
      extras:[{id:'flowers',description:'Flores',selected:true,quantity:1,unitCostBs:100,costMode:'per_event'},
        {id:'drink',description:'Bebida especial',selected:true,quantity:1,unitCostBs:2,costMode:'per_person',variantIds:['basic']}],discountPercent:7},
    {id:'second',eventDate:'2027-01-16',startTime:'12:00',durationHours:5,roomId:'small',roomName:'SALÓN PEQUEÑO',packageId:'p2',packageName:'ALMUERZO',guestCount:50,
      pricingGroups:[{id:'basic',variantId:'basic',name:'BÁSICO',selected:true,guestCount:50,pricePerPersonBs:80}],
      services:[{id:'lunch',description:'Almuerzo servido',category:'CATERING',selected:true}],
      extras:[{id:'dessert',description:'Postre',selected:true,quantity:1,unitCostBs:3,costMode:'per_person'}],discountMode:'fixed',discountAmountBs:100},
    {id:'third',eventDate:'2027-01-17',startTime:'19:00',durationHours:6,roomId:'large',roomName:'SALÓN GRANDE',packageId:'p3',packageName:'PAQUETE MIXTO',guestCount:50,
      pricingGroups:[{id:'young',variantId:'young',name:'JÓVENES',selected:true,guestCount:20,pricePerPersonBs:180},{id:'adult',variantId:'adult',name:'ADULTOS',selected:true,guestCount:30,pricePerPersonBs:190}],
      services:[{id:'music',description:'Música en vivo',category:'SONIDO',selected:true,variantIds:['adult']}],
      extras:[{id:'custom',description:'Servicio personalizado',selected:true,quantity:.5,unitCostBs:100,custom:true,costMode:'per_event'}]},
  ],
  contractDocumentSnapshot:{contractor1Name:'CLIENTE DE EJEMPLO',contractDate:'2026-12-10',advanceBs:5000,guaranteeBs:700,guaranteeStatus:'due'},
});
export const eventDaysState = () => ({rooms:[{id:'large',name:'SALÓN GRANDE',status:'active'},{id:'small',name:'SALÓN PEQUEÑO',status:'active'}],events:[],reservations:[]});
