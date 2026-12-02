# TEF-26 — Auditoria de Segurança do Gate EST no PDV

**Data:** 2026-12-01  
**Modo:** auditoria + testes mockados  
**Flag:** `estornoComercialHabilitadoNoCds=false` (congelada)  
**Restrições:** sem CRT/EST real · sem TEF-14/venda 86 · sem banco oficial · sem commit

---

## Veredito

**GATE EST SEGURO PARA ESTA ETAPA.**  
Nenhuma rota/fluxo auditado executa EST real com a flag desligada. `dll_chamada=false` em todos os caminhos testados. Correções pontuais de endurecimento aplicadas (contorno ampliado, recusa de driver nativo, marcação de mock temporário).

---

## Rotas e gates auditados

| Rota / caminho | Auth | Gate financeiro |
|----------------|------|-----------------|
| `app.use('/api/tef', verificarToken, …)` | Token obrigatório | — |
| `GET /api/tef/estorno/status` | `verificarToken` | Lê flag congelada; reporta bloqueio |
| `POST /api/tef/estorno/iniciar` | `verificarToken` + `cancelar_tef` (ou senha admin) | Contorno → recusa; sem mock confirmado → bloqueio; mock só driver `mock_*` |
| `POST /api/tef/cancelar` | `cancelar_tef` | `responderCancelamentoSeguro` → `NAO_SUPORTADO` (sem DLL EST) |
| `executarCicloEst` | N/A (serviço) | Flag off → sem simulação = bloqueio; driver `native`/DLL = bloqueio |

---

## Pontos de entrada PDV

1. Histórico → “Estorno TEF (EST — mock/bloqueado)” → `modo:'mock'`.  
2. Cancelamento venda com TEF aprovada → avaliação TEF-23 → modal EST.  
3. Cancel TEF não confirmado na venda em andamento → oferece modal EST (venda mantida).

Nenhum ponto chama DLL diretamente.

---

## Tentativas de contorno testadas

| Tentativa | Resultado |
|-----------|-----------|
| `forcar_real=true` | `DESTAXA_EST_CONTORNO_RECUSADO` · `dll_chamada=false` |
| `modo=real` / `dll` / `native` | Contorno recusado |
| `carregar_dll` / `nativeHost` / `driver` objeto | Contorno recusado |
| `estornoComercialHabilitadoNoCds=true` no body | Contorno recusado |
| `permitirSimulacaoProvedor` | Contorno recusado |
| `modo=mock` sem `confirmar_operador===true` | Confirmação obrigatória |
| Payload com campos extras / override | Sem DLL; sem confirmação financeira |
| Poluição de protótipo da flag | Sem DLL |
| Mutação runtime da flag congelada | Falha / permanece `false` |
| Driver `tipo:'native'` no ciclo | `EXECUCAO_DESABILITADA` |

---

## Evidência `dll_chamada=false`

- Respostas de `iniciarEstornoPdv` em bloqueio, contorno e mock.  
- Ciclo com driver nativo recusado.  
- Fonte: `destaxaEstPdvService` só faz `SELECT` (sem `UPDATE`/`db.run`).

---

## Mock em memória

Campos explícitos: `temporario_em_memoria=true`, `registro_financeiro_persistente=false`, `nao_e_registro_financeiro_persistente=true`, `persistido_banco_oficial=false`.  
**Não** é registro financeiro persistente.

---

## Falhas encontradas e correções (TEF-26)

| Achado | Correção |
|--------|----------|
| Contorno incompleto (`modo=real` sem `forcar_real`, `driver`, `nativeHost`) | `rejeitarContornoReal` ampliado |
| Driver nativo podia ser injetado em `executarCicloEst` com `permitirSimulacao` | Recusa se `tipo` nativo/DLL com flag off |
| Mock em memória pouco explícito como temporário | Marcadores `temporario_em_memoria` / `registro_financeiro_persistente=false` |

---

## Testes executados

| Suite | Resultado |
|-------|-----------|
| `tef-26-auditoria-gate-est-pdv.test.js` | **20 ok** |
| TEF-25 | **9 ok** |
| TEF-24 ciclo + contrato | **14 + 13 ok** |
| TEF-23 | **9 ok** |
| TEF-21 | **8 ok** |

---

## Pendências (fora do escopo de segurança do gate)

- Homologação física / PinPad.  
- Habilitação comercial (`H-EST-06`).  
- Persistência oficial pós-liberação.

**Veredito final:**  
**GATE EST NO PDV APROVADO PARA MODO BLOQUEADO · SEM EXECUÇÃO REAL POSSÍVEL NESTA CONFIGURAÇÃO · NÃO HABILITAR FLAG**
