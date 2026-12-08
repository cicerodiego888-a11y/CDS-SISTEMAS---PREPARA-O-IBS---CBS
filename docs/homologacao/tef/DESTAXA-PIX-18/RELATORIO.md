# DESTAXA-PIX-18 — Completude da recuperação PIX

**Data:** 2026-12-08  
**Status:** consulta definitiva paginada implementada — **aguardar auditoria do Tech Lead**  
**Proibições (Bloco D):** somente SELECT; ledger RO; sem cobrança; sem DLL financeira; sem FINALIZE(9); sem consumo/revogação de permit; sem alterar venda 25 / TEF #11; sem gates/allowlist; sem migrations/seeds; sem commit/push

---

## 1. Consulta definitiva proposta

### Problema (PIX-17)

```sql
… WHERE tipo LIKE '%pix%' ORDER BY id DESC LIMIT 200
```

Pendentes **antigas** desapareciam se existissem ≥200 PIX mais novas.

### Estratégia (PIX-18)

1. **Escopo `abertas`** — todos os status abertos/inconclusivos (idade irrelevante), paginado.  
2. **Escopo `resolvidas`** — aprovado/negado/cancelado/nao_realizada, paginado.  
3. Merge por `id` **sem duplicidade**, ordenação `id ASC`.  
4. Cursor determinístico: `id > ? ORDER BY id ASC LIMIT N` (N padrão 200 **por página**, não teto global).

Módulo: `destaxaPixRecuperacaoConsulta.js`  
Repository: `listarTransacoesPixPaginaParaRecuperacaoCiclo` + `listarTransacoesPixParaRecuperacaoCiclo` (orquestra páginas).

### Predicado de tipo

- Coluna primária: `tipo` com `lower(tipo) LIKE '%pix%'`.  
- Representações cobertas: `pix`, `pix_tef`, `PIX`, `PIX_TEF`, `pix-tef`, `Pix`, `pagamento_pix`, etc.  
- `provedor` é auxiliar (DESTAXA/SITEF) — **não** identifica PIX sozinho.

### Status recuperados

| Grupo | Status |
| --- | --- |
| Abertos/inconclusivos | pendente, pending, processando, iniciada, em_curso, aguardando_pagamento, timeout, inconclusivo, unknown, erro, error |
| Resolvidos (SoT) | aprovado, negado, cancelado, nao_realizada |

---

## 2. Evidência de cobertura de transações antigas

Fixture com 256 PIX: pendente `id=1`, inconclusivo `id=2`, timeout `id=3`, depois 250+ resolvidas novas.

| Abordagem | Inclui id=1? |
| --- | --- |
| Legado `ORDER BY id DESC LIMIT 200` | **Não** (teste 12) |
| PIX-18 paginação completa | **Sim** (testes 1 e 12) |

Bootstrap reconstrói ciclo com pendente antiga → `RECONCILIACAO_PENDENTE` e aprovado+NSU → `APROVADO`.

---

## 3. Testes de paginação e completude

`tests/tef/destaxa-pix18-completude-recuperacao.test.js`

1. Pendente além de 200  
2. UNKNOWN/inconclusivo/timeout antigo  
3. Aprovado com NSU  
4. Sem NSU  
5. Tipos variados  
6. Paginação sem duplicidade  
7. Recuperação repetida  
8. Merge histórico  
9. SQL cursor ASC  
10. Remoção do LIMIT 200 DESC no repository  
11. Zero escrita  
12. Contraprova do buraco legado  

Regressão PIX-10…18:

```text
114 tests / 114 pass / 0 fail
```

---

## 4. Confirmação de zero escrita no banco

- SQL gerado: apenas `SELECT … FROM tef_transacoes`.  
- `select.escrita: false` / `somenteLeitura: true`.  
- `seguranca.escritaBancoOficial: false`.  
- Ledger `mutado: false`.  
- Sem TX_START / FINALIZE(9) / consumo de permit.

---

## 5. Regressão PIX-10 até PIX-17

Incluída na suíte conjunta acima — **114/114 PASS**.

---

## Arquivos

| Arquivo | Papel |
| --- | --- |
| `backend/services/tef/destaxa/destaxaPixRecuperacaoConsulta.js` | **novo** — contrato + paginação |
| `backend/services/tef/tefRepository.js` | SELECT paginado completo |
| `backend/services/tef/destaxa/destaxaPixCicloBootstrap.js` | Meta de consulta PIX-18 |
| `tests/tef/destaxa-pix18-completude-recuperacao.test.js` | Suite Bloco C |
| `docs/homologacao/tef/DESTAXA-PIX-18/RELATORIO.md` | Este relatório |

---

## Pendências

1. Auditoria TL.  
2. Em produção com volume extremo, monitorar `maxPaginas` (guarda-chuva 5000 páginas).  
3. Homologação financeira permanece bloqueada até GO.

**Não alterados:** venda 25 / TEF #11, gates, allowlist, ledger mutável, mercadao.db (escrita).
