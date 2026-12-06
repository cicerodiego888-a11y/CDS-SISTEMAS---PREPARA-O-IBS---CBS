# TEF-29 — Auditoria final do caminho operacional TEF-28 (EST)

**Data:** 2026-12-01  
**Modo:** auditoria + correção do caminho EST  
**Sessão TEF-28:** permanece **inativa** por padrão  
**Gates globais:** OFF (`DESTAXA_REAL_TRANSACTION_ENABLED` não ligado · `estornoComercialHabilitadoNoCds=false`)  
**Restrições:** sem CRT/EST/PIX/DLL/SEFAZ reais nesta sprint · sem ativação operacional · sem commit

---

## Causa exata do `executarCicloReal: false`

Na TEF-28 a rota `POST /api/tef/homologacao-tef28/estorno/iniciar` **hardcodava** no `ctx` do servidor:

```js
executarCicloReal: false
```

com o comentário de que a execução DLL “não estava armada nesta sprint de entrega”.  
O serviço `iniciarEstornoHomologacaoTef28` só seguia para `executarCicloEst` se `ctx.executarCicloReal === true` **e** houvesse `ctx.driverEst`. Resultado: mesmo com sessão/permit válidos, o EST real **nunca** iniciava; o permit podia ser consumido sem ciclo (modo `TEF28_EST_PERMIT_CONSUMIDO`).

**Não** havia outro gate global ligado por isso — era bloqueio deliberado da entrega TEF-28, não `DESTAXA_REAL_TRANSACTION_ENABLED` nem a flag comercial.

---

## Correção TEF-29

1. Removido o hardcode `executarCicloReal: false` da rota.  
2. Autorização do ciclo é **somente server-side**: origem autenticada + sessão ativa + slot débito/crédito + venda/TEF vinculadas + TEF `aprovado` + R$ 1,00 + permit EST ISSUED + gates OFF + confirmação manual.  
3. Payload com `executarCicloReal` / `modo` / `forcar_real` / `driver` → **recusado** (`TEF28_CONTORNO_CLIENTE_RECUSADO`).  
4. Permit EST só é consumido **depois** do driver resolvido no servidor; sem driver → `TEF28_EST_AMBIENTE_SEM_DRIVER` / TEF ausente, **sem** consumir.  
5. Driver: produção via bridge Destaxa (`ctx.bridgeDestaxaServerSide`); testes via `ambienteTesteHomologacao` + mock (sem DLL nativa).  
6. Encerramento/expiração **revoga** permits ISSUED restantes.  
7. PIX continua só em `/pix/devolucao` — nunca EST Destaxa.

---

## Arquivos alterados

| Arquivo | Mudança |
|---------|---------|
| `backend/rotas/tef.js` | Rota EST sem hardcode; rejeita contorno no payload |
| `backend/services/tef/destaxa/destaxaEstPdvService.js` | Fluxo EST TEF-29 (validação TEF, driver server-side, consume-after-ready) |
| `backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao.js` | Contorno ampliado; revogação de permits; `avaliarCaminhoEstTef28` endurecido |
| `tests/tef/tef-29-auditoria-caminho-est-tef28.test.js` | **Novo** |
| `tests/tef/tef-28-ativacao-restrita-homologacao.test.js` | Ajustes à nova semântica EST |
| `docs/homologacao/tef/SPRINT-TEF-29/RELATORIO.md` | Este relatório |

---

## Testes e resultados

| Suite | Resultado |
|-------|-----------|
| TEF-29 | **11 ok** |
| TEF-28 | **13 ok** |
| TEF-27 | **10 ok** |
| TEF-26 | **20 ok** |
| TEF-25 | **9 ok** |
| TEF-24 ciclo + contrato | **14 + 13 ok** |
| TEF-23 | **9 ok** |
| TEF-21 | **8 ok** |

---

## Evidência — EST real só por sessão TEF-28 + permit server-side

- Sessão inativa → `TEF28_SESSAO_INATIVA`.  
- Contorno payload (`executarCicloReal`, `forcar_real`, `modo=real`, `driver`) → recusa; `dll_chamada=false`.  
- TEF não aprovada / venda divergente / valor ≠ R$ 1,00 → bloqueio **antes** do consume.  
- Sem driver no servidor → permit permanece `ISSUED`.  
- Harness com sessão+permit+TEF aprovada+mock → ciclo completo, `autorizacao_ciclo_server_side=true`, `autorizacao_financeira_via_payload=false`, `dll_chamada=false` (mock).  
- PIX: `TEF28_PIX_SEM_EST_CARTAO` / devolução sem `est_destaxa_chamado`.  
- Encerrar sessão → `permitsRevogados` e nenhum ISSUED restante.

---

## Estado operacional final

- **Sessão TEF-28 inativa** (não ativada nesta sprint).  
- Gates globais **OFF**.  
- Caminho EST **tecnicamente preparado** para ativação manual posterior do operador, restrito aos slots `TEF27-DEBITO` / `TEF27-CREDITO`.  
- **Nenhuma** operação financeira ou fiscal executada (sem CRT/EST/PIX/DLL/SEFAZ reais).

**Veredito:**  
**TEF-29 APROVADO — BLOQUEIO HARDCODED REMOVIDO · EST CONDICIONADO A SESSÃO+PERMIT SERVER-SIDE · SEM GATE GLOBAL · SESSÃO INATIVA**
