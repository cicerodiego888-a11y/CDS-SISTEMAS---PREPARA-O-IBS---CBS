const sqlite3=require('sqlite3').verbose();
const db=new sqlite3.Database('C:/ProgramData/MercantilFiscal/dados/mercadao.db',sqlite3.OPEN_READONLY);
function all(sql,p=[]){return new Promise((r,j)=>db.all(sql,p,(e,x)=>e?j(e):r(x)));}
(async()=>{
  const v=await all('SELECT id,status,total,forma_pagamento FROM vendas ORDER BY id DESC LIMIT 5');
  console.log('VENDAS',JSON.stringify(v,null,2));
  const t=await all(`SELECT id,venda_id,tipo,status,valor,nsu,idempotency_key FROM tef_transacoes ORDER BY id DESC LIMIT 8`);
  console.log('TEF',JSON.stringify(t,null,2));
  db.close();
})().catch(e=>{console.error(e);process.exit(1);});
