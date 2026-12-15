const sqlite3=require('sqlite3').verbose();
const db=new sqlite3.Database('C:/ProgramData/MercantilFiscal/dados/mercadao.db');
function run(sql,p=[]){return new Promise((r,j)=>db.run(sql,p,function(e){e?j(e):r(this);}));}
function get(sql,p=[]){return new Promise((r,j)=>db.get(sql,p,(e,x)=>e?j(e):r(x)));}
(async()=>{
  const before=await get('SELECT id,venda_id,status,nsu,autorizacao FROM tef_transacoes WHERE id=58');
  console.log('BEFORE',before);
  await run(`UPDATE tef_transacoes SET status='nao_realizada',
    mensagem_resposta=COALESCE(mensagem_resposta,'Cancelado pelo operador sem NSU — liberado'),
    atualizado_em=CURRENT_TIMESTAMP
    WHERE id=58 AND status='pendente' AND IFNULL(nsu,'')='' AND IFNULL(autorizacao,'')=''`);
  console.log('AFTER', await get('SELECT id,venda_id,status,nsu FROM tef_transacoes WHERE id=58'));
  // Cancela vendas órfãs aguardando se ainda sem TEF aprovado
  for (const id of [103,104]) {
    const v=await get('SELECT id,status FROM vendas WHERE id=?',[id]);
    const aprov=await get(`SELECT COUNT(*) c FROM tef_transacoes WHERE venda_id=? AND status='aprovado'`,[id]);
    console.log('venda',id,v,aprov);
    if (v && v.status==='aguardando_pagamento' && Number(aprov.c)===0) {
      await run(`UPDATE vendas SET status='cancelada', status_pagamento='cancelada', updated_at=CURRENT_TIMESTAMP WHERE id=?`,[id]);
      console.log('cancelada',id);
    }
  }
  db.close();
})().catch(e=>{console.error(e);process.exit(1);});
